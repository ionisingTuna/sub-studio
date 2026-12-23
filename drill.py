"""Listening drill: one MP3 for walks / the car - sentence, pause, repeat (optionally slow first) -
plus an .lrc file so music players show the sentence (and translation) while it plays.

Clips are decoded by ffmpeg to one PCM format, joined with the stdlib `wave` module, then encoded once.
"""
from __future__ import annotations

import os
import random
import subprocess
import sys
import tempfile
import threading
import uuid
import wave
from pathlib import Path

import align
import audio_tools
import exporter
import naming
import srt_parser
import storage
import text_tools

RATE = 24000                       # mono 16-bit: plenty for speech, small files
_NO_WINDOW = {"creationflags": 0x08000000} if sys.platform.startswith("win") else {}


def start(params: dict) -> str:
    job_id = uuid.uuid4().hex
    job = {"done": 0, "total": 0, "errors": [], "files": [], "finished": False, "output": "", "lrc": "", "duration": 0}
    exporter.JOBS[job_id] = job
    threading.Thread(target=_run, args=(job, params), daemon=True).start()
    return job_id


def _pcm(src: str, start_ms: int, end_ms: int, tempo: float = 1.0) -> bytes:
    ff = audio_tools.find_ffmpeg()
    args = [ff, "-hide_banner", "-loglevel", "error", "-ss", f"{max(0, start_ms) / 1000:.3f}", "-i", src,
            "-t", f"{max(0.05, (end_ms - start_ms) / 1000):.3f}", "-vn", "-ac", "1", "-ar", str(RATE)]
    if tempo != 1.0:
        args += ["-filter:a", f"atempo={tempo}"]
    r = subprocess.run(args + ["-f", "s16le", "-"], capture_output=True, **_NO_WINDOW)
    if r.returncode != 0:
        raise RuntimeError((r.stderr.decode("utf-8", "replace").strip() or "ffmpeg failed").splitlines()[-1])
    return r.stdout


def _silence(sec: float) -> bytes:
    return b"\x00\x00" * int(RATE * max(0.0, sec))


def _lrc_ts(sec: float) -> str:
    m, s = divmod(max(0.0, sec), 60)
    return f"[{int(m):02d}:{s:05.2f}]"


def _one_line(text: str) -> str:
    return " ".join(text_tools.clean_lines(text or "", {"html": True, "ass": True}))


def _run(job: dict, p: dict) -> None:
    try:
        cues = srt_parser.parse_srt(srt_parser.read_text(p["srt_path"]))
        by_id = {c.id: c for c in cues}
        chosen = [by_id[i] for i in sorted(p["ids"]) if i in by_id]
        if p.get("order") == "random":
            random.shuffle(chosen)
        second = align.align_paths(cues, p.get("srt2_path", ""), p.get("shift2", 0))["texts"]
        out_dir = Path(p["out_dir"])
        out_dir.mkdir(parents=True, exist_ok=True)
        stem = naming.unique_stem(out_dir, naming.clean(Path(p["audio_path"]).stem)[:80] + " - drill", [".mp3", ".lrc"], False)
        job["total"] = len(chosen) + 1
        lrc = [f"[ti:{stem}]", "[by:Sub Studio]"]
        with tempfile.TemporaryDirectory() as tmp:
            wav_path = Path(tmp) / "drill.wav"
            pos = 0.0
            with wave.open(str(wav_path), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(RATE)

                def put(data: bytes):
                    nonlocal pos
                    w.writeframes(data)
                    pos += len(data) / 2 / RATE

                put(_silence(0.8))
                for n, c in enumerate(chosen, 1):
                    try:
                        a, b = max(0, c.start - p["pre_ms"]), c.end + p["post_ms"]
                        clip = _pcm(p["audio_path"], a, b)
                        clip_sec = len(clip) / 2 / RATE
                        text = _one_line(c.text)
                        tr = _one_line(second[c.id]) if c.id < len(second) else ""
                        lrc.append(_lrc_ts(pos) + text + (f"  /  {tr}" if tr else ""))
                        plays = []
                        if p.get("slow"):
                            plays.append(_pcm(p["audio_path"], a, b, 0.8))
                        plays += [clip] * p["repeats"]
                        for k, data in enumerate(plays):
                            put(data)
                            gap = p["gap"]
                            pause = clip_sec * -gap if gap < 0 else gap          # negative = times the clip length
                            put(_silence(pause if k < len(plays) - 1 else max(pause, p["between"])))
                    except Exception as e:
                        job["errors"].append(f"#{c.index}: {e}")
                    job["done"] = n
            job["duration"] = round(pos)
            out = out_dir / (stem + ".mp3")
            part = out_dir / (stem + ".part.mp3")
            audio_tools._ffmpeg(["-i", str(wav_path), "-c:a", "libmp3lame", "-q:a", "5",
                                 "-metadata", f"title={stem}", "-metadata", "genre=Speech", str(part)])
            storage.replace(part, out)
        (out_dir / (stem + ".lrc")).write_text("\n".join(lrc) + "\n", encoding="utf-8")
        job["output"], job["lrc"] = str(out), str(out_dir / (stem + ".lrc"))
        job["files"] = [out.name]
        job["done"] = job["total"]
    except Exception as e:
        job["errors"].append(str(e))
    finally:
        job["finished"] = True
