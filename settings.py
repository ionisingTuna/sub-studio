"""Server-side settings in settings.json next to the app (git-ignored). Only what the server needs."""
import threading
from pathlib import Path

import storage

FILE = Path(__file__).resolve().parent / "settings.json"
_LOCK = threading.RLock()


def load():
    with _LOCK:
        d = storage.read_json(FILE, {})
    return d if isinstance(d, dict) else {}


def get(key, default=None):
    return load().get(key, default)


def merge(key, values):
    """Update the dict stored under `key`; a None value removes that entry."""
    def change(d):
        old = d.get(key) if isinstance(d.get(key), dict) else {}
        d[key] = {k: v for k, v in dict(old, **values).items() if v is not None}
    _write(change)


def put(key, value):
    _write(lambda d: d.update({key: value}))


def _write(change):
    with _LOCK:
        d = load()
        change(d)
        storage.write_json(FILE, d)
