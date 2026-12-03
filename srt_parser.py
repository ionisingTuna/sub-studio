"""Reading and parsing SRT files."""
from __future__ import annotations

import re
from dataclasses import dataclass

TIME_RE = re.compile(
    r"(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})"
)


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
    return ((int(h) * 60 + int(m)) * 60 + int(s)) * 1000 + int(f.ljust(3, "0"))


def parse_srt(text: str) -> list:
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    cues = []
    for block in re.split(r"\n\s*\n", text.strip()):
        lines = block.split("\n")
        for i, line in enumerate(lines):
            m = TIME_RE.search(line)
            if not m:
                continue
            g = m.groups()
            idx = int(lines[i - 1].strip()) if i > 0 and lines[i - 1].strip().isdigit() else len(cues) + 1
            body = "\n".join(l.rstrip() for l in lines[i + 1:]).strip()
            cues.append(Cue(len(cues), idx, _ms(*g[:4]), _ms(*g[4:]), body))
            break
    return cues


def fmt_ts(ms: int, sep: str = ",") -> str:
    ms = max(0, int(ms))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, f = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{f:03d}"
