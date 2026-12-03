# AGENTS.md — technical guide for coding agents

Subtitle Studio (repo `sub-audio`) is a local desktop tool with a browser UI. It cuts an audio
file into clips by SRT subtitles, turns SRT into plain text, and builds **Anki decks (.apkg)** plus a
stand-alone **HTML flash-card page** from those clips.

## Hard constraints

- **Python 3.8+ standard library only.** No pip dependencies. Do not add any (no Flask, no genanki).
  `.apkg` files are written by hand with `sqlite3` + `zipfile`.
- **ffmpeg** is the only external binary (looked up next to `audio_tools.py`, then on `PATH`).
  Every feature that does not need audio work must keep working without it.
- **No build step** for the frontend: plain HTML/CSS/vanilla JS in `static/`, no framework, no bundler.
- The server binds to `127.0.0.1` only. Every API call needs the per-run token (see Security).
- UI text is English; user content may be any language (RTL included) — always use `dir="auto"` /
  `unicode-bidi: plaintext` for user text.

## Run

```powershell
python main.py          # opens http://127.0.0.1:8765 (next free port if busy)
python main.py 9000     # custom port
```

Without opening a browser (for previews/tests):
`python -c "from server import create_server; create_server(8799).serve_forever()"`

## File map

| File | Role |
|---|---|
| `main.py` | Entry point: starts the server, opens the browser. |
| `server.py` | `ThreadingHTTPServer`; serves `static/`, `/audio` and `/clip` (range requests), JSON API in `ROUTES`. |
| `srt_parser.py` | `Cue` dataclass (`id` = 0-based position, `index` = number in file, `start`/`end` in ms), `parse_srt`, `read_text` (BOM/UTF-16/cp1256 fallbacks), `fmt_ts`. |
| `text_tools.py` | `clean_lines` (strip HTML/ASS tags, brackets, music, dashes) and `srt_to_text` layouts. |
| `naming.py` | Output file-name templates (`{n} {seq} {text} {start} {end} {date} {time} {audio} {srt}`), `unique_stem`. |
| `audio_tools.py` | ffmpeg wrapper: `cut(src, start_ms, end_ms, dst, ext)`, `to_mp3(src, dst)`. |
| `exporter.py` | Background clip-export job. Owns the shared `JOBS` dict used by every job type. |
| `anki.py` | Anki note type/card design, `.apkg` writer, HTML deck writer, folder scanner, saved-deck list, Anki job. |
| `dialogs.py` | Native file/folder pickers via tkinter in a **subprocess** (never blocks the server). |
| `static/index.html` | Three tabs: Cut Audio, SRT → Text, Anki Deck. `__TOKEN__` is replaced at serve time. |
| `static/app.js` | All UI logic. Elements with `data-persist` are saved to `localStorage` (`ss:<id>`). |
| `static/style.css` | CSS variables; dark theme via `prefers-color-scheme`. |
| `decks.json` | **Runtime data, git-ignored.** Saved decks (name, id, settings). Created on first deck build. |

## API (all `POST`, JSON body, header `X-Token: <token>`)

| Route | Purpose |
|---|---|
| `/api/browse` | `{kind: audio\|srt\|folder, initial}` → `{path}` native picker. |
| `/api/load` | `{srt_path, audio_path}` → `{cues, audio_ok, ffmpeg}`; remembers the audio for `/audio`. |
| `/api/preview_name` | File-name template preview. |
| `/api/export` | Start clip export job → `{job}`. |
| `/api/text` | `{srt_path, options}` → `{text, count}`. |
| `/api/open_folder` | Open a folder **or file** with the OS (used for "Open in Anki"). |
| `/api/anki/template` | `{front, back, css}` — the card templates, used by the UI live preview. |
| `/api/anki/scan` | `{folder}` → `{items:[{name, sentence, text_file}]}`; remembers the folder for `/clip`. |
| `/api/anki/decks` | `{forget?: id}` → `{decks}` saved deck list. |
| `/api/anki/export` | Start Anki job → `{job}` (see parameters below). |

`GET /api/job?id=…` (token header) → `{done, total, errors[], files[], finished, output, html}`.
`GET /audio?t=TOKEN` streams the loaded audio; `GET /clip?t=TOKEN&f=<file name>` streams a file from the
last scanned folder (name only, no paths; extension must be in `anki.MEDIA_EXTS`).

### `/api/anki/export` parameters

