"""Audio cutting through ffmpeg."""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

CODEC_ARGS = {
    ".mp3": ["-c:a", "libmp3lame", "-q:a", "2"],
    ".m4a": ["-c:a", "aac", "-b:a", "192k"],
    ".wav": ["-c:a", "pcm_s16le"],
    ".flac": ["-c:a", "flac"],
    ".ogg": ["-c:a", "libvorbis", "-q:a", "5"],
}


def find_ffmpeg():
    exe = "ffmpeg.exe" if sys.platform.startswith("win") else "ffmpeg"
    local = Path(__file__).parent / exe
    if local.exists():
        return str(local)
    return shutil.which("ffmpeg")


def out_extension(src: str, fmt: str) -> str:
    return (Path(src).suffix.lower() or ".wav") if fmt in ("", "same") else "." + fmt.lstrip(".")


def cut(src: str, start_ms: int, end_ms: int, dst: Path, ext: str) -> None:
    start_ms = max(0, start_ms)
    duration = max(0.01, (end_ms - start_ms) / 1000)
    _ffmpeg(["-ss", f"{start_ms / 1000:.3f}", "-i", src,
             "-t", f"{duration:.3f}", "-vn", *CODEC_ARGS.get(ext, []), str(dst)])


def to_mp3(src: str, dst: Path) -> None:
    """Extract / convert the whole audio track of any media file to MP3."""
    _ffmpeg(["-i", src, "-vn", *CODEC_ARGS[".mp3"], str(dst)])


def _ffmpeg(args: list) -> None:
    ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("ffmpeg not found. Install it and make sure it is in PATH.")
    cmd = [ff, "-hide_banner", "-loglevel", "error", "-y", *args]
    kw = {"creationflags": 0x08000000} if sys.platform.startswith("win") else {}
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", **kw)
    if r.returncode != 0:
        lines = (r.stderr or "ffmpeg failed").strip().splitlines()
        raise RuntimeError(lines[-1] if lines else "ffmpeg failed")


def peaks(src: str, start_ms: int, end_ms: int, buckets: int = 600) -> list:
    """Waveform peaks (0..1) of a part of a media file, for the subtitle editor."""
    from array import array
    ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("ffmpeg not found.")
    start_ms = max(0, start_ms)
    dur = max(0.05, (end_ms - start_ms) / 1000)
    kw = {"creationflags": 0x08000000} if sys.platform.startswith("win") else {}
    r = subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-ss", f"{start_ms / 1000:.3f}", "-i", src,
                        "-t", f"{dur:.3f}", "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], capture_output=True, **kw)
    if r.returncode != 0:
        raise RuntimeError((r.stderr.decode("utf-8", "replace").strip() or "ffmpeg failed").splitlines()[-1])
    a = array("h")
    a.frombytes(r.stdout[: len(r.stdout) // 2 * 2])
    if sys.byteorder == "big":
        a.byteswap()
    if not len(a):
        return [0.0] * buckets
    n = int(dur * 8000)                  # past the end of the file there are fewer samples: keep the time scale
    if len(a) < n:
        a.extend([0] * (n - len(a)))
    step = n / buckets
    out = []
    for i in range(buckets):
        seg = a[int(i * step): max(int(i * step) + 1, int((i + 1) * step))]
        out.append(round(max(max(seg), -min(seg)) / 32768, 3) if seg else 0.0)
    top = max(out) or 1
    return [round(v / top, 3) for v in out]
