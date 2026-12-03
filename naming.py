"""Output file name templates.

Tokens: {n} {seq} {text} {start} {end} {date} {time} {datetime} {audio} {srt}
"""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

INVALID = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
TAG = re.compile(r"<[^>]+>|\{\\[^}]*\}")
TOKEN = re.compile(r"\{(\w+)\}")
MAX_STEM = 150


def clean(s: str) -> str:
    return re.sub(r"\s+", " ", INVALID.sub("", s)).strip()


def _stamp(ms: int) -> str:
    h, rem = divmod(max(0, ms), 3600000)
    m, rem = divmod(rem, 60000)
    s, f = divmod(rem, 1000)
    return f"{h:02d}-{m:02d}-{s:02d}-{f:03d}"


def render(template: str, cue, seq: int, ctx: dict) -> str:
    now = ctx.get("now") or datetime.now()
    pad = max(1, int(ctx.get("pad", 3)))
    text_len = max(1, int(ctx.get("text_len", 40)))
    text = clean(TAG.sub("", cue.text.replace("\n", " ")))[:text_len].strip(" .")
    values = {
        "n": str(cue.index).zfill(pad),
        "seq": str(seq).zfill(pad),
        "text": text,
        "start": _stamp(cue.start),
        "end": _stamp(cue.end),
        "date": now.strftime("%Y-%m-%d"),
        "time": now.strftime("%H-%M-%S"),
        "datetime": now.strftime("%Y-%m-%d_%H-%M-%S"),
        "audio": ctx.get("audio_stem", ""),
        "srt": ctx.get("srt_stem", ""),
    }
    name = TOKEN.sub(lambda m: values.get(m.group(1), m.group(0)), template or "{n}")
    name = clean(name).rstrip(" ._-").lstrip(" .")[:MAX_STEM].rstrip(" .")
    return name or f"clip_{values['n']}"


def unique_stem(folder: Path, stem: str, exts: list, overwrite: bool) -> str:
    if overwrite or not any((folder / (stem + e)).exists() for e in exts):
        return stem
    i = 2
    while any((folder / f"{stem}_{i}{e}").exists() for e in exts):
        i += 1
    return f"{stem}_{i}"
