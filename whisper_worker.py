"""faster-whisper worker - runs in its own Python process (the one that has faster-whisper).

    python whisper_worker.py '<json args>'

Prints progress as lines starting with '@@' followed by JSON. Everything else on stdout/stderr
is free-form log. Must stay compatible with Python 3.8+ and import nothing from this repo,
because it may run under a different interpreter than the app.
"""
import glob
import json
import os
import re
import sys
import time

TERMINAL = re.compile(r"[.!?…؟。！？][\"'”’)\]»]*$")
SOFT = re.compile(r"[,;:،؛][\"'”’)\]]*$")


def emit(**kw):
    print("@@" + json.dumps(kw, ensure_ascii=False), flush=True)


def fmt_ts(sec):
    ms = max(0, int(round(sec * 1000)))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)


def to_srt(cues):
    out = []
    for i, (start, end, text) in enumerate(cues, 1):
        out.append("%d\n%s --> %s\n%s\n" % (i, fmt_ts(start), fmt_ts(end), text))
    return "\n".join(out)


def sentences_from_words(words, max_dur=12.0, max_gap=1.2):
    """words: [(start, end, text)] -> [(start, end, sentence)].

    Break after sentence punctuation, on long pauses, and keep cues short enough for flash cards
    (prefer breaking at a comma once a cue gets long, hard break when it gets far too long)."""
    cues, cur = [], []

    def flush():
        if cur:
            text = "".join(w[2] for w in cur).strip()
            text = re.sub(r"\s+", " ", text)
            if text:
                cues.append((cur[0][0], cur[-1][1], text))
        del cur[:]

    for i, w in enumerate(words):
        if cur and w[0] - cur[-1][1] > max_gap:
            flush()
        cur.append(w)
        token = w[2].strip()
        dur = cur[-1][1] - cur[0][0]
        if TERMINAL.search(token) and len(cur) >= 2:
            flush()
        elif dur >= max_dur and SOFT.search(token):
            flush()
        elif dur >= max_dur * 1.6:
            flush()
    flush()
    return cues


_TS = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})")


def _sec(h, m, s, ms):
    return int(h or 0) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000.0


def read_reference(path):
    """Time ranges [(start, end)] (seconds) of an SRT / VTT file; the text is ignored."""
    raw = open(path, "rb").read()
    text = ""
    for enc in ("utf-8-sig", "utf-16", "cp1256", "latin-1"):
        try:
            text = raw.decode(enc)
        except UnicodeError:
            continue
        if "-->" in text:
            break
    out = []
    for m in _TS.finditer(text):
        g = m.groups()
        a, b = _sec(*g[:4]), _sec(*g[4:])
        if b > a:
            out.append((a, b))
    return sorted(out)


def words_into_ranges(words, ranges, tolerance=1.0):
    """Put each word in the reference range that holds its middle (or the nearest one within
    `tolerance` seconds). Returns [(start, end, text)] with the reference timings; empty ranges are dropped."""
    import bisect
    starts = [r[0] for r in ranges]
    buckets = [[] for _ in ranges]
    for w in words:
        mid = (w[0] + w[1]) / 2.0
        k = bisect.bisect_right(starts, mid) - 1
        best, gap = None, None
        for j in (k - 1, k, k + 1):
            if 0 <= j < len(ranges):
                a, b = ranges[j]
                g = 0.0 if a <= mid <= b else min(abs(mid - a), abs(mid - b))
                if gap is None or g < gap:
                    best, gap = j, g
        if best is not None and gap <= tolerance:
            buckets[best].append(w[2])
    cues = []
    for (a, b), ws in zip(ranges, buckets):
        text = re.sub(r"\s+", " ", "".join(ws)).strip()
        if text:
            cues.append((a, b, text))
    return cues


def load_audio(path, ffmpeg):
    """16 kHz mono float32 samples, decoded by ffmpeg (avoids PyAV version clashes).
    Returns None when ffmpeg is not available - faster-whisper then decodes with PyAV."""
    if not ffmpeg:
        return None
    import subprocess
    import numpy as np
    kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
    r = subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-i", path,
                        "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], capture_output=True, **kw)
    if r.returncode != 0 or not r.stdout:
        msg = (r.stderr or b"").decode("utf-8", "replace").strip().splitlines()
        raise RuntimeError("ffmpeg could not read the file: " + (msg[-1] if msg else "no audio"))
    return np.frombuffer(r.stdout, np.int16).astype(np.float32) / 32768.0


