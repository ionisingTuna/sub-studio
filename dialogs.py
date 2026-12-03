"""Native file/folder pickers (tkinter, run in a subprocess so the server never blocks)."""
from __future__ import annotations

import os
import subprocess
import sys

SCRIPT = r'''
import sys
import tkinter as tk
from tkinter import filedialog

kind, initial = sys.argv[1], sys.argv[2]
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
        ("Audio files", "*.mp3 *.wav *.m4a *.flac *.ogg *.opus *.aac *.wma *.mp4 *.mkv *.webm"),
        ("All files", "*.*")], **kw)
elif kind == "srt":
    p = filedialog.askopenfilename(title="Select subtitle file", filetypes=[
        ("Subtitles", "*.srt"), ("All files", "*.*")], **kw)
else:
    p = filedialog.askdirectory(title="Select output folder", **kw)
print(p or "")
'''


def pick(kind: str, current: str = "") -> str:
    initial = current
    if current and not os.path.isdir(current):
        initial = os.path.dirname(current)
    r = subprocess.run([sys.executable, "-c", SCRIPT, kind, initial or ""],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("Could not open the file dialog (is tkinter installed?). "
                           "You can paste the path manually instead.")
    return r.stdout.strip()
