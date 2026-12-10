"""Second subtitle (e.g. a translation) aligned to the primary subtitle by time.

The primary subtitle decides the clips. Every cue of the second subtitle is given to exactly one
primary cue: the one it overlaps most in time. A cue that overlaps nothing goes to the nearest
primary cue if the gap is within `tolerance_ms`, otherwise it is left out (counted as unmatched).
`shift_ms` moves the whole second subtitle first (fixes subtitles that are off by a constant).
"""
from __future__ import annotations

import os
import re
from bisect import bisect_left

import srt_parser

RTL_CHARS = re.compile(r"[֐-ࣿיִ-﷿ﹰ-﻿]")
LTR_CHARS = re.compile(r"[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]")
MAX_CUE_MS = 60000


def is_rtl(text: str) -> bool:
    """True when most letters are Persian / Arabic / Hebrew."""
    r = len(RTL_CHARS.findall(text or ""))
    return r > 0 and r >= len(LTR_CHARS.findall(text or ""))


def load(path: str):
    if not path:
        return []
    if not os.path.isfile(path):
        raise ValueError("Second subtitle file not found.")
    return srt_parser.parse_srt(srt_parser.read_text(path))


def align(primary: list, secondary: list, shift_ms: int = 0, tolerance_ms: int = 1000) -> dict:
    """-> {"texts": [text per primary cue], "matched": n, "total": len(secondary)}"""
    order = sorted(range(len(primary)), key=lambda i: primary[i].start)
    starts = [primary[i].start for i in order]
    buckets = [[] for _ in primary]
    matched = 0
    for s in secondary:
        a, b = s.start + shift_ms, s.end + shift_ms
        best, best_score = None, None
        k = bisect_left(starts, b)          # primary cues that start before the second cue ends
        j = k - 1
        while j >= 0 and starts[j] > a - MAX_CUE_MS:
            p = primary[order[j]]
            overlap = min(b, p.end) - max(a, p.start)
            if overlap > 0:
                score = (1, overlap)
            else:
                gap = max(p.start - b, a - p.end)
                score = (0, -gap) if gap <= tolerance_ms else None
            if score and (best_score is None or score > best_score):
                best, best_score = order[j], score
            j -= 1
        if best is None and k < len(starts):           # next cue starts just after this one
            p = primary[order[k]]
            if p.start - b <= tolerance_ms:
                best = order[k]
        if best is not None:
            buckets[best].append((s.start, s.text))
            matched += 1
    texts = ["\n".join(t for _, t in sorted(bk)) for bk in buckets]
    return {"texts": texts, "matched": matched, "total": len(secondary)}


def align_paths(primary_cues: list, path2: str, shift_ms: int = 0) -> dict:
    return align(primary_cues, load(path2), shift_ms) if path2 else {"texts": [""] * len(primary_cues), "matched": 0, "total": 0}
