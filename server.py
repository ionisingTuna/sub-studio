"""Tiny local web server: serves the UI and a JSON API (standard library only)."""
from __future__ import annotations

import json
import mimetypes
import os
import secrets
import socket
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import anki
import audio_tools
import dialogs
import exporter
import naming
import srt_parser
import text_tools

_HERE = Path(__file__).resolve().parent
# Works with the "static/" sub-folder or with all files placed next to server.py
STATIC = _HERE / "static" if (_HERE / "static" / "index.html").is_file() else _HERE
TOKEN = secrets.token_urlsafe(16)
STATE = {"audio": None, "clips": None}

AUDIO_MIME = {".m4a": "audio/mp4", ".mp4": "audio/mp4", ".m4v": "audio/mp4", ".webm": "audio/webm", ".mka": "audio/x-matroska", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac",
              ".ogg": "audio/ogg", ".opus": "audio/ogg", ".aac": "audio/aac"}


class ApiError(Exception):
    pass


def _int(v, default=0, lo=0):
    try:
        return max(lo, int(v))
    except (TypeError, ValueError):
        return default


def _load_cues(path: str):
    if not path or not os.path.isfile(path):
        raise ApiError("Subtitle file not found.")
    cues = srt_parser.parse_srt(srt_parser.read_text(path))
    if not cues:
        raise ApiError("No subtitles found in this file.")
    return cues


# ---------------------------------------------------------------- API handlers
def api_browse(b):
    try:
        return {"path": dialogs.pick(b.get("kind", "audio"), b.get("initial", ""))}
    except RuntimeError as e:
        raise ApiError(str(e))


def api_load(b):
    cues = _load_cues(b.get("srt_path", "").strip())
    audio = b.get("audio_path", "").strip()
    ok = bool(audio) and os.path.isfile(audio)
    STATE["audio"] = audio if ok else None
    return {"cues": [c.to_dict() for c in cues], "audio_ok": ok,
            "ffmpeg": audio_tools.find_ffmpeg() is not None}


def api_preview_name(b):
    c = b.get("cue") or {"index": 1, "start": 1000, "end": 3500, "text": "Hello world, this is a sample"}
    cue = srt_parser.Cue(0, c["index"], c["start"], c["end"], c["text"])
    ctx = {"pad": _int(b.get("pad"), 3, 1), "text_len": _int(b.get("text_len"), 40, 1),
           "audio_stem": Path(b.get("audio_path") or "audio").stem or "audio",
           "srt_stem": Path(b.get("srt_path") or "subtitles").stem or "subtitles"}
    stem = naming.render(b.get("template", ""), cue, _int(b.get("seq"), 1, 1), ctx)
    exts = []
    if b.get("save_audio"):
        exts.append(audio_tools.out_extension(b.get("audio_path") or "x.mp3", b.get("audio_format", "same")))
    if b.get("save_text"):
        exts.append(".srt" if b.get("text_format") == "srt" else ".txt")
    return {"files": [stem + e for e in exts] or [stem]}


def api_export(b):
    ids = [int(i) for i in b.get("ids", [])]
    if not ids:
        raise ApiError("Select at least one subtitle.")
    if not (b.get("save_audio") or b.get("save_text")):
        raise ApiError("Enable audio clips and/or text files.")
    if not b.get("out_dir", "").strip():
        raise ApiError("Choose an output folder.")
    _load_cues(b.get("srt_path", ""))
    if b.get("save_audio"):
        if not os.path.isfile(b.get("audio_path", "")):
            raise ApiError("Audio file not found.")
        if not audio_tools.find_ffmpeg():
            raise ApiError("ffmpeg not found. Install it and make sure it is in PATH.")
    params = {
        "srt_path": b["srt_path"], "audio_path": b.get("audio_path", ""), "out_dir": b["out_dir"].strip(),
        "ids": ids, "pre_ms": _int(b.get("pre_ms")), "post_ms": _int(b.get("post_ms")),
        "save_audio": bool(b.get("save_audio")), "save_text": bool(b.get("save_text")),
        "audio_format": b.get("audio_format", "same"), "text_format": b.get("text_format", "txt"),
        "template": b.get("template", "{n}"), "pad": _int(b.get("pad"), 3, 1),
        "text_len": _int(b.get("text_len"), 40, 1), "overwrite": b.get("overwrite") == "overwrite",
    }
    return {"job": exporter.start(params)}


