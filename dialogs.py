"""Native file/folder pickers (tkinter). They live in one helper process, so the server never blocks. The helper
is started with the app (`warm()`) and kept: starting Python + tkinter for every dialog took seconds."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading

# Reads one JSON list per line: [kind, initial folder, file name]; answers {"path": ...} or {"error": ...}.
# Ends when the app ends (stdin closes). The Tk loop keeps running meanwhile: a window that does not
# answer messages can make other programs wait.
SCRIPT = r'''
import json, os, queue, sys, threading

def say(**d):
    print(json.dumps(d), flush=True)

try:
    import tkinter as tk
    from tkinter import filedialog
    root = tk.Tk()
    root.withdraw()
except Exception as e:
    say(error=str(e))
    sys.exit(1)
try:
    root.attributes("-topmost", True)
except Exception:
    pass
todo = queue.Queue()

def read():
    for line in sys.stdin:
        todo.put(json.loads(line))
    os._exit(0)

def ask(kind, initial, name):
    kw = {"initialdir": initial} if initial and os.path.isdir(initial) else {}
    kw["parent"] = root
    if kind == "audio":
        p = filedialog.askopenfilename(title="Select audio file", filetypes=[
            ("Audio / video", "*.mp3 *.wav *.m4a *.flac *.ogg *.oga *.opus *.aac *.wma *.m4b *.mp4 *.m4v *.mkv *.mka *.webm *.mov *.avi *.ts *.3gp"),
            ("All files", "*.*")], **kw)
    elif kind == "srt":
        p = filedialog.askopenfilename(title="Select subtitle file", filetypes=[
            ("Subtitles", "*.srt *.vtt *.ass *.ssa"), ("All files", "*.*")], **kw)
    elif kind == "session":
        p = filedialog.askopenfilename(title="Open a saved session", filetypes=[
            ("Sub Studio session", "*.session.json"), ("JSON", "*.json"), ("All files", "*.*")], **kw)
    elif kind == "session_save":
        p = filedialog.asksaveasfilename(title="Save the session as", defaultextension=".session.json",
            initialfile=name or "study.session.json", filetypes=[("Sub Studio session", "*.session.json")], **kw)
    else:
        p = filedialog.askdirectory(title="Select output folder", **kw)
    return p or ""

def poll():
    try:
        job = todo.get_nowait()
    except queue.Empty:
        pass
    else:
        try:
            say(path=str(ask(*job)))
        except Exception as e:
            say(error=str(e))
        os.chdir(os.path.expanduser("~"))       # never keep the chosen folder in use
    root.after(60, poll)

threading.Thread(target=read, daemon=True).start()
say(ready=True)
poll()
root.mainloop()
'''

_LOCK = threading.Lock()
_HELPER = {}                    # "p": the running helper


def _start():
    # UTF-8 pipes: paths with Persian / other non-Latin letters would crash a cp1252 console encoding
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    p = subprocess.Popen([sys.executable, "-c", SCRIPT], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace", env=env)
    first = json.loads(p.stdout.readline() or "{}")
    if not first.get("ready"):
        raise RuntimeError(first.get("error") or "the helper did not start")
    _HELPER["p"] = p
    return p


def _helper():
    p = _HELPER.get("p")
    return p if p and p.poll() is None else _start()


def warm() -> None:
    """Start the helper in the background; an error is shown when a dialog is really needed."""
    def run():
        with _LOCK:
            try:
                _helper()
            except (OSError, ValueError, RuntimeError):
                pass
    threading.Thread(target=run, daemon=True).start()


_OPEN = threading.Lock()


def pick(kind: str, current: str = "", name: str = "") -> str:
    initial = current
    if current and not os.path.isdir(current):
        initial = os.path.dirname(current)
    if not _OPEN.acquire(blocking=False):
        raise RuntimeError("A file window is already open. Look for it behind the other windows.")
    try:
        with _LOCK:
            p = _helper()
            p.stdin.write(json.dumps([kind, initial or "", name or ""]) + "\n")
            p.stdin.flush()
            answer = json.loads(p.stdout.readline() or "{}")
        if "path" not in answer:
            raise RuntimeError(answer.get("error") or "the window was closed unexpectedly")
        return answer["path"].strip()
    except (OSError, ValueError, RuntimeError) as e:
        hint = "tkinter is missing from this Python" if "tkinter" in str(e) else str(e)[:200]
        raise RuntimeError(f"Could not open the file dialog ({hint}). You can paste the path manually instead.")
    finally:
        _OPEN.release()
