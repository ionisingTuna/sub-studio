"""Background export job: cuts audio clips and writes text files."""
from __future__ import annotations

import threading
import uuid
from datetime import datetime
from pathlib import Path

import align
import words as wordtimes
import audio_tools
import naming
import srt_parser
import text_tools

JOBS = {}


def start(params: dict) -> str:
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"done": 0, "total": 0, "errors": [], "files": [], "finished": False}
    threading.Thread(target=_run, args=(JOBS[job_id], params), daemon=True).start()
    return job_id


def _text_content(cue, fmt: str, clip_start: int) -> str:
    body = "\n".join(text_tools.clean_lines(cue.text, {"html": True, "ass": True}))
    if fmt == "srt":
        a = srt_parser.fmt_ts(cue.start - clip_start)
        b = srt_parser.fmt_ts(cue.end - clip_start)
        return f"1\n{a} --> {b}\n{body}\n"
    return body + "\n"


def _run(job: dict, p: dict) -> None:
    try:
        cues = srt_parser.parse_srt(srt_parser.read_text(p["srt_path"]))
        by_id = {c.id: c for c in cues}
        chosen = [by_id[i] for i in sorted(p["ids"]) if i in by_id]
        second = align.align_paths(cues, p.get("srt2_path", ""), p.get("shift2", 0))["texts"]
        all_words = wordtimes.load(p["srt_path"])
        out = Path(p["out_dir"])
        out.mkdir(parents=True, exist_ok=True)

        audio_ext = audio_tools.out_extension(p["audio_path"], p["audio_format"]) if p["save_audio"] else None
        text_ext = ".srt" if p["text_format"] == "srt" else ".txt"
        exts = ([audio_ext, ".words.json"] if p["save_audio"] else []) + ([text_ext] if p["save_text"] else [])
        if p["save_text"] and p.get("srt2_path"):
            exts.append(".trans" + text_ext)
        ctx = {
            "pad": p["pad"], "text_len": p["text_len"], "now": datetime.now(),
            "audio_stem": Path(p["audio_path"]).stem if p.get("audio_path") else "",
            "srt_stem": Path(p["srt_path"]).stem,
        }
        job["total"] = len(chosen)

        for seq, c in enumerate(chosen, 1):
            try:
                stem = naming.render(p["template"], c, seq, ctx)
                stem = naming.unique_stem(out, stem, exts, p["overwrite"])
                clip_start = max(0, c.start - p["pre_ms"])
                clip_end = c.end + p["post_ms"]
                if p["save_audio"]:
                    audio_tools.cut(p["audio_path"], clip_start, clip_end, out / (stem + audio_ext), audio_ext)
                    ws = wordtimes.in_range(all_words, c.start, c.end)
                    if ws:                       # word timings for the karaoke view of the HTML deck
                        wordtimes.save_relative(ws, clip_start, out / (stem + ".words.json"))
                if p["save_text"]:
                    (out / (stem + text_ext)).write_text(
                        _text_content(c, p["text_format"], clip_start), encoding="utf-8")
                    t2 = second[c.id] if c.id < len(second) else ""
                    if p.get("srt2_path") and t2.strip():
                        c2 = srt_parser.Cue(c.id, c.index, c.start, c.end, t2)
                        (out / (stem + ".trans" + text_ext)).write_text(
                            _text_content(c2, p["text_format"], clip_start), encoding="utf-8")
                job["files"].append(stem)
            except Exception as e:  # keep going, report at the end
                job["errors"].append(f"#{c.index}: {e}")
            job["done"] = seq
    except Exception as e:
        job["errors"].append(str(e))
    finally:
        job["finished"] = True
