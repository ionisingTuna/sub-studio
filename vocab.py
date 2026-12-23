"""Known-word lists per language (for the Vocabulary tab). Stored in known_words.json (git-ignored)."""
from __future__ import annotations

import threading
from pathlib import Path

import storage

KNOWN_FILE = Path(__file__).resolve().parent / "known_words.json"
_lock = threading.Lock()


def _load() -> dict:
    data = storage.read_json(KNOWN_FILE, {})
    return {str(k): [str(w) for w in v] for k, v in data.items() if isinstance(v, list)} if isinstance(data, dict) else {}


def known(lang: str, add=(), remove=()) -> dict:
    """Update the list of `lang` and return {"words": [...], "langs": [...]}."""
    lang = (lang or "default").strip()[:40] or "default"
    with _lock:
        data = _load()
        words = set(data.get(lang, []))
        if add or remove:
            words |= {w.strip().lower()[:60] for w in add if str(w).strip()}
            words -= {w.strip().lower() for w in remove}
            data[lang] = sorted(words)
            storage.write_json(KNOWN_FILE, data)
        return {"words": sorted(words), "langs": sorted(set(data) | {lang})}
