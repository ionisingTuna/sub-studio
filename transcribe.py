"""Transcribe tab: download media from a link (yt-dlp) and make an SRT with faster-whisper.

Both tools are OPTIONAL and run as subprocesses, so the app itself stays standard-library only:
- yt-dlp: `python -m yt_dlp` (this Python) or a `yt-dlp` executable on PATH.
- faster-whisper: `whisper_worker.py` runs under a Python the user picks (it may differ from this one).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from importlib.util import find_spec
from pathlib import Path

import audio_tools
import exporter
import naming
import settings
import srt_parser
import text_tools

HERE = Path(__file__).resolve().parent
WORKER = HERE / "whisper_worker.py"
NO_WINDOW = {"creationflags": 0x08000000} if sys.platform.startswith("win") else {}
PROCS = {}            # job id -> running Popen (kept out of JOBS so JOBS stays JSON)
MODELS = [            # (name, size, note)
    ("tiny", "75 MB", "fastest, rough"),
    ("base", "145 MB", "fast"),
    ("small", "480 MB", "good balance on CPU"),
    ("medium", "1.5 GB", "accurate, slow on CPU"),
    ("large-v3-turbo", "1.6 GB", "near large-v3 quality, much faster"),
    ("large-v3", "3 GB", "best quality, slowest"),
]
MODEL_REPOS = {"large-v3-turbo": "mobiuslabsgmbh--faster-whisper-large-v3-turbo"}
_PY_CACHE = {}


# ---------------------------------------------------------------- environment
def _run(cmd, timeout=30):
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=timeout, **NO_WINDOW)
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def find_pythons() -> list:
    found = [sys.executable]
    if sys.platform.startswith("win") and shutil.which("py"):
        try:
            _, out = _run(["py", "-0p"], 10)
            found += [m.group(1).strip() for m in re.finditer(r"([A-Za-z]:\\[^\r\n*]*?python\.exe)", out)]
        except (OSError, subprocess.SubprocessError):
            pass
    for name in ("python3", "python"):
        p = shutil.which(name)
        if p and "WindowsApps" not in p:
            found.append(p)
    seen, out = set(), []
    for p in found:
        key = os.path.normcase(os.path.abspath(p))
        if key not in seen and os.path.isfile(p):
            seen.add(key)
            out.append(p)
    return out


PROBE = ("import json,sys,importlib.util as u\n"
         "v=None\n"
         "if u.find_spec('faster_whisper'):\n"
         "  import importlib.metadata as m\n"
         "  v=m.version('faster-whisper')\n"
         "print(json.dumps({'version':sys.version.split()[0],'whisper':v}))")


def probe_python(py: str, fresh=False) -> dict:
    if not fresh and py in _PY_CACHE:
        return _PY_CACHE[py]
    info = {"path": py, "version": "?", "whisper": None}
    try:
        code, out = _run([py, "-c", PROBE], 20)
        line = next((l for l in out.splitlines() if l.startswith("{")), "")
        if line:
            info.update(json.loads(line))
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    _PY_CACHE[py] = info
    return info


_YTDLP = {}


def _ytdlp_choice(fresh=False):
    """Newest of: the yt_dlp module in this Python, a yt-dlp executable on PATH. -> (cmd, version)"""
    if _YTDLP and not fresh:
        return _YTDLP["cmd"], _YTDLP["version"]
    options = []
    if find_spec("yt_dlp"):
        options.append([sys.executable, "-m", "yt_dlp"])
    exe = shutil.which("yt-dlp")
    if exe:
        options.append([exe])
    best, best_v = None, ""
    for cmd in options:
        try:
            code, out = _run(cmd + ["--version"], 30)
            v = out.strip().splitlines()[-1].strip() if code == 0 and out.strip() else ""
        except (OSError, subprocess.SubprocessError):
            v = ""
        key = tuple(int(x) for x in re.findall(r"\d+", v))
        if best is None or key > tuple(int(x) for x in re.findall(r"\d+", best_v)):
            best, best_v = cmd, v
    _YTDLP.update(cmd=best, version=best_v)
    return best, best_v


def _ytdlp_cmd():
    return _ytdlp_choice()[0]


def models_folder() -> str:
    """Folder with one sub-folder per Whisper model (settings.json `models_folder`), else that of Sentence Lab when it
    is next to this app, so both share one copy. "" = only the Hugging Face cache."""
    own = settings.get("models_folder")
    if own:
        return own
    try:
        return next((str(d / "models") for d in sorted(HERE.parent.iterdir())
                     if (d / "sentence_lab" / "config.py").is_file() and (d / "models").is_dir()), "")
    except OSError:
        return ""


def set_models_folder(folder: str) -> None:
    folder = folder.strip().strip('"')
    if folder and not os.path.isdir(folder):
        raise ValueError("This folder does not exist.")
    settings.put("models_folder", folder)


def model_path(name: str) -> str:
    """What faster-whisper gets: the model's folder, or its name (Hugging Face cache, downloaded when missing)."""
    base = models_folder()
    p = os.path.join(base, name) if base else ""
    return p if p and os.path.isfile(os.path.join(p, "model.bin")) else name