`source` (`app`|`folder`), `deck_name` (`::` = sub-deck), `deck_id` (int, 1 < id < 2^53),
`out_dir`, `file_name?`, `order` (`order`|`random`), `tags`, `text_on_front`, `footer`,
`footer_on_front`, `make_apkg`, `make_html`.
- `source=app`: `srt_path`, `audio_path`, `ids` (cue ids), `pre_ms`, `post_ms`. Clips are cut to MP3.
- `source=folder`: `folder`, `files?` (list of media file names to include), `skip_no_text`.

## Anki package details (`anki.py`)

- Legacy `collection.anki2`, schema **ver 11** — importable by all Anki clients. Zip members:
  `collection.anki2`, media files named `0`, `1`, … and a `media` JSON map `{ "0": "real_name.mp3" }`.
- **Note type** `Sub-Audio Sentence`, fixed `MODEL_ID = 1733200000732`. Fields (order matters):
  `Sentence, Audio, Translation, Number, Source, TextOnFront, Footer, FooterOnFront`.
  **If you change fields or their order, bump `MODEL_ID`** — otherwise imports into collections that
  already have the old note type break.
- Templates `FRONT` / `BACK` use Anki mustache (`{{#Field}}…{{/Field}}`, `{{^Field}}`, `{{FrontSide}}`).
  `TextOnFront` / `FooterOnFront` are `"1"` or empty and act as switches.
- Theme: CSS variables on `.card`, dark values under `.nightMode` / `.night_mode` (Anki desktop,
  AnkiDroid, AnkiMobile). Back side merges with the front panel via `:has()`.
- `deck_id` is the Anki deck id. Note `guid` = hash(deck_id, source, number, sentence text), so
  re-importing the same deck **updates** notes instead of duplicating them.
- Order: "random" shuffles the notes before writing; card `due` = position, so Anki keeps the order.
- Media names: `sa<deck_id>_<stem>.mp3`, ASCII only. Non-MP3 media (incl. video) is converted to MP3
  with ffmpeg when available.
- `linkify()` turns the fixed footer text into safe HTML: escapes everything, then allows
  `[label](https://…)`, `mailto:` and bare `http(s)://` / `www.` links. `static/app.js` has a JS twin
  for the live preview — keep both in sync.
- `_field_html()` joins wrapped subtitle lines into one sentence, keeping a break before dialogue
  dashes (`-`, `–`, `—`). JS twin: `joinLines()` in `app.js`.

## HTML deck

`build_html()` writes one self-contained file (`HTML_PAGE` template in `anki.py`) with all audio
embedded as base64 data URIs. Features: Study / All cards views, shuffle, hide text, theme
auto/light/dark, speed 0.75/1/1.25×, keyboard (Space, ←/→, P/R, S), position saved in `localStorage`.
Data goes in via `__DATA__` (JSON with `</` escaped). No external requests.

## Folder scanning

`scan_folder()` pairs each media file (`MEDIA_EXTS` = audio + video containers) with a text file:
exact `stem + ext` for `TEXT_EXTS` (`.txt .srt .vtt .ass .ssa .lrc`) first, then yt-dlp style
`stem.<lang>.<ext>`. `read_sentence()` strips timings/tags per format. Sorting is natural
(`clip_2` before `clip_10`).

## Jobs

Long work runs in a daemon thread; state lives in `exporter.JOBS[job_id]` and the UI polls
`/api/job` every 300 ms. Per-item failures go to `errors[]` and the job continues. Write outputs
to `*.part` first, then `os.replace` (atomic).

## Security

- Random `TOKEN` per run, injected into `index.html`; required on every API call and on media URLs.
- `/clip` accepts a bare file name only (`Path(name).name == name`), inside the last scanned folder.
- Everything user-provided that ends up in HTML is escaped (`html.escape` / `esc()` in JS).

## Testing

There is no test suite. Verify by hand:
1. `python -c "import ast; [ast.parse(open(f, encoding='utf-8').read()) for f in ['server.py','anki.py']]"` and `node --check static/app.js`.
2. Build a deck in Python: `anki.start({...})`, poll `exporter.JOBS`, then open the `.apkg` with
   `zipfile` + `sqlite3` and check `notes.flds`, `cards.due`, and the `media` map.
3. Run the server and use the Anki Deck tab (live preview: Front/Back, Light/Dark).
Set `anki.DECKS_FILE` to a temp path in tests so you don't touch the user's `decks.json`.

## Conventions

- Keep modules small and single-purpose; no globals except `STATE`, `TOKEN`, `JOBS`.
- Raise `ApiError` for user-facing validation errors (HTTP 400 with `{error}`).
- New UI settings: add `data-persist` + a unique `id` so they survive reloads.
