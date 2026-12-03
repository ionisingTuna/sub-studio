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
    r = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        lines = (r.stderr or "ffmpeg failed").strip().splitlines()
        raise RuntimeError(lines[-1] if lines else "ffmpeg failed")
