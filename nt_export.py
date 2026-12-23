"""Export for Sentence Lab (the sentence-practice app, repo sentence-lab; until version 2.0 it was called Norsk Trainer).

With audio: one `<name>.lab.zip` = `sentences.csv` (Sentence, Translation, Tags, Level, Audio) + `audio/NNN.mp3`.
Sentence Lab's Import page reads that package and keeps each clip as the sentence's real recording
(used instead of its computer voice). Without audio: just `<name>.lab.csv` with the first four columns.
The second subtitle goes into the Translation column. The languages are not in the file: they belong to the database
it is imported into. Older versions wrote `.norsk.zip` with the columns Norwegian, English; Sentence Lab reads both.
"""
from __future__ import annotations

import csv
import io
import tempfile
import threading
import uuid
import zipfile
from pathlib import Path

import align
import audio_tools
import exporter
import naming
import srt_parser
import storage
import text_tools


def start(params: dict) -> str:
    job_id = uuid.uuid4().hex
    job = {"done": 0, "total": 0, "errors": [], "files": [], "finished": False, "output": "", "count": 0, "audio": 0}
    exporter.JOBS[job_id] = job

    def run():
        try:
            _run(job, params)
        except Exception as e:
            job["errors"].append(str(e))
        finally:
            job["finished"] = True
    threading.Thread(target=run, daemon=True).start()
    return job_id


def _one_line(text: str) -> str:
    return " ".join(text_tools.clean_lines(text or "", {"html": True, "ass": True})).strip()


def _run(job: dict, p: dict) -> None:
    cues = srt_parser.parse_srt(srt_parser.read_text(p["srt_path"]))
    by_id = {c.id: c for c in cues}
    chosen = [by_id[i] for i in sorted(p["ids"]) if i in by_id]
    second = align.align_paths(cues, p.get("srt2_path", ""), p.get("shift2", 0))["texts"]
    out_dir = Path(p["out_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    with_audio = bool(p.get("audio"))
    ext = ".lab.zip" if with_audio else ".lab.csv"
    base = naming.clean(p.get("file_name") or Path(p["audio_path"]).stem)[:80] or "sentences"
    stem = naming.unique_stem(out_dir, base, [ext], False)
    out, part = out_dir / (stem + ext), out_dir / (stem + ext + ".part")
    tags, level = p.get("tags", ""), p.get("level", "")
    job["total"] = len(chosen)

    rows, seen = [], set()
    head = ["Sentence", "Translation", "Tags", "Level"] + (["Audio"] if with_audio else [])
    with tempfile.TemporaryDirectory() as tmp:
        clips = []
        for n, c in enumerate(chosen, 1):
            job["done"] = n
            text = _one_line(c.text)
            if not text or text in seen:            # Sentence Lab keys sentences by their text
                continue
            seen.add(text)
            tr = _one_line(second[c.id]) if c.id < len(second) else ""
            row = [text, tr, tags, level]
            if with_audio:
                name = "audio/%03d.mp3" % (len(clips) + 1)
                dst = Path(tmp) / ("%03d.mp3" % (len(clips) + 1))
                try:
                    audio_tools.cut(p["audio_path"], c.start - p["pre_ms"], c.end + p["post_ms"], dst, ".mp3")
                    clips.append((name, dst))
                    row.append(name)
                except Exception as e:
                    job["errors"].append(f"#{c.index}: {e}")
                    row.append("")
            rows.append(row)
        buf = io.StringIO()
        csv.writer(buf, lineterminator="\n").writerows([head] + rows)
        data = buf.getvalue().encode("utf-8-sig")
        if with_audio:
            with zipfile.ZipFile(part, "w") as z:
                z.writestr("sentences.csv", data, compress_type=zipfile.ZIP_DEFLATED)
                for name, f in clips:
                    z.write(f, name, compress_type=zipfile.ZIP_STORED)    # MP3 does not compress
            job["audio"] = len(clips)
        else:
            part.write_bytes(data)
    storage.replace(part, out)
    job["output"], job["files"], job["count"] = str(out), [out.name], len(rows)
    job["done"] = job["total"]
