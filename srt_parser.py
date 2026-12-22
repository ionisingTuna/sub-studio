"""Reading and parsing subtitle files: SRT, and the simple parts of WebVTT and ASS / SSA."""
from __future__ import annotations

import re
from dataclasses import dataclass

TIME_RE = re.compile(
    r"(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})"
)
ASS_RE = re.compile(r"^Dialogue:[^,]*,\s*(\d+):(\d+):(\d+)[.](\d+)\s*,\s*(\d+):(\d+):(\d+)[.](\d+)\s*,(?:[^,]*,){6}(.*)$", re.M)


@dataclass
class Cue:
    id: int       # position in file (0-based), unique
    index: int    # number written in the SRT file
    start: int    # ms
    end: int      # ms
    text: str

    def to_dict(self):
        return {"id": self.id, "index": self.index, "start": self.start,
                "end": self.end, "text": self.text}


def read_text(path: str) -> str:
    raw = open(path, "rb").read()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16")
    for enc in ("utf-8-sig", "cp1256", "cp1252"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1")


def _ms(h, m, s, f) -> int:
    return ((int(h or 0) * 60 + int(m)) * 60 + int(s)) * 1000 + int(f.ljust(3, "0"))


def parse_srt(text: str) -> list:
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    if "-->" not in text and ASS_RE.search(text):
        return _parse_ass(text)
    vtt = text.lstrip().startswith("WEBVTT")
    lines = text.split("\n")
    times = [(i, m) for i, m in ((i, TIME_RE.search(l)) for i, l in enumerate(lines) if "-->" in l) if m]
    cues = []
    for k, (i, m) in enumerate(times):
        stop = times[k + 1][0] if k + 1 < len(times) else len(lines)
        # The line right above the next time line is that cue's number, not text of this one
        if k + 1 < len(times) and stop - 1 > i and lines[stop - 1].strip().isdigit():
            stop -= 1
        body = lines[i + 1:stop]
        if vtt:                       # a VTT cue ends at the first empty line (NOTE / STYLE / cue names follow)
            end = next((n for n, l in enumerate(body) if not l.strip()), len(body))
            body = body[:end]
        # An empty line inside an SRT cue does not end it: only the next time line does
        above = lines[i - 1].strip() if i > 0 else ""
        idx = int(above) if above.isdigit() else len(cues) + 1
        g = m.groups()
        cues.append(Cue(len(cues), idx, _ms(*g[:4]), _ms(*g[4:]), "\n".join(l.rstrip() for l in body if l.strip()).strip()))
    return cues


def _parse_ass(text: str) -> list:
    rows = []
    for m in ASS_RE.finditer(text):
        g = m.groups()
        body = g[8].replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ").strip()
        if body:
            rows.append((_ms(*g[:4]), _ms(*g[4:8]), body))
    return [Cue(i, i + 1, a, z, t) for i, (a, z, t) in enumerate(sorted(rows, key=lambda r: r[:2]))]


def fmt_ts(ms: int, sep: str = ",") -> str:
    ms = max(0, int(ms))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, f = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{f:03d}"
