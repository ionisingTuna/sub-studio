"""Check my words (shadowing): what Whisper hears in a short recording of the user.

One `whisper_worker.py` process in "serve" mode is kept with its model loaded, because loading takes seconds.
It ends when the app ends (stdin closes) or after IDLE seconds without work, to give the memory back.
Only models that are already on this computer are used; nothing is downloaded here."""
from __future__ import annotations

import json
import os
import subprocess
import threading

import audio_tools
import transcribe

IDLE = 900
_LOCK = threading.Lock()
_NOW = {}                       # "p": the running worker, "key": (python, model, device), "timer": the idle timer


def models() -> list:
    """Models on this computer, smallest first."""
    return transcribe.cached_models()


def choose(model: str) -> str:
    have = models()
    if not have:
        raise RuntimeError("There is no Whisper model on this computer yet. Download one in the Transcribe tab, under Model.")
    return model if model in have else next((m for m in ("large-v3-turbo", "small", "medium") if m in have), have[-1])


def python(wanted: str) -> str:
    for py in [wanted] + transcribe.find_pythons():
        if py and transcribe.probe_python(py)["whisper"]:
            return py
    raise RuntimeError("This needs faster-whisper. Install it in the Transcribe tab (free, runs on your computer).")


def _stop():
    p = _NOW.pop("p", None)
    if p and p.poll() is None:
        p.kill()


def _idle():
    if _LOCK.acquire(blocking=False):           # busy: the timer is set again after the work
        try:
            _stop()
        finally:
            _LOCK.release()


def _read(p) -> dict:
    """Next answer of the worker; other output (warnings) is skipped."""
    last = ""
    for line in p.stdout:
        if line.startswith("@@"):
            return json.loads(line[2:])
        last = line.strip() or last
    return {"error": last or "Whisper stopped"}


def _worker(key):
    p = _NOW.get("p")
    if p and p.poll() is None and _NOW.get("key") == key:
        return p
    _stop()
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1", HF_HUB_DISABLE_SYMLINKS_WARNING="1")
    args = {"serve": True, "model": transcribe.model_path(key[1]), "device": key[2], "ffmpeg": audio_tools.find_ffmpeg() or ""}
    p = subprocess.Popen([key[0], "-u", str(transcribe.WORKER), json.dumps(args)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", env=env, **transcribe.NO_WINDOW)
    first = _read(p)
    if not first.get("ready"):
        p.kill()
        raise RuntimeError(first.get("error") or "Whisper did not start")
    _NOW.update(p=p, key=key)
    return p


def _timer():
    if _NOW.get("timer"):
        _NOW["timer"].cancel()
    t = threading.Timer(IDLE, _idle)
    t.daemon = True
    t.start()
    _NOW["timer"] = t


def warm(key) -> None:
    """Load the model in the background; an error is shown when something is checked."""
    def run():
        with _LOCK:
            try:
                _worker(key)
                _timer()
            except (OSError, ValueError, RuntimeError):
                pass
    threading.Thread(target=run, daemon=True).start()


def check(key, pcm: str, media: str, start: float, end: float, digits: bool) -> dict:
    """pcm = base64 of 16 kHz mono 16-bit samples; empty = what Whisper hears in `media` from start to end (s). The language is the one spoken in `media` around `start` (s)."""
    with _LOCK:
        try:
            p = _worker(key)
            p.stdin.write(json.dumps({"pcm": pcm, "media": media, "start": start, "end": end, "digits": digits}) + "\n")
            p.stdin.flush()
            answer = _read(p)
        except OSError as e:
            _stop()
            raise RuntimeError(f"Whisper stopped ({e}).")
        _timer()
    if "text" not in answer:
        raise RuntimeError(answer.get("error") or "Whisper gave no answer")
    return answer
