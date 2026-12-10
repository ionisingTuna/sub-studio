"""Word timings for karaoke highlighting.

Whisper writes `<subtitle stem>.words.json` next to the SRT: [[start_s, end_s, "word"], ...].
`timed_tokens()` maps them onto the (possibly edited) subtitle text with difflib; tokens without a
match are interpolated, and without any timings the clip is split by token length (an estimate).
"""
from __future__ import annotations

import difflib
import json
import re
from pathlib import Path

_NORM = re.compile(r"[\W_]+", re.UNICODE)


def sidecar(srt_path: str) -> Path:
    return Path(srt_path).with_suffix(".words.json")


def load(srt_path: str) -> list:
    """Absolute word timings in ms [(start, end, word)], or [] when there is no sidecar file."""
    if not srt_path:
        return []
    p = sidecar(srt_path)
    if not p.is_file() and Path(srt_path).stem.endswith(".edited"):        # edited copy of a Whisper SRT
        p = Path(srt_path).with_name(Path(srt_path).stem[:-7] + ".words.json")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return [(int(float(a) * 1000), int(float(b) * 1000), str(w)) for a, b, w in data]
    except (OSError, ValueError, TypeError):
        return []


def in_range(words: list, start: int, end: int) -> list:
    return [w for w in words if start <= (w[0] + w[1]) // 2 <= end]


def save_relative(words: list, offset: int, path: Path) -> None:
    path.write_text(json.dumps([[round((a - offset) / 1000, 3), round((b - offset) / 1000, 3), w] for a, b, w in words],
                               ensure_ascii=False), encoding="utf-8")


def load_relative(path: Path) -> list:
    try:
        return [(int(float(a) * 1000), int(float(b) * 1000), str(w)) for a, b, w in json.loads(path.read_text(encoding="utf-8"))]
    except (OSError, ValueError, TypeError):
        return []


def _norm(t: str) -> str:
    return _NORM.sub("", t).lower()


def timed_tokens(lines: list, words: list, span: tuple) -> list:
    """lines: display lines of one card. words: [(start, end, word)] relative to the clip (ms).
    span: (start, end) of the speech in the clip, used when estimating.
    -> [[line tokens as (token, start, end)], ...]"""
    tokens = [t for l in lines for t in l.split()]
    if not tokens:
        return [[] for _ in lines]
    times = [None] * len(tokens)
    if words:
        sm = difflib.SequenceMatcher(None, [_norm(t) for t in tokens], [_norm(w[2]) for w in words], autojunk=False)
        for a, b, size in sm.get_matching_blocks():
            for k in range(size):
                times[a + k] = (words[b + k][0], words[b + k][1])
    if not any(times) and span is None:                  # no timings: the HTML page estimates from the audio length
        return [[(t, None, None) for t in l.split()] for l in lines]
    if not any(times):                                   # estimate: spread by length
        s, e = span
        total = sum(len(t) + 1 for t in tokens)
        pos = s
        for i, t in enumerate(tokens):
            d = (e - s) * (len(t) + 1) / total
            times[i] = (int(pos), int(pos + d))
            pos += d
    else:                                                # fill gaps between matched words
        i = 0
        while i < len(times):
            if times[i] is None:
                j = i
                while j < len(times) and times[j] is None:
                    j += 1
                a = times[i - 1][1] if i > 0 else (times[j][0] if j < len(times) else span[0])
                b = times[j][0] if j < len(times) else max(a, times[i - 1][1] if i > 0 else span[1])
                step = max(0, b - a) / (j - i)
                for k in range(i, j):
                    times[k] = (int(a + step * (k - i)), int(a + step * (k - i + 1)))
                i = j
            i += 1
    out, k = [], 0
    for l in lines:
        row = []
        for t in l.split():
            row.append((t, times[k][0], times[k][1]))
            k += 1
        out.append(row)
    return out
