"""Turning subtitle cues into plain text."""
from __future__ import annotations

import re

HTML = re.compile(r"<[^>]+>")
ASS = re.compile(r"\{\\[^}]*\}")
BRACKETS = re.compile(r"\[[^\]]*\]|\([^)]*\)|（[^）]*）")
MUSIC = re.compile(r"[♪♫♬]+")
DASH = re.compile(r"^\s*[-–—]+\s*")
SENTENCE_END = re.compile(r"(?<=[.!?؟…])\s+")


def clean_lines(text: str, o: dict) -> list:
    if o.get("html"):
        text = HTML.sub("", text)
    if o.get("ass"):
        text = ASS.sub("", text)
    if o.get("brackets"):
        text = BRACKETS.sub("", text)
    if o.get("music"):
        text = MUSIC.sub("", text)
    lines = []
    for line in text.split("\n"):
        if o.get("dash"):
            line = DASH.sub("", line)
        line = re.sub(r"[ \t]+", " ", line).strip()
        if line:
            lines.append(line)
    return lines


def _hms(ms: int) -> str:
    s = max(0, int(ms)) // 1000
    return "%02d:%02d:%02d" % (s // 3600, s // 60 % 60, s % 60)


def srt_to_text(cues: list, o: dict) -> str:
    items = []
    glue = " " if o.get("join", "space") == "space" else "\n"
    for c in cues:
        lines = clean_lines(c.text, o)
        if not lines:
            continue
        item = glue.join(lines)
        if o.get("dedupe") and items and items[-1][1] == item:
            continue
        items.append((c.start, item))

    layout = o.get("layout", "lines")
    if o.get("times") and layout in ("lines", "blank", "custom"):
        items = [f"[{_hms(s)}] {t}" for s, t in items]
    else:
        items = [t for _, t in items]
    if layout == "blank":
        out = "\n\n".join(items)
    elif layout == "paragraph":
        out = " ".join(i.replace("\n", " ") for i in items)
    elif layout == "sentences":
        out = "\n".join(SENTENCE_END.split(" ".join(i.replace("\n", " ") for i in items)))
    elif layout == "custom":
        sep = str(o.get("sep", "")).replace("\\n", "\n").replace("\\t", "\t")
        out = sep.join(items)
    else:
        out = "\n".join(items)
    return out.strip()