def cached_models() -> list:
    hub = Path(os.environ.get("HF_HUB_CACHE") or os.environ.get("HUGGINGFACE_HUB_CACHE")
               or Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub")
    have = []
    for name, _, _ in MODELS:
        repo = MODEL_REPOS.get(name, f"Systran--faster-whisper-{name}")
        snaps = hub / f"models--{repo}" / "snapshots"
        if model_path(name) != name or snaps.is_dir() and any((s / "model.bin").exists() for s in snaps.iterdir()):
            have.append(name)
    return have


def status(fresh=False) -> dict:
    pys = [probe_python(p, fresh) for p in find_pythons()]
    cmd, ver = _ytdlp_choice(fresh)
    return {"pythons": pys, "ytdlp": cmd is not None, "ytdlp_version": ver,
            "ytdlp_kind": "" if not cmd else ("python module" if len(cmd) > 1 else "yt-dlp.exe"), "ffmpeg": audio_tools.find_ffmpeg() is not None,
            "models": [{"name": n, "size": s, "note": t} for n, s, t in MODELS], "cached": cached_models(),
            "models_folder": models_folder(), "models_folder_set": bool(settings.get("models_folder")),
            "nllb": {"cached": nllb_cached(), "langs": [[k, v[1]] for k, v in NLLB.items()]},
            "default_python": next((p["path"] for p in pys if p["whisper"]), sys.executable)}


# ---------------------------------------------------------------- jobs
def _new_job(kind: str) -> tuple:
    job_id = uuid.uuid4().hex
    job = {"kind": kind, "done": 0, "total": 1000, "errors": [], "files": [], "finished": False,
           "stage": "Starting...", "log": [], "lines": [], "media": "", "srt": "", "site_subs": [],
           "language": "", "duration": 0, "pos": 0, "elapsed": 0, "cancelled": False}
    exporter.JOBS[job_id] = job
    return job_id, job


def _log(job, line):
    line = line.rstrip()
    if line:
        job["log"] = (job["log"] + [line])[-40:]


def _stream(job_id, job, cmd, on_line, env=None):
    """Run cmd, call on_line for every output line. Returns exit code (or None if cancelled)."""
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            bufsize=1, text=True, encoding="utf-8", errors="replace", env=env, **NO_WINDOW)
    PROCS[job_id] = proc
    if job["cancelled"]:                 # Cancel was clicked just before the process existed
        proc.kill()
    try:
        for raw in proc.stdout:
            for line in raw.replace("\r", "\n").split("\n"):
                if line.strip():
                    on_line(line)
        return proc.wait()
    finally:
        PROCS.pop(job_id, None)


def cancel(job_id: str) -> bool:
    job = exporter.JOBS.get(job_id)
    if job:
        job["cancelled"] = True
    p = PROCS.get(job_id)
    if p and p.poll() is None:
        p.kill()
        return True
    return False


def start(p: dict) -> str:
    job_id, job = _new_job("transcribe")
    threading.Thread(target=_run_job, args=(job_id, job, p), daemon=True).start()
    return job_id


