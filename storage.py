"""Small JSON files of the app (settings, known words, saved decks) and safe replacing of files.

On Windows a file that something else reads at that moment (another request, a virus scanner, a second copy of the
app) can neither be replaced nor sometimes read: PermissionError. That passes within milliseconds, so it is tried again.
A file that cannot be read must never count as empty: the next save would wipe it."""
import json
import os
import shutil
import time
from pathlib import Path


def _again(do, tries=60):
    for n in range(tries):
        try:
            return do()
        except PermissionError:
            if n == tries - 1:
                raise
            time.sleep(0.02 + 0.001 * n)


def replace(tmp, dst) -> None:
    _again(lambda: os.replace(str(tmp), str(dst)))


def read_json(path, empty):
    """The content, or `empty` when there is no file yet. A damaged file is kept as <name>.damaged."""
    path = Path(path)
    try:
        return json.loads(_again(lambda: path.read_text(encoding="utf-8-sig")))
    except FileNotFoundError:
        return empty
    except ValueError:
        shutil.copyfile(str(path), str(path) + ".damaged")
        return empty


def write_json(path, data, indent=1) -> None:
    path = Path(path)
    tmp = path.with_name(path.name + ".part")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=indent), encoding="utf-8")
    replace(tmp, path)
