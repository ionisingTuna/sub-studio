"""Second subtitle (e.g. a translation) aligned to the primary subtitle by time.

The primary subtitle decides the clips. Every cue of the second subtitle is given to exactly one
primary cue: the one it overlaps most in time. A cue that overlaps nothing goes to the nearest
primary cue if the gap is within `tolerance_ms`, otherwise it is left out (counted as unmatched).
`shift_ms` moves the whole second subtitle first (fixes subtitles that are off by a constant).
With `fill`, a primary cue that got nothing borrows the text of the second cue that covers most of it
(at least half of its time) - one long translated line often spans two short primary cues.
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


def align(primary: list, secondary: list, shift_ms: int = 0, tolerance_ms: int = 1000, fill: bool = True) -> dict:
    """-> {"texts": [text per primary cue], "matched": n, "total": len(secondary), "shared": n filled}"""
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
    shared = 0
    if fill and secondary:
        sec = sorted(secondary, key=lambda c: c.start)
        sstarts = [c.start + shift_ms for c in sec]
        for i, p in enumerate(primary):
            if texts[i] or p.end <= p.start:
                continue
            best, best_ov = None, 0
            j = bisect_left(sstarts, p.end) - 1
            while j >= 0 and sstarts[j] > p.start - MAX_CUE_MS:
                c = sec[j]
                ov = min(p.end, c.end + shift_ms) - max(p.start, c.start + shift_ms)
                if ov > best_ov:
                    best, best_ov = c, ov
                j -= 1
            if best is not None and best_ov * 2 >= p.end - p.start:
                texts[i] = best.text
                shared += 1
    return {"texts": texts, "matched": matched, "total": len(secondary), "shared": shared}


def align_paths(primary_cues: list, path2: str, shift_ms: int = 0) -> dict:
    return align(primary_cues, load(path2), shift_ms) if path2 else {"texts": [""] * len(primary_cues), "matched": 0, "total": 0, "shared": 0}


def retime(reference: list, cues: list, word_times: list = None, tolerance_ms: int = 1000) -> list:
    """Clips with the time ranges of `reference` and the text of `cues`.

    With word timings (Whisper's .words.json, [(start, end, word)] in ms) each word goes into the
    reference range that holds its middle (or the nearest one within `tolerance_ms`), so text is split
    exactly where the reference splits it. Without them each cue goes whole to the reference range it
    overlaps most. -> [(start, end, text)] for the ranges that got text."""
    ref = sorted(reference, key=lambda c: c.start)
    if word_times:
        buckets = [[] for _ in ref]
        starts = [r.start for r in ref]
        for a, b, w in word_times:
            mid = (a + b) // 2
            k = bisect_left(starts, mid + 1) - 1          # last range starting at or before the middle
            best, gap = None, None
            for j in (k, k + 1):
                if 0 <= j < len(ref):
                    r = ref[j]
                    g = 0 if r.start <= mid <= r.end else min(abs(mid - r.start), abs(mid - r.end))
                    if g <= tolerance_ms and (gap is None or g < gap):
                        best, gap = j, g
            if best is not None:
                buckets[best].append(w.strip())
        texts = [" ".join(t for t in bk if t) for bk in buckets]
    else:
        texts = align(ref, cues, 0, tolerance_ms, fill=False)["texts"]
    return [(r.start, r.end, t.strip()) for r, t in zip(ref, texts) if t.strip()]
