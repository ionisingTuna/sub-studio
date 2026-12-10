"""Known-word lists per language (for the Vocabulary tab). Stored in known_words.json (git-ignored)."""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path

KNOWN_FILE = Path(__file__).resolve().parent / "known_words.json"
_lock = threading.Lock()


def _load() -> dict:
    try:
        data = json.loads(KNOWN_FILE.read_text(encoding="utf-8"))
        return {str(k): [str(w) for w in v] for k, v in data.items() if isinstance(v, list)}
    except (OSError, ValueError, AttributeError):
        return {}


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
            tmp = KNOWN_FILE.with_name(KNOWN_FILE.name + ".part")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            os.replace(tmp, KNOWN_FILE)
        return {"words": sorted(words), "langs": sorted(set(data) | {lang})}