def patch_pyav():
    """faster-whisper <= 1.2.1 passes metadata_errors= to av.open(), which PyAV >= 15 removed."""
    try:
        import av
    except ImportError:
        return
    original = av.open

    def open_compat(*args, **kwargs):
        try:
            return original(*args, **kwargs)
        except TypeError as e:
            if "metadata_errors" not in str(e):
                raise
            kwargs.pop("metadata_errors", None)
            return original(*args, **kwargs)

    av.open = open_compat


def add_cuda_dll_dirs():
    """pip-installed NVIDIA libraries (nvidia-cublas-cu12, nvidia-cudnn-cu12) on Windows."""
    if os.name != "nt" or not hasattr(os, "add_dll_directory"):
        return
    for sp in sys.path:
        for d in glob.glob(os.path.join(sp, "nvidia", "*", "bin")):
            try:
                os.add_dll_directory(d)
                os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
            except OSError:
                pass


def main():
    a = json.loads(sys.argv[1])
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        emit(error="faster-whisper is not installed for this Python (%s)." % sys.executable)
        return 2

    device = a.get("device") or "cpu"
    if device in ("cuda", "auto"):
        add_cuda_dll_dirs()
    compute = "int8" if device == "cpu" else "auto"
    emit(stage="model", msg="Loading model '%s' on %s (first use downloads it)..." % (a["model"], device))
    t0 = time.time()
    model = WhisperModel(a["model"], device=device, compute_type=compute,
                         cpu_threads=max(1, (os.cpu_count() or 2) - 1))
    emit(stage="model_ready", seconds=round(time.time() - t0, 1))

    mode = a.get("mode", "sentences")
    ranges = read_reference(a["reference"]) if mode == "reference" else None
    if mode == "reference" and not ranges:
        emit(error="The reference subtitle has no time ranges.")
        return 2
    sentences = mode in ("sentences", "reference")      # regroup words into new cues
    patch_pyav()
    emit(stage="decode", msg="Reading audio...")
    audio = load_audio(a["media"], a.get("ffmpeg"))
    segments, info = model.transcribe(
        a["media"] if audio is None else audio, language=a.get("language") or None, vad_filter=bool(a.get("vad", True)),
        beam_size=5, word_timestamps=True, condition_on_previous_text=False,
        initial_prompt=a.get("prompt") or None)
    emit(stage="transcribe", language=info.language, probability=round(info.language_probability, 3),
         duration=round(info.duration, 2))

    seg_cues, words = [], []
    t0 = time.time()
    for seg in segments:
        text = seg.text.strip()
        if text:
            seg_cues.append((seg.start, seg.end, text))
        if seg.words:
            words.extend((w.start, w.end, w.word) for w in seg.words)
        emit(pos=round(seg.end, 2), s=round(seg.start, 2), e=round(seg.end, 2), t=text,
             elapsed=round(time.time() - t0, 1))

    if mode == "reference":
        cues = words_into_ranges(words, ranges)
    else:
        cues = sentences_from_words(words, float(a.get("max_dur", 12))) if sentences and words else seg_cues
    out = a["out"]
    tmp = out + ".part"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(to_srt(cues))
    os.replace(tmp, out)
    if words:                                            # word timings for karaoke (<stem>.words.json)
        wpath = os.path.splitext(out)[0] + ".words.json"
        with open(wpath + ".part", "w", encoding="utf-8") as f:
            json.dump([[round(w[0], 3), round(w[1], 3), w[2].strip()] for w in words if w[2].strip()], f, ensure_ascii=False)
        os.replace(wpath + ".part", wpath)
    emit(done=out, count=len(cues), language=info.language)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as e:  # report, the parent shows it
        emit(error="%s: %s" % (type(e).__name__, e))
        sys.exit(1)