def api_text(b):
    cues = _load_cues(b.get("srt_path", "").strip())
    text = text_tools.srt_to_text(cues, b.get("options", {}))
    return {"text": text, "count": len(cues)}


def api_open_folder(b):
    p = b.get("path", "")
    if not (os.path.isdir(p) or os.path.isfile(p)):
        raise ApiError("Path does not exist.")
    if sys.platform.startswith("win"):
        os.startfile(p)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", p])
    else:
        subprocess.Popen(["xdg-open", p])
    return {}


def api_anki_template(b):
    return anki.template_info()


def api_anki_decks(b):
    if b.get("forget"):
        anki.forget_deck(int(b["forget"]))
    return {"decks": anki.load_decks()}


def api_anki_scan(b):
    try:
        items = anki.scan_folder(b.get("folder", "").strip())
    except ValueError as e:
        raise ApiError(str(e))
    STATE["clips"] = b.get("folder", "").strip()
    return {"items": [{k: v for k, v in it.items() if k != "audio"} for it in items]}


def api_anki_export(b):
    name = (b.get("deck_name") or "").strip()
    if not name:
        raise ApiError("Enter a deck name.")
    try:
        deck_id = int(str(b.get("deck_id", "")).strip())
    except ValueError:
        raise ApiError("Deck ID must be a whole number.")
    if not (1 < deck_id < 2 ** 53):
        raise ApiError("Deck ID must be a positive number (e.g. 1733200000000).")
    out_dir = (b.get("out_dir") or "").strip()
    if not out_dir:
        raise ApiError("Choose an output folder for the .apkg file.")
    file_stem = naming.clean(b.get("file_name") or name.replace("::", " - ")) or "deck"
    params = {
        "source": b.get("source", "app"), "deck_name": name, "deck_id": deck_id,
        "out_path": str(Path(out_dir) / (file_stem + ".apkg")),
        "order": "random" if b.get("order") == "random" else "order",
        "text_on_front": bool(b.get("text_on_front")), "tags": b.get("tags", ""),
        "skip_no_text": b.get("skip_no_text", True),
        "footer": str(b.get("footer") or "")[:5000], "footer_on_front": bool(b.get("footer_on_front")),
        "make_apkg": b.get("make_apkg", True) is not False, "make_html": bool(b.get("make_html")),
    }
    if not (params["make_apkg"] or params["make_html"]):
        raise ApiError("Choose at least one output: Anki package and/or HTML.")
    if params["source"] == "app":
        ids = [int(i) for i in b.get("ids", [])]
        if not ids:
            raise ApiError("Select at least one subtitle in the Cut Audio tab.")
        _load_cues(b.get("srt_path", ""))
        if not os.path.isfile(b.get("audio_path", "")):
            raise ApiError("Audio file not found (set it in the Cut Audio tab).")
        if not audio_tools.find_ffmpeg():
            raise ApiError("ffmpeg not found. Install it and make sure it is in PATH.")
        params.update(srt_path=b["srt_path"], audio_path=b["audio_path"], ids=ids,
                      pre_ms=_int(b.get("pre_ms")), post_ms=_int(b.get("post_ms")))
    else:
        folder = (b.get("folder") or "").strip()
        if not os.path.isdir(folder):
            raise ApiError("Clips folder not found.")
        params["folder"] = folder
        if isinstance(b.get("files"), list):
            params["files"] = [str(f) for f in b["files"]]
            if not params["files"]:
                raise ApiError("Select at least one clip.")
    return {"job": anki.start(params)}


