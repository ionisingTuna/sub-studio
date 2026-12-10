"""Server-side settings in settings.json next to the app (git-ignored). Only what the server needs."""
import json
import threading
from pathlib import Path

FILE = Path(__file__).resolve().parent / "settings.json"
_LOCK = threading.Lock()


def load():
    try:
        with open(str(FILE), encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def get(key, default=None):
    return load().get(key, default)


def put(key, value):
    with _LOCK:
        d = load()
        d[key] = value
        tmp = FILE.with_suffix(".tmp")
        with open(str(tmp), "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
        tmp.replace(FILE)
