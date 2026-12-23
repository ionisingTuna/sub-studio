"""Tiny local web server: serves the UI and a JSON API (standard library only)."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import socket
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import align
import anki
import audio_tools
import dialogs
import dictionary
import drill
import exporter
import naming
import nt_export
import settings
import speech
import srt_parser
import storage
import text_tools
import transcribe
import vocab
import words

_HERE = Path(__file__).resolve().parent
# Works with the "static/" sub-folder or with all files placed next to server.py
STATIC = _HERE / "static" if (_HERE / "static" / "index.html").is_file() else _HERE
TOKEN = secrets.token_urlsafe(16)
STATE = {"audio": None, "clips": None}

AUDIO_MIME = {".m4a": "audio/mp4", ".mp4": "audio/mp4", ".m4v": "audio/mp4", ".webm": "audio/webm", ".mka": "audio/x-matroska", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac",
              ".ogg": "audio/ogg", ".opus": "audio/ogg", ".aac": "audio/aac"}


# Fixed types: Windows takes them from the registry, where .js can be wrong (then the page has no scripts)
STATIC_MIME = {".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
               ".png": "image/png", ".ico": "image/x-icon"}


class ApiError(Exception):
    pass


def _int(v, default=0, lo=0):
    try:
        return max(lo, int(v))
    except (TypeError, ValueError):
        return default


def _signed(v, default=0):
    try:
        return max(-3600000, min(3600000, int(v)))
    except (TypeError, ValueError):
        return default


def _second(b):
    """Second subtitle parameters (optional)."""
    p = (b.get("srt2_path") or "").strip()
    if p and not os.path.isfile(p):
        raise ApiError("Second subtitle file not found.")
    return {"srt2_path": p, "shift2": _signed(b.get("shift2"))}


def _load_cues(path: str):
    if not path or not os.path.isfile(path):
        raise ApiError("Subtitle file not found.")
    cues = srt_parser.parse_srt(srt_parser.read_text(path))
    if not cues:
        raise ApiError("No subtitles found in this file.")
    return cues


# ---------------------------------------------------------------- API handlers
def api_browse(b):
    try:
        return {"path": dialogs.pick(b.get("kind", "audio"), b.get("initial", ""), str(b.get("name") or ""))}
    except RuntimeError as e:
        raise ApiError(str(e))


def api_load(b):
    cues = _load_cues(b.get("srt_path", "").strip())
    audio = b.get("audio_path", "").strip()
    ok = bool(audio) and os.path.isfile(audio)
    STATE["audio"] = audio if ok else None
    out = {"cues": [c.to_dict() for c in cues], "audio_ok": ok, "ffmpeg": audio_tools.find_ffmpeg() is not None}
    srt2 = (b.get("srt2_path") or "").strip()
    if srt2:
        try:
            al = align.align_paths(cues, srt2, _signed(b.get("shift2")))
        except (ValueError, OSError) as e:      # the first subtitle still loads
            out["second"] = {"error": f"Second subtitle: {e}"}
            return out
        for d, t in zip(out["cues"], al["texts"]):
            d["text2"] = t
        out["second"] = {"matched": al["matched"], "total": al["total"], "shared": al.get("shared", 0),
                         "rtl": align.is_rtl(" ".join(al["texts"])[:4000])}
    return out


def api_preview_name(b):
    c = b.get("cue") or {"index": 1, "start": 1000, "end": 3500, "text": "Hello world, this is a sample"}
    cue = srt_parser.Cue(0, c["index"], c["start"], c["end"], c["text"])
    ctx = {"pad": _int(b.get("pad"), 3, 1), "text_len": _int(b.get("text_len"), 40, 1),
           "audio_stem": Path(b.get("audio_path") or "audio").stem or "audio",
           "srt_stem": Path(b.get("srt_path") or "subtitles").stem or "subtitles"}
    stem = naming.render(b.get("template", ""), cue, _int(b.get("seq"), 1, 1), ctx)
    exts = []
    if b.get("save_audio"):
        exts.append(audio_tools.out_extension(b.get("audio_path") or "x.mp3", b.get("audio_format", "same")))
    if b.get("save_text"):
        exts.append(".srt" if b.get("text_format") == "srt" else ".txt")
    return {"files": [stem + e for e in exts] or [stem]}


def api_export(b):
    ids = [int(i) for i in b.get("ids", [])]
    if not ids:
        raise ApiError("Select at least one subtitle.")
    if not (b.get("save_audio") or b.get("save_text")):
        raise ApiError("Enable audio clips and/or text files.")
    if not b.get("out_dir", "").strip():
        raise ApiError("Choose an output folder.")
    _load_cues(b.get("srt_path", ""))
    if b.get("save_audio"):
        if not os.path.isfile(b.get("audio_path", "")):
            raise ApiError("Audio file not found.")
        if not audio_tools.find_ffmpeg():
            raise ApiError("ffmpeg not found. Install it and make sure it is in PATH.")
    params = {
        "srt_path": b["srt_path"], "audio_path": b.get("audio_path", ""), "out_dir": b["out_dir"].strip(),
        "ids": ids, "pre_ms": _int(b.get("pre_ms")), "post_ms": _int(b.get("post_ms")),
        "save_audio": bool(b.get("save_audio")), "save_text": bool(b.get("save_text")),
        "audio_format": b.get("audio_format", "same"), "text_format": b.get("text_format", "txt"),
        "template": b.get("template", "{n}"), "pad": _int(b.get("pad"), 3, 1),
        "text_len": _int(b.get("text_len"), 40, 1), "overwrite": b.get("overwrite") == "overwrite",
        **_second(b),
    }
    return {"job": exporter.start(params)}


def api_text(b):
    cues = _load_cues(b.get("srt_path", "").strip())
    text = text_tools.srt_to_text(cues, b.get("options", {}))
    return {"text": text, "count": len(cues)}


def api_open_folder(b):
    p = b.get("path", "")
    if not (os.path.isdir(p) or os.path.isfile(p)):
        raise ApiError("Path does not exist.")
    if b.get("select") and os.path.isfile(p) and sys.platform.startswith("win"):
        subprocess.Popen(["explorer", "/select,", os.path.normpath(p)])     # folder with the file highlighted
    elif sys.platform.startswith("win"):
        os.startfile(p)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", p])
    else:
        subprocess.Popen(["xdg-open", p])
    return {}


def api_anki_template(b):
    return anki.template_info()


def api_anki_decks(b):
    if b.get("forget"):
        anki.forget_deck(int(b["forget"]))
    return {"decks": anki.load_decks()}


def api_anki_scan(b):
    try:
        items = anki.scan_folder(b.get("folder", "").strip())
    except ValueError as e:
        raise ApiError(str(e))
    STATE["clips"] = b.get("folder", "").strip()
    return {"items": [{k: v for k, v in it.items() if k != "audio"} for it in items]}


def api_anki_export(b):
    name = (b.get("deck_name") or "").strip()
    if not name:
        raise ApiError("Enter a deck name.")
    try:
        deck_id = int(str(b.get("deck_id", "")).strip())
    except ValueError:
        raise ApiError("Deck ID must be a whole number.")
    if not (1 < deck_id < 2 ** 53):
        raise ApiError("Deck ID must be a positive number (e.g. 1733200000000).")
    out_dir = (b.get("out_dir") or "").strip()
    if not out_dir:
        raise ApiError("Choose an output folder for the .apkg file.")
    file_stem = naming.clean(b.get("file_name") or name.replace("::", " - ")) or "deck"
    params = {
        "source": b.get("source", "app"), "deck_name": name, "deck_id": deck_id,
        "out_path": str(Path(out_dir) / (file_stem + ".apkg")),
        "order": "random" if b.get("order") == "random" else "order",
        "text_on_front": bool(b.get("text_on_front")), "tags": b.get("tags", ""), "dictation": bool(b.get("dictation")),
        "focus": {str(k): str(v)[:60] for k, v in (b.get("focus") or {}).items()} if isinstance(b.get("focus"), dict) else {},
        "skip_no_text": b.get("skip_no_text", True),
        "footer": str(b.get("footer") or "")[:5000], "footer_on_front": bool(b.get("footer_on_front")),
        "make_apkg": b.get("make_apkg", True) is not False, "make_html": bool(b.get("make_html")),
    }
    if not (params["make_apkg"] or params["make_html"]):
        raise ApiError("Choose at least one output: Anki package and/or HTML.")
    if params["source"] == "app":
        ids = [int(i) for i in b.get("ids", [])]
        if not ids:
            raise ApiError("Select at least one subtitle in the Cut Audio tab.")
        _load_cues(b.get("srt_path", ""))
        if not os.path.isfile(b.get("audio_path", "")):
            raise ApiError("Audio file not found (set it in the Cut Audio tab).")
        if not audio_tools.find_ffmpeg():
            raise ApiError("ffmpeg not found. Install it and make sure it is in PATH.")
        params.update(srt_path=b["srt_path"], audio_path=b["audio_path"], ids=ids,
                      pre_ms=_int(b.get("pre_ms")), post_ms=_int(b.get("post_ms")), **_second(b))
    else:
        folder = (b.get("folder") or "").strip()
        if not os.path.isdir(folder):
            raise ApiError("Clips folder not found.")
        params["folder"] = folder
        if isinstance(b.get("files"), list):
            params["files"] = [str(f) for f in b["files"]]
            if not params["files"]:
                raise ApiError("Select at least one clip.")
    return {"job": anki.start(params)}


def _check_python(py):
    if not py:
        return sys.executable
    known = {os.path.normcase(os.path.abspath(p)) for p in transcribe.find_pythons()}
    if os.path.normcase(os.path.abspath(py)) not in known:
        raise ApiError("Unknown Python interpreter.")
    return py


def api_tr_status(b):
    return transcribe.status(bool(b.get("fresh")))


def api_tr_start(b):
    source = "link" if b.get("source") == "link" else "file"
    p = {"source": source, "transcribe": bool(b.get("transcribe", True)), "python": _check_python(b.get("python")),
         "model": str(b.get("model") or "small"), "language": str(b.get("language") or "").strip().lower(),
         "device": b.get("device") if b.get("device") in ("cpu", "cuda", "auto") else "cpu",
         "vad": bool(b.get("vad", True)),
         "mode": b.get("mode") if b.get("mode") in ("segments", "reference") else "sentences",
         "srt_dir": str(b.get("srt_dir") or "").strip(), "save_txt": bool(b.get("save_txt")),
         "txt_options": b.get("txt_options") if isinstance(b.get("txt_options"), dict) else {},
         "max_dur": max(3, min(30, _int(b.get("max_dur"), 12))), "prompt": str(b.get("prompt") or "")[:500],
         "video": bool(b.get("video")), "site_subs": bool(b.get("site_subs"))}
    if p["mode"] == "reference":
        ref = str(b.get("reference") or "").strip()
        if not os.path.isfile(ref):
            raise ApiError("Choose the reference subtitle (its time ranges are used).")
        p["reference"] = ref
    if p["model"] not in {m[0] for m in transcribe.MODELS}:
        raise ApiError("Unknown model.")
    if source == "link":
        url = str(b.get("url") or "").strip()
        if not re.match(r"^https?://", url):
            raise ApiError("Paste a link that starts with http:// or https://")
        if not (b.get("out_dir") or "").strip():
            raise ApiError("Choose a download folder.")
        p.update(url=url, out_dir=b["out_dir"].strip())
    else:
        f = str(b.get("file") or "").strip()
        if not os.path.isfile(f):
            raise ApiError("Media file not found.")
        if not p["transcribe"]:
            raise ApiError("Nothing to do: enable Whisper transcription.")
        p["file"] = f
    if p["transcribe"] and not transcribe.probe_python(p["python"])["whisper"]:
        raise ApiError("faster-whisper is not installed for the chosen Python. Click Install first.")
    return {"job": transcribe.start(p)}


def api_tr_cancel(b):
    return {"ok": transcribe.cancel(str(b.get("job", "")))}


def api_tr_translate(b):
    srt = str(b.get("srt_path") or "").strip()
    _load_cues(srt)
    src, tgt = str(b.get("src") or ""), str(b.get("tgt") or "")
    if src not in transcribe.NLLB or tgt not in transcribe.NLLB:
        raise ApiError("Choose the languages.")
    if src == tgt:
        raise ApiError("Source and target language are the same.")
    py = _check_python(b.get("python"))
    if not transcribe.probe_python(py)["whisper"]:
        raise ApiError("Translation uses the packages of faster-whisper. Install faster-whisper in the Transcribe tab first.")
    return {"job": transcribe.translate({"srt": srt, "src": src, "tgt": tgt, "python": py,
                                         "device": b.get("device") if b.get("device") in ("cpu", "cuda") else "cpu"})}


def api_tr_model(b):
    if b.get("model") not in {m[0] for m in transcribe.MODELS}:
        raise ApiError("Unknown model.")
    py = _check_python(b.get("python"))
    if not transcribe.probe_python(py)["whisper"]:
        raise ApiError("Install faster-whisper first (Python for Whisper, below).")
    return {"job": transcribe.get_model({"model": b["model"], "python": py})}


def api_tr_models_folder(b):
    try:
        transcribe.set_models_folder(str(b.get("folder") or ""))
    except ValueError as e:
        raise ApiError(str(e))
    return {"folder": transcribe.models_folder()}


def api_tr_install(b):
    return {"job": transcribe.install({"what": b.get("what"), "python": _check_python(b.get("python"))})}


def _speech_key(b):
    try:
        py = speech.python(_check_python(b["python"]) if b.get("python") else "")
        return py, speech.choose(str(b.get("model") or "")), b.get("device") if b.get("device") in ("cpu", "cuda", "auto") else "cpu"
    except RuntimeError as e:
        raise ApiError(str(e))


def api_speech_warm(b):
    key = _speech_key(b)
    speech.warm(key)
    return {"model": key[1], "models": speech.models()}


def api_speech_check(b):
    pcm, start, end = str(b.get("pcm") or ""), max(0, _int(b.get("start"))) / 1000, _int(b.get("end")) / 1000
    if not pcm and (not STATE["audio"] or not 0 < end - start <= 60):
        raise ApiError("The recording is empty.")
    try:
        return speech.check(_speech_key(b), pcm, STATE["audio"] or "", start, end, bool(b.get("digits")))
    except RuntimeError as e:
        raise ApiError(str(e))


def api_peaks(b):
    if not STATE["audio"]:
        raise ApiError("Load an audio file first.")
    s, e = _int(b.get("start")), _int(b.get("end"))
    if e <= s or e - s > 600000:
        raise ApiError("Bad range.")
    try:
        return {"peaks": audio_tools.peaks(STATE["audio"], s, e, max(50, min(2000, _int(b.get("buckets"), 600))))}
    except RuntimeError as e:
        raise ApiError(str(e))


def api_save_srt(b):
    """Write edited subtitles to '<name>.edited.srt' next to the original (never touches the original)."""
    src = Path((b.get("srt_path") or "").strip())
    if not src.is_file():
        raise ApiError("Subtitle file not found.")
    cues = b.get("cues") or []
    if not isinstance(cues, list) or not cues:
        raise ApiError("Nothing to save.")
    dst = src if src.name.endswith(".edited.srt") else src.with_name(src.stem + ".edited.srt")
    lines = lambda t: re.sub(r"\n\s*\n", "\n", str(t or "").replace("\r\n", "\n").strip())   # no empty lines inside a cue
    out = []
    for c in sorted(cues, key=lambda c: _int(c.get("start"))):
        a, z = _int(c.get("start")), _int(c.get("end"))
        text = lines(c.get("text"))
        if text and z > a:
            out.append(f"{len(out) + 1}\n{srt_parser.fmt_ts(a)} --> {srt_parser.fmt_ts(z)}\n{text}\n")
    if not out:
        raise ApiError("Every subtitle is empty, so nothing was saved.")
    _write_srt(dst, out)
    res = {"path": str(dst), "count": len(out)}
    # Edited second lines: '<second name>.edited.srt' with the first subtitle's times, so they pair 1:1
    if b.get("save_text2"):
        src2 = Path((b.get("srt2_path") or "").strip())
        if (b.get("srt2_path") or "").strip() and src2.is_file():
            dst2 = src2 if src2.stem.endswith((".edited", ".second")) else src2.with_name(src2.stem + ".edited.srt")
        else:                                # typed second lines without a second subtitle file
            base = dst.stem[:-7] if dst.stem.endswith(".edited") else dst.stem
            dst2 = dst.with_name(base + ".second.srt")
        if dst2 == dst:
            raise ApiError("The first and second subtitle are the same file.")
        out2 = []
        for c in sorted(cues, key=lambda c: _int(c.get("start"))):
            a, z = _int(c.get("start")), _int(c.get("end"))
            t2 = lines(c.get("text2"))
            if t2 and z > a and str(c.get("text") or "").strip():
                out2.append(f"{len(out2) + 1}\n{srt_parser.fmt_ts(a)} --> {srt_parser.fmt_ts(z)}\n{t2}\n")
        if out2:
            _write_srt(dst2, out2)
            res.update(path2=str(dst2), count2=len(out2))
    return res


def _write_srt(dst: Path, blocks: list):
    tmp = dst.with_name(dst.name + ".part")
    tmp.write_text("\n".join(blocks), encoding="utf-8")
    storage.replace(tmp, dst)


def api_retime(b):
    """Cut by the times of a reference SRT: '<name>.retimed.srt' gets the reference's time ranges and the
    text of the first subtitle (word by word when Whisper's .words.json exists); the second subtitle is
    paired to the new ranges the same way as in /api/load and saved as '<second name>.retimed.srt'."""
    ref = _load_cues((b.get("ref_path") or "").strip())
    src = Path((b.get("srt_path") or "").strip())
    cues = _load_cues(str(src))
    wt = [] if src.stem.endswith(".edited") else words.load(str(src))
    clips = align.retime(ref, cues, wt)
    if not clips:
        raise ApiError("No text fell inside the reference time ranges. Do both files belong to the same audio?")
    base = src.stem[:-8] if src.stem.endswith(".retimed") else src.stem
    dst = src.with_name(base + ".retimed.srt")
    _write_srt(dst, [f"{i}\n{srt_parser.fmt_ts(a)} --> {srt_parser.fmt_ts(z)}\n{t}\n" for i, (a, z, t) in enumerate(clips, 1)])
    if wt:                                   # karaoke keeps working on the new file
        words.sidecar(str(dst)).write_text(words.sidecar(str(src)).read_text(encoding="utf-8"), encoding="utf-8")
    res = {"path": str(dst), "count": len(clips), "ref": len(ref), "words": bool(wt)}
    p2 = Path((b.get("srt2_path") or "").strip())
    if b.get("srt2_path") and p2.is_file():
        new = [srt_parser.Cue(i, i + 1, a, z, t) for i, (a, z, t) in enumerate(clips)]
        texts = align.align(new, align.load(str(p2)), _signed(b.get("shift2")))["texts"]
        base2 = p2.stem[:-8] if p2.stem.endswith(".retimed") else p2.stem
        dst2 = p2.with_name(base2 + ".retimed.srt")
        out2 = [(c, t.strip()) for c, t in zip(new, texts) if t.strip()]
        if out2:
            _write_srt(dst2, [f"{i}\n{srt_parser.fmt_ts(c.start)} --> {srt_parser.fmt_ts(c.end)}\n{t}\n" for i, (c, t) in enumerate(out2, 1)])
            res.update(path2=str(dst2), count2=len(out2))
    return res


def api_save_text(b):
    """Plain text from an SRT next to it (or in `out_dir`): '<name>.txt', never overwriting."""
    src = Path((b.get("srt_path") or "").strip())
    cues = _load_cues(str(src))
    text = text_tools.srt_to_text(cues, b.get("options") or {})
    if not text.strip():
        raise ApiError("No text in this subtitle file.")
    out_dir = Path((b.get("out_dir") or "").strip() or src.parent)
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = naming.unique_stem(out_dir, src.stem, [".txt"], False)
    dst = out_dir / (stem + ".txt")
    tmp = dst.with_name(dst.name + ".part")
    tmp.write_text(text + "\n", encoding="utf-8")
    storage.replace(tmp, dst)
    return {"path": str(dst)}


SESSION_EXT = ".json"


LOOK = {"ui": ("modern", "classic"), "colors": ("auto", "light", "dark")}


def saved_look() -> str:
    """The chosen design and colours as "modern,dark" ("" = never chosen), put into the page."""
    v = settings.get("look")
    v = v if isinstance(v, dict) else {}
    return "%s,%s" % (v["ui"], v["colors"]) if all(v.get(k) in ok for k, ok in LOOK.items()) else ""


def api_look(b):
    """Remember the design here too: the browser keeps its copy per port, and the port can change."""
    v = {k: b.get(k) for k in LOOK}
    if any(v[k] not in ok for k, ok in LOOK.items()):
        raise ApiError("Unknown design.")
    if settings.get("look") != v:
        settings.put("look", v)
    return v


# What the page remembers (fields, recent lists, folds). The browser's own copy belongs to one port, so the
# next start on another port would forget it. static/store.js sends changes and gets them back in the page.
REMEMBER_KEY = re.compile(r"^[A-Za-z][\w-]{0,40}$")


def remembered() -> dict:
    v = settings.get("remember")
    return v if isinstance(v, dict) else {}


def api_remember(b):
    """{values: {key: text or null}} -> merged into the saved values (null forgets one)."""
    new = b.get("values")
    if not isinstance(new, dict) or len(new) > 400:
        raise ApiError("Nothing to remember.")
    for k, v in new.items():
        if not REMEMBER_KEY.match(k) or not (v is None or isinstance(v, str) and len(v) <= 50000):
            raise ApiError("Bad value: %s" % k[:40])
    settings.merge("remember", new)
    return {}


def _session_path(b) -> Path:
    p = Path((b.get("path") or "").strip())
    if not str(p) or p.suffix.lower() != SESSION_EXT:
        raise ApiError("A session file ends with .session.json")
    return p


def api_session_save(b):
    """Write the study session (paths, selection, edits, position, settings) to a JSON file."""
    p = _session_path(b)
    data = b.get("data")
    if not isinstance(data, dict):
        raise ApiError("Nothing to save.")
    if not p.parent.is_dir():
        raise ApiError("Folder not found: %s" % p.parent)
    data = {"app": "Sub Studio", "kind": "session", "version": 1, **data}
    tmp = p.with_name(p.name + ".part")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    storage.replace(tmp, p)
    return {"path": str(p)}


def api_session_load(b):
    p = _session_path(b)
    if not p.is_file():
        raise ApiError("Session file not found.")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        raise ApiError("This is not a Sub Studio session file.")
    if not isinstance(data, dict) or data.get("kind") != "session":
        raise ApiError("This is not a Sub Studio session file.")
    return {"path": str(p), "data": data}


def api_drill(b):
    ids = [int(i) for i in b.get("ids", [])]
    if not ids:
        raise ApiError("Select at least one subtitle.")
    if not (b.get("out_dir") or "").strip():
        raise ApiError("Choose an output folder.")
    _load_cues(b.get("srt_path", ""))
    if not os.path.isfile(b.get("audio_path", "")):
        raise ApiError("Audio file not found.")
    if not audio_tools.find_ffmpeg():
        raise ApiError("ffmpeg not found. Install it and make sure it is in PATH.")
    try:
        gap = max(-4.0, min(20.0, float(b.get("gap", 3))))
    except (TypeError, ValueError):
        gap = 3.0
    return {"job": drill.start({
        "srt_path": b["srt_path"], "audio_path": b["audio_path"], "out_dir": b["out_dir"].strip(), "ids": ids,
        "pre_ms": _int(b.get("pre_ms")), "post_ms": _int(b.get("post_ms")), "repeats": max(1, min(5, _int(b.get("repeats"), 2))),
        "gap": gap, "between": 2.0, "slow": bool(b.get("slow")),
        "order": "random" if b.get("order") == "random" else "order", **_second(b)})}


def api_nt_export(b):
    ids = [int(i) for i in b.get("ids", [])]
    if not ids:
        raise ApiError("Select at least one subtitle.")
    if not (b.get("out_dir") or "").strip():
        raise ApiError("Choose an output folder.")
    _load_cues(b.get("srt_path", ""))
    audio = bool(b.get("audio"))
    if audio and not os.path.isfile(b.get("audio_path", "")):
        raise ApiError("Audio file not found (or untick \"Include the audio\").")
    if audio and not audio_tools.find_ffmpeg():
        raise ApiError("ffmpeg not found. Install it, or untick \"Include the audio\".")
    level = str(b.get("level") or "").strip()
    if level and not (level.isdigit() and 1 <= int(level) <= 10):
        raise ApiError("Level must be 1 to 10.")
    tags = ",".join(t.strip().replace(",", " ") for t in anki.parse_tags(str(b.get("tags") or "")) if t.strip())
    return {"job": nt_export.start({
        "srt_path": b["srt_path"], "audio_path": b.get("audio_path", ""), "out_dir": b["out_dir"].strip(), "ids": ids,
        "pre_ms": _int(b.get("pre_ms")), "post_ms": _int(b.get("post_ms")), "audio": audio, "tags": tags, "level": level,
        "file_name": str(b.get("file_name") or "").strip(), **_second(b)})}


def api_vocab_known(b):
    add, rem = b.get("add") or [], b.get("remove") or []
    if not (isinstance(add, list) and isinstance(rem, list)):
        raise ApiError("add / remove must be lists.")
    return vocab.known(str(b.get("lang") or ""), add[:20000], rem[:20000])


def api_dict_status(b):
    return dictionary.status()


def api_dict_folder(b):
    return dictionary.set_folder(str(b.get("folder") or ""))


def api_dict_word(b):
    return dictionary.lookup(str(b.get("w") or "")[:80])


ROUTES = {"/api/browse": api_browse, "/api/load": api_load, "/api/preview_name": api_preview_name,
          "/api/export": api_export, "/api/text": api_text, "/api/open_folder": api_open_folder,
          "/api/anki/template": api_anki_template, "/api/anki/scan": api_anki_scan,
          "/api/anki/export": api_anki_export, "/api/anki/decks": api_anki_decks,
          "/api/tr/status": api_tr_status, "/api/tr/start": api_tr_start, "/api/tr/cancel": api_tr_cancel,
          "/api/tr/install": api_tr_install, "/api/tr/model": api_tr_model, "/api/tr/models_folder": api_tr_models_folder, "/api/tr/translate": api_tr_translate, "/api/vocab/known": api_vocab_known,
          "/api/speech/warm": api_speech_warm, "/api/speech/check": api_speech_check,
          "/api/peaks": api_peaks, "/api/save_srt": api_save_srt, "/api/drill": api_drill,
          "/api/dict/status": api_dict_status, "/api/dict/folder": api_dict_folder, "/api/dict/word": api_dict_word, "/api/nt/export": api_nt_export,
          "/api/retime": api_retime, "/api/save_text": api_save_text,
          "/api/look": api_look, "/api/remember": api_remember,
          "/api/session/save": api_session_save, "/api/session/load": api_session_load}


# ---------------------------------------------------------------- HTTP handler
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _send(self, code, body, ctype="application/json", headers=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        return self.headers.get("X-Token") == TOKEN

    def _local_host(self):
        """Refuse other host names that point to this computer (DNS rebinding): the page holds the token."""
        host = re.sub(r":\d+$", "", self.headers.get("Host") or "").lower()
        return host in ("127.0.0.1", "localhost", "[::1]")

    def do_GET(self):
        if not self._local_host():
            return self._send(403, {"error": "forbidden"})
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/":
            page = STATIC / "index.html"
            if not page.is_file():
                msg = ("<h2>index.html not found</h2><p>Expected at: <code>%s</code></p>"
                       "<p>Put <b>index.html, style.css, app.js</b> in a folder named <b>static</b> "
                       "next to main.py (or directly next to main.py).</p>" % page)
                return self._send(500, msg, "text/html; charset=utf-8")
            html = page.read_text(encoding="utf-8").replace("__TOKEN__", TOKEN).replace("__LOOK__", saved_look())
            html = html.replace("__STORE__", json.dumps(remembered()).replace("<", "\\u003c"), 1)
            return self._send(200, html, "text/html; charset=utf-8")
        if u.path.startswith("/static/"):
            f = STATIC / Path(u.path).name
            if f.suffix in STATIC_MIME and f.is_file():
                return self._send(200, f.read_bytes(), STATIC_MIME[f.suffix])
            return self._send(404, {"error": "not found"})
        if u.path == "/favicon.ico":
            return self._send(200, (STATIC / "icon.ico").read_bytes(), "image/x-icon")
        if u.path == "/audio":
            return self._serve_audio(q, STATE["audio"])
        if u.path == "/clip":
            folder, name = STATE["clips"], q.get("f", [""])[0]
            ok = folder and name and Path(name).name == name and Path(name).suffix.lower() in anki.MEDIA_EXTS
            return self._serve_audio(q, os.path.join(folder, name) if ok else None)
        if u.path == "/dict_sound":
            if q.get("t", [""])[0] != TOKEN:
                return self._send(403, {"error": "forbidden"})
            try:
                data = dictionary.sound(*(q.get(k, [""])[0] for k in ("f", "e", "n")))
            except dictionary.ApiError as e:
                return self._send(e.code, {"error": e.msg})
            return self._send(200, data, "audio/mpeg")
        if u.path == "/api/job":
            if not self._authorized():
                return self._send(403, {"error": "forbidden"})
            job = exporter.JOBS.get(q.get("id", [""])[0])
            return self._send(200, job) if job else self._send(404, {"error": "unknown job"})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        if not self._authorized() or not self._local_host():
            return self._send(403, {"error": "forbidden"})
        fn = ROUTES.get(urlparse(self.path).path)
        if not fn:
            return self._send(404, {"error": "not found"})
        try:
            self._send(200, fn(json.loads(raw or b"{}")))
        except ApiError as e:
            self._send(400, {"error": str(e)})
        except dictionary.ApiError as e:
            self._send(e.code, {"error": e.msg})
        except ConnectionError:              # the page was closed or reloaded meanwhile
            pass
        except Exception as e:
            self._send(500, {"error": f"{type(e).__name__}: {e}"})

    def _serve_audio(self, q, p):
        if q.get("t", [""])[0] != TOKEN:
            return self._send(403, {"error": "forbidden"})
        if not p or not os.path.isfile(p):
            return self._send(404, {"error": "no audio loaded"})
        size = os.path.getsize(p)
        ext = Path(p).suffix.lower()
        ctype = AUDIO_MIME.get(ext) or mimetypes.guess_type(p)[0] or "application/octet-stream"
        start, end, code = 0, size - 1, 200
        rng = self.headers.get("Range", "")
        if rng.startswith("bytes="):
            s, _, e = rng[6:].partition("-")
            try:
                if s == "":
                    start = max(0, size - int(e))
                else:
                    start = int(s)
                    if e:
                        end = min(int(e), size - 1)
                code = 206
            except ValueError:
                start, end, code = 0, size - 1, 200
        if start > end or start >= size:
            return self._send(416, b"", headers={"Content-Range": f"bytes */{size}"})
        length = end - start + 1
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        try:
            with open(p, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows SO_REUSEADDR lets a second process bind a port that is already in use.
    allow_reuse_address = not sys.platform.startswith("win")

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], ConnectionError):       # a closed page is not an error
            super().handle_error(request, client_address)


def _port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        if s.connect_ex(("127.0.0.1", port)) == 0:   # something is already listening
            return False
    return True


def create_server(port: int = 8765) -> ThreadingHTTPServer:
    """Use the requested port if free, otherwise the next free one."""
    for p in range(port, port + 50):
        if not _port_free(p):
            continue
        try:
            return _Server(("127.0.0.1", p), Handler)
        except OSError:
            continue
    return _Server(("127.0.0.1", 0), Handler)