def _run_job(job_id, job, p):
    try:
        transcribe = p.get("transcribe", True)
        share = 350 if (p["source"] == "link" and transcribe) else (1000 if p["source"] == "link" else 0)
        media = p.get("file", "")
        if p["source"] == "link":
            media = _download(job_id, job, p, share)
        if job["cancelled"]:
            raise RuntimeError("Cancelled.")
        job["media"] = media
        if transcribe:
            _whisper(job_id, job, p, media, share)
        job["done"] = 1000
        job["stage"] = "Done"
    except Exception as e:
        job["errors"].append(str(e))
        job["stage"] = "Cancelled" if job["cancelled"] else "Failed"
    finally:
        job["finished"] = True


_PCT = re.compile(r"\[download\]\s+([\d.]+)%")


def _download(job_id, job, p, share) -> str:
    cmd = _ytdlp_cmd()
    if not cmd:
        raise RuntimeError("yt-dlp is not installed (use the Install button).")
    out_dir = Path(p["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    args = ["--newline", "--progress", "--no-playlist", "--encoding", "utf-8", "-P", str(out_dir),
            "-o", "%(title).90B [%(id)s].%(ext)s", "--print", "after_move:filepath", "--windows-filenames"]
    if p.get("video"):
        args += ["-f", "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*+ba/b", "--merge-output-format", "mp4"]
    else:
        args += ["-f", "bestaudio[ext=m4a]/bestaudio/best"]
    if p.get("site_subs"):
        args += ["--write-subs", "--sub-langs", "all,-live_chat", "--convert-subs", "srt"]
    ff = audio_tools.find_ffmpeg()
    if ff:
        args += ["--ffmpeg-location", ff]
    job["stage"] = "Downloading..."
    paths = []

    def on_line(line):
        m = _PCT.search(line)
        if m:
            job["done"] = int(float(m.group(1)) / 100 * share)
            job["stage"] = "Downloading... " + m.group(1) + "%"
            return
        s = line.strip()
        if os.path.isabs(s) and os.path.isfile(s):
            paths.append(s)
        else:
            _log(job, line)

    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    code = _stream(job_id, job, cmd + args + ["--", p["url"]], on_line, env)
    if job["cancelled"]:
        raise RuntimeError("Cancelled.")
    if code != 0 or not paths:
        last = next((l for l in reversed(job["log"]) if "ERROR" in l), job["log"][-1] if job["log"] else "")
        raise RuntimeError("Download failed. " + last)
    media = paths[-1]
    stem = Path(media).stem
    job["site_subs"] = sorted(str(s) for s in out_dir.glob(glob_escape(stem) + ".*.srt")
                              if not re.search(r"\.(edited|retimed|second)\.srt$", s.name))
    job["done"] = share
    return media


def glob_escape(s: str) -> str:
    return re.sub(r"([\[\]*?])", r"[\1]", s)


def _whisper(job_id, job, p, media, share):
    if not media or not os.path.isfile(media):
        raise RuntimeError("Media file not found.")
    py = p.get("python") or sys.executable
    out_dir = Path(p.get("srt_dir") or Path(media).parent)
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = naming.unique_stem(out_dir, Path(media).stem, [".srt", ".words.json"] + ([".txt"] if p.get("save_txt") else []), False)
    out = str(out_dir / (stem + ".srt"))
    name = p.get("model") or "small"
    model, base = model_path(name), models_folder()
    to = os.path.join(base, name) if base and name not in cached_models() else ""      # a missing model is downloaded there
    args = {"media": media, "out": out, "model": model, "to": to, "language": p.get("language") or "",
            "device": p.get("device") or "cpu", "vad": p.get("vad", True), "mode": p.get("mode") or "sentences",
            "max_dur": p.get("max_dur") or 12, "prompt": p.get("prompt") or "", "reference": p.get("reference") or "",
            "ffmpeg": audio_tools.find_ffmpeg() or ""}
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", HF_HUB_DISABLE_SYMLINKS_WARNING="1")

    def attempt(device):
        args["device"] = device
        result = {}

        def on_line(line):
            if not line.startswith("@@"):
                _log(job, line)
                return
            try:
                m = json.loads(line[2:])
            except ValueError:
                return
            if "error" in m:
                result["error"] = m["error"]
            elif "done" in m:
                result.update(m)
            elif m.get("stage") == "model":
                job["stage"] = m.get("msg", "Loading model...")
            elif m.get("stage") == "model_ready":
                job["stage"] = "Model ready"
            elif m.get("stage") == "decode":
                job["stage"] = m.get("msg", "Reading audio...")
            elif m.get("stage") == "transcribe":
                job["language"], job["duration"] = m.get("language", ""), m.get("duration", 0)
                job["stage"] = f"Transcribing ({job['language']})..."
            elif "pos" in m:
                job["pos"], job["elapsed"] = m["pos"], m.get("elapsed", 0)
                if job["duration"]:
                    job["done"] = share + int(min(1, m["pos"] / job["duration"]) * (1000 - share))
                if m.get("t"):
                    job["lines"] = (job["lines"] + [{"s": m["s"], "e": m["e"], "t": m["t"]}])[-60:]

        code = _stream(job_id, job, [py, "-u", str(WORKER), json.dumps(args)], on_line, env)
        return code, result

    job["stage"] = "Starting Whisper..."
    code, res = attempt(args["device"])
    if not job["cancelled"] and "done" not in res and args["device"] != "cpu":
        job["errors"].append(f"GPU failed ({res.get('error') or 'worker exited'}) - retrying on CPU.")
        job["lines"] = []
        code, res = attempt("cpu")
    if job["cancelled"]:
        raise RuntimeError("Cancelled.")
    if "done" not in res:
        raise RuntimeError(res.get("error") or ("Whisper stopped (exit code %s). " % code) + (job["log"][-1] if job["log"] else ""))
    job["srt"] = res["done"]
    job["count"] = res.get("count", 0)
    if p.get("save_txt"):
        cues = srt_parser.parse_srt(srt_parser.read_text(res["done"]))
        txt = str(out_dir / (stem + ".txt"))
        Path(txt).write_text(text_tools.srt_to_text(cues, p.get("txt_options") or {}) + "\n", encoding="utf-8")
        job["txt"] = txt


def get_model(p: dict) -> str:
    """Download a Whisper model (user clicks a button): into the models folder, or the Hugging Face cache without one."""
    job_id, job = _new_job("install")
    name, base = p["model"], models_folder()

    def run():
        result = {}

        def on_line(line):
            if line.startswith("@@"):
                result.update(json.loads(line[2:]))
            else:
                _log(job, line)
        try:
            size = next(s for n, s, _ in MODELS if n == name)
            job["stage"] = f"Downloading {name} ({size})..."
            args = {"get": name, "to": os.path.join(base, name) if base else ""}
            env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", HF_HUB_DISABLE_SYMLINKS_WARNING="1")
            _stream(job_id, job, [p["python"], "-u", str(WORKER), json.dumps(args)], on_line, env)
            if job["cancelled"]:
                raise RuntimeError("Cancelled.")
            if not result.get("done"):
                raise RuntimeError(result.get("error") or "The download stopped.")
            job["stage"] = "Installed"
            job["done"] = 1000
        except Exception as e:
            job["errors"].append(str(e))
            job["stage"] = "Cancelled" if job["cancelled"] else "Failed"
        finally:
            job["finished"] = True

    threading.Thread(target=run, daemon=True).start()
    return job_id


def install(p: dict) -> str:
    """pip install faster-whisper / yt-dlp into the chosen Python (user clicks a button)."""
    job_id, job = _new_job("install")
    what = p.get("what")
    py = p.get("python") or sys.executable
    pkgs = {"whisper": ["faster-whisper"], "ytdlp": ["yt-dlp"]}.get(what)

    def run():
        try:
            if not pkgs:
                raise RuntimeError("Unknown package.")
            target = py if what == "whisper" else sys.executable
            job["stage"] = f"Installing {' '.join(pkgs)}..."
            code = _stream(job_id, job, [target, "-m", "pip", "install", "--upgrade", *pkgs],
                           lambda l: _log(job, l), dict(os.environ, PYTHONIOENCODING="utf-8"))
            if code != 0:
                raise RuntimeError("pip failed: " + (job["log"][-1] if job["log"] else f"exit code {code}"))
            _PY_CACHE.pop(target, None)
            _YTDLP.clear()
            job["stage"] = "Installed"
            job["done"] = 1000
        except Exception as e:
            job["errors"].append(str(e))
            job["stage"] = "Failed"
        finally:
            job["finished"] = True

    threading.Thread(target=run, daemon=True).start()
    return job_id


# ---------------------------------------------------------------- offline translation (NLLB-200)
TR_WORKER = HERE / "translate_worker.py"
NLLB_REPO = "JustFrederik/nllb-200-distilled-600M-ct2-int8"
NLLB = {  # short code -> (NLLB code, name)
    "no": ("nob_Latn", "Norwegian (Bokmål)"), "nn": ("nno_Latn", "Norwegian (Nynorsk)"), "en": ("eng_Latn", "English"),
    "fa": ("pes_Arab", "Persian"), "ar": ("arb_Arab", "Arabic"), "de": ("deu_Latn", "German"), "fr": ("fra_Latn", "French"),
    "es": ("spa_Latn", "Spanish"), "it": ("ita_Latn", "Italian"), "pt": ("por_Latn", "Portuguese"), "nl": ("nld_Latn", "Dutch"),
    "sv": ("swe_Latn", "Swedish"), "da": ("dan_Latn", "Danish"), "fi": ("fin_Latn", "Finnish"), "tr": ("tur_Latn", "Turkish"),
    "ru": ("rus_Cyrl", "Russian"), "uk": ("ukr_Cyrl", "Ukrainian"), "pl": ("pol_Latn", "Polish"), "ja": ("jpn_Jpan", "Japanese"),
    "zh": ("zho_Hans", "Chinese"), "ko": ("kor_Hang", "Korean"), "hi": ("hin_Deva", "Hindi"), "ur": ("urd_Arab", "Urdu"),
    "ps": ("pbt_Arab", "Pashto"), "tg": ("tgk_Cyrl", "Tajik"), "ku": ("kmr_Latn", "Kurdish (Kurmanji)"),
}


def nllb_cached() -> bool:
    hub = Path(os.environ.get("HF_HUB_CACHE") or os.environ.get("HUGGINGFACE_HUB_CACHE")
               or Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub")
    snaps = hub / ("models--" + NLLB_REPO.replace("/", "--")) / "snapshots"
    return snaps.is_dir() and any((s / "model.bin").exists() and (s / "tokenizer.json").exists() for s in snaps.iterdir())


def translate(p: dict) -> str:
    """Translate an SRT line by line, keeping its timings. Output: '<stem>.<tgt>.srt' next to it."""
    job_id, job = _new_job("translate")

    def run():
        try:
            src = Path(p["srt"])
            stem = naming.unique_stem(src.parent, src.stem + "." + p["tgt"], [".srt"], False)
            out = str(src.parent / (stem + ".srt"))
            args = {"srt": str(src), "out": out, "src": NLLB[p["src"]][0], "tgt": NLLB[p["tgt"]][0],
                    "device": p.get("device") or "cpu", "repo": NLLB_REPO}
            res = {}

            def on_line(line):
                if not line.startswith("@@"):
                    _log(job, line)
                    return
                try:
                    m = json.loads(line[2:])
                except ValueError:
                    return
                if "error" in m:
                    res["error"] = m["error"]
                elif "done" in m:
                    res.update(m)
                elif m.get("stage") == "model":
                    job["stage"] = m.get("msg", "Loading model...")
                elif m.get("stage") == "translate":
                    job["duration"] = m.get("total", 0)
                    job["stage"] = "Translating..."
                elif "pos" in m:
                    job["pos"], job["elapsed"] = m["pos"], m.get("elapsed", 0)
                    job["done"] = int(m["pos"] / max(1, job["duration"]) * 1000)
                    job["lines"] = (job["lines"] + [{"s": m.get("s", ""), "t": m.get("t", "")}])[-60:]

            env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", HF_HUB_DISABLE_SYMLINKS_WARNING="1")
            job["stage"] = "Starting..."
            code = _stream(job_id, job, [p["python"], "-u", str(TR_WORKER), json.dumps(args)], on_line, env)
            if job["cancelled"]:
                raise RuntimeError("Cancelled.")
            if "done" not in res:
                raise RuntimeError(res.get("error") or f"Translation stopped (exit code {code}). " + (job["log"][-1] if job["log"] else ""))
            job["srt"], job["count"] = res["done"], res.get("count", 0)
            job["done"], job["stage"] = 1000, "Done"
        except Exception as e:
            job["errors"].append(str(e))
            job["stage"] = "Cancelled" if job["cancelled"] else "Failed"
        finally:
            job["finished"] = True

    threading.Thread(target=run, daemon=True).start()
    return job_id
