"""Offline subtitle translation with NLLB-200 (Meta, distilled 600M, CTranslate2 int8).

Standalone like whisper_worker.py: no repo imports, Python 3.8+. Needs ctranslate2, tokenizers and
huggingface_hub - all three are installed together with faster-whisper. The model (~620 MB) is
downloaded once into the Hugging Face cache. Prints "@@{json}" progress lines.

argv[1] = JSON {"srt", "out", "src", "tgt", "device", "repo"}
"""
import json
import os
import re
import sys
import time

REPO = "JustFrederik/nllb-200-distilled-600M-ct2-int8"
TS = re.compile(r"^\s*\d+:\d{1,2}:\d{1,2}[,.]\d{1,3}\s*-->")


def emit(**kw):
    print("@@" + json.dumps(kw, ensure_ascii=False), flush=True)


def read_srt(path):
    raw = open(path, "rb").read()
    text = ""
    for enc in ("utf-8-sig", "utf-16", "cp1256", "latin-1"):
        try:
            text = raw.decode(enc)
        except UnicodeError:
            continue
        if "-->" in text:
            break
    cues = []
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    at = [i for i, l in enumerate(lines) if TS.match(l)]
    for k, i in enumerate(at):                 # like srt_parser: a cue ends at the next time line, not at an empty line
        stop = at[k + 1] if k + 1 < len(at) else len(lines)
        if k + 1 < len(at) and stop - 1 > i and lines[stop - 1].strip().isdigit():
            stop -= 1
        body = [re.sub(r"<[^>]+>|\{\\[^}]*\}", "", x).strip() for x in lines[i + 1:stop]]
        cues.append((lines[i].strip(), [x for x in body if x]))
    return cues


def main():
    a = json.loads(sys.argv[1])
    try:
        import ctranslate2
        import tokenizers
        from huggingface_hub import snapshot_download
    except ImportError as e:
        emit(error="Missing package (%s). Install faster-whisper for this Python first." % e)
        return 2
    cues = read_srt(a["srt"])
    if not cues:
        emit(error="No subtitles found in the file.")
        return 2
    emit(stage="model", msg="Loading the translation model (first use downloads ~620 MB)...")
    path = snapshot_download(a.get("repo") or REPO)
    tok = tokenizers.Tokenizer.from_file(os.path.join(path, "tokenizer.json"))
    device = a.get("device") or "cpu"
    try:
        tr = ctranslate2.Translator(path, device="cuda" if device == "cuda" else "cpu", compute_type="int8" if device != "cuda" else "auto",
                                    inter_threads=1, intra_threads=max(1, (os.cpu_count() or 2) - 1))
    except Exception:
        tr = ctranslate2.Translator(path, device="cpu", compute_type="int8")
    emit(stage="translate", total=len(cues))
    src, tgt = a["src"], a["tgt"]
    out_text, t0 = [], time.time()
    batch = 12
    for i in range(0, len(cues), batch):
        part = cues[i:i + batch]
        texts = [" ".join(body) for _, body in part]
        sources = [[src] + tok.encode(t, add_special_tokens=False).tokens + ["</s>"] if t else [src, "</s>"] for t in texts]
        res = tr.translate_batch(sources, target_prefix=[[tgt]] * len(sources), beam_size=4, max_decoding_length=200,
                                 repetition_penalty=1.1)
        for t, r in zip(texts, res):
            toks = [x for x in r.hypotheses[0] if x != tgt]
            ids = [tok.token_to_id(x) for x in toks]
            out = tok.decode([x for x in ids if x is not None], skip_special_tokens=True).strip() if t else ""
            out_text.append(out)
            emit(pos=len(out_text), t=out, s=t, elapsed=round(time.time() - t0, 1))
    blocks = []
    for (ts, _), txt in zip(cues, out_text):
        if txt:
            blocks.append("%d\n%s\n%s\n" % (len(blocks) + 1, ts, txt))
    tmp = a["out"] + ".part"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("\n".join(blocks))
    os.replace(tmp, a["out"])
    emit(done=a["out"], count=len(blocks))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as e:
        emit(error="%s: %s" % (type(e).__name__, e))
        sys.exit(1)
