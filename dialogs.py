"""Native file/folder pickers (tkinter, run in a subprocess so the server never blocks)."""
from __future__ import annotations

import os
import subprocess
import sys

SCRIPT = r'''
import sys
import tkinter as tk
from tkinter import filedialog

kind, initial, name = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "")
root = tk.Tk()
root.withdraw()
try:
    root.attributes("-topmost", True)
except Exception:
    pass
root.update()
kw = {"initialdir": initial} if initial and __import__("os").path.isdir(initial) else {}
if kind == "audio":
    p = filedialog.askopenfilename(title="Select audio file", filetypes=[
        ("Audio / video", "*.mp3 *.wav *.m4a *.flac *.ogg *.oga *.opus *.aac *.wma *.m4b *.mp4 *.m4v *.mkv *.mka *.webm *.mov *.avi *.ts *.3gp"),
        ("All files", "*.*")], **kw)
elif kind == "srt":
    p = filedialog.askopenfilename(title="Select subtitle file", filetypes=[
        ("Subtitles", "*.srt *.vtt *.ass *.ssa"), ("All files", "*.*")], **kw)
elif kind == "session":
    p = filedialog.askopenfilename(title="Open a saved session", filetypes=[
        ("Subtitle Studio session", "*.session.json"), ("JSON", "*.json"), ("All files", "*.*")], **kw)
elif kind == "session_save":
    p = filedialog.asksaveasfilename(title="Save the session as", defaultextension=".session.json",
        initialfile=name or "study.session.json", filetypes=[("Subtitle Studio session", "*.session.json")], **kw)
else:
    p = filedialog.askdirectory(title="Select output folder", **kw)
print(p or "")
'''


def pick(kind: str, current: str = "", name: str = "") -> str:
    initial = current
    if current and not os.path.isdir(current):
        initial = os.path.dirname(current)
    # UTF-8 pipes: paths with Persian / other non-Latin letters would crash a cp1252 console encoding
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    r = subprocess.run([sys.executable, "-c", SCRIPT, kind, initial or "", name or ""], capture_output=True,
                       text=True, encoding="utf-8", errors="replace", env=env)
    if r.returncode != 0:
        last = (r.stderr or "").strip().splitlines()[-1:] or [""]
        hint = "tkinter is missing from this Python" if "tkinter" in last[0] else last[0][:200]
        raise RuntimeError(f"Could not open the file dialog ({hint}). You can paste the path manually instead.")
    return r.stdout.strip()