ROUTES = {"/api/browse": api_browse, "/api/load": api_load, "/api/preview_name": api_preview_name,
          "/api/export": api_export, "/api/text": api_text, "/api/open_folder": api_open_folder,
          "/api/anki/template": api_anki_template, "/api/anki/scan": api_anki_scan,
          "/api/anki/export": api_anki_export, "/api/anki/decks": api_anki_decks}


# ---------------------------------------------------------------- HTTP handler
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _send(self, code, body, ctype="application/json", headers=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        return self.headers.get("X-Token") == TOKEN

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/":
            page = STATIC / "index.html"
            if not page.is_file():
                msg = ("<h2>index.html not found</h2><p>Expected at: <code>%s</code></p>"
                       "<p>Put <b>index.html, style.css, app.js</b> in a folder named <b>static</b> "
                       "next to main.py (or directly next to main.py).</p>" % page)
                return self._send(500, msg, "text/html; charset=utf-8")
            html = page.read_text(encoding="utf-8").replace("__TOKEN__", TOKEN)
            return self._send(200, html, "text/html; charset=utf-8")
        if u.path.startswith("/static/"):
            f = STATIC / Path(u.path).name
            if f.suffix in (".css", ".js", ".svg") and f.is_file():
                ctype = mimetypes.guess_type(f.name)[0] or "text/plain"
                return self._send(200, f.read_bytes(), ctype + "; charset=utf-8")
            return self._send(404, {"error": "not found"})
        if u.path == "/audio":
            return self._serve_audio(q, STATE["audio"])
        if u.path == "/clip":
            folder, name = STATE["clips"], q.get("f", [""])[0]
            ok = folder and name and Path(name).name == name and Path(name).suffix.lower() in anki.MEDIA_EXTS
            return self._serve_audio(q, os.path.join(folder, name) if ok else None)
        if u.path == "/api/job":
            if not self._authorized():
                return self._send(403, {"error": "forbidden"})
            job = exporter.JOBS.get(q.get("id", [""])[0])
            return self._send(200, job) if job else self._send(404, {"error": "unknown job"})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        if not self._authorized():
            return self._send(403, {"error": "forbidden"})
        fn = ROUTES.get(urlparse(self.path).path)
        if not fn:
            return self._send(404, {"error": "not found"})
        try:
            self._send(200, fn(json.loads(raw or b"{}")))
        except ApiError as e:
            self._send(400, {"error": str(e)})
        except Exception as e:
            self._send(500, {"error": f"{type(e).__name__}: {e}"})

    def _serve_audio(self, q, p):
        if q.get("t", [""])[0] != TOKEN:
            return self._send(403, {"error": "forbidden"})
        if not p or not os.path.isfile(p):
            return self._send(404, {"error": "no audio loaded"})
        size = os.path.getsize(p)
        ext = Path(p).suffix.lower()
        ctype = AUDIO_MIME.get(ext) or mimetypes.guess_type(p)[0] or "application/octet-stream"
        start, end, code = 0, size - 1, 200
        rng = self.headers.get("Range", "")
        if rng.startswith("bytes="):
            s, _, e = rng[6:].partition("-")
            try:
                if s == "":
                    start = max(0, size - int(e))
                else:
                    start = int(s)
                    if e:
                        end = min(int(e), size - 1)
                code = 206
            except ValueError:
                start, end, code = 0, size - 1, 200
        if start > end or start >= size:
            return self._send(416, b"", headers={"Content-Range": f"bytes */{size}"})
        length = end - start + 1
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        try:
            with open(p, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows SO_REUSEADDR lets a second process bind a port that is already in use.
    allow_reuse_address = not sys.platform.startswith("win")


def _port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        if s.connect_ex(("127.0.0.1", port)) == 0:   # something is already listening
            return False
    return True


def create_server(port: int = 8765) -> ThreadingHTTPServer:
    """Use the requested port if free, otherwise the next free one."""
    for p in range(port, port + 50):
        if not _port_free(p):
            continue
        try:
            return _Server(("127.0.0.1", p), Handler)
        except OSError:
            continue
    return _Server(("127.0.0.1", 0), Handler)
