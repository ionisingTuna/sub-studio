# AGENTS.md — technical guide for coding agents

Sub Studio (repo `sub-studio`) is a local desktop tool with a browser UI. It downloads media
from links and transcribes it to SRT (optional), cuts an audio file into clips by SRT subtitles,
turns SRT into plain text, and builds **Anki decks (.apkg)** plus a stand-alone **HTML flash-card
page** from those clips. Workflow: Transcribe → Cut Audio → Anki Deck.

## Hard constraints

- **The app itself is Python 3.8+ standard library only.** Do not add pip dependencies to the app
  (no Flask, no genanki). `.apkg` files are written by hand with `sqlite3` + `zipfile`.
- **Optional tools run only as subprocesses** and must never be imported by the app:
  - **ffmpeg** (next to `audio_tools.py`, then `PATH`) — cutting/converting audio.
  - **yt-dlp** — downloads from links. The newest of `python -m yt_dlp` and `yt-dlp` on `PATH` is used.
  - **faster-whisper** — imported only inside `whisper_worker.py`, which runs under a Python the
    user picks (may differ from the app's Python). Free, MIT, runs offline after the model download.
  Every feature that does not need a tool must keep working without it, and the UI must say how to
  get a missing tool (the Transcribe tab has Install buttons that run `pip install`).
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
| `srt_parser.py` | `Cue` dataclass (`id` = 0-based position, `index` = number in file, `start`/`end` in ms), `parse_srt` (also simple WebVTT and ASS; an empty line inside an SRT cue does not end it), `read_text` (BOM/UTF-16/cp1256 fallbacks), `fmt_ts`. |
| `text_tools.py` | `clean_lines` (strip HTML/ASS tags, brackets, music, dashes) and `srt_to_text` layouts. |
| `naming.py` | Output file-name templates (`{n} {seq} {text} {start} {end} {date} {time} {audio} {srt}`), `unique_stem`. |
| `audio_tools.py` | ffmpeg wrapper: `cut(src, start_ms, end_ms, dst, ext)`, `to_mp3(src, dst)`. |
| `align.py` | Second subtitle (translation) aligned to the primary one by time: each secondary cue goes to the primary cue it overlaps most, else the nearest within 1 s, else it is dropped; `shift_ms` first. `fill`: a primary cue left empty borrows the secondary cue covering ≥ half of it (`shared`). `retime(reference, cues, words)` = reference time ranges + text (word by word with Whisper word timings, else whole cues by overlap). `is_rtl()` detects Persian/Arabic/Hebrew. |
| `words.py` | Word timings for karaoke: Whisper's `<srt stem>.words.json` sidecar (also found for `<stem>.edited.srt`), `timed_tokens()` maps them onto the (edited) text with difflib, interpolates gaps, estimates by length when there are none. |
| `vocab.py` | Known-word lists per language in `known_words.json` (git-ignored runtime data). |
| `drill.py` | Listening-drill job: one MP3 (sentence, pause, repeat, optional 0.8x first) + `.lrc`. PCM is joined with stdlib `wave`, encoded once. |
| `nt_export.py` | Export for Sentence Lab (`sentence-lab` repo, formerly Norsk Trainer): `<name>.lab.zip` = `sentences.csv` (`Sentence, Translation, Tags, Level, Audio`, UTF-8 BOM) + `audio/NNN.mp3`, or `<name>.lab.csv` without audio. Second subtitle → `Translation`. Duplicate texts are dropped. Sentence Lab's `importer.read_package` reads it — keep the column names in step. |
| `dictionary.py` | Read-only Lexin look-ups (ported from sentence-lab — keep in step). SQLite files of Anki Card Generator (`../Meaning-Ankidroid/Cache`, or `settings.json` `dict_folder`), opened `?mode=ro` + `query_only` per request; never written. `lookup(word)` → lemmas (gloss_en/fa, items, inflection tables, sound), compound split, name guess. Raises its own `dictionary.ApiError(code, msg)`. |
| `storage.py` | `replace()` (retries: on Windows a file being read cannot be replaced) and `read_json` / `write_json` for the app's own JSON files. An unreadable file raises, it never counts as empty; a damaged one is kept as `.damaged`. Use these, not `os.replace`. |
| `settings.py` | Server-side settings in `settings.json` (git-ignored runtime data). `dict_folder` and `look` (design + colours). |
| `translate_worker.py` | Standalone like `whisper_worker.py`. NLLB-200 600M (CTranslate2 int8, `JustFrederik/nllb-200-distilled-600M-ct2-int8`, CC-BY-NC) via `ctranslate2` + `tokenizers` + `huggingface_hub` (all come with faster-whisper). Translates an SRT cue by cue, keeps timings. |
| `exporter.py` | Background clip-export job. Owns the shared `JOBS` dict used by every job type. |
| `anki.py` | Anki note type/card design, `.apkg` writer, HTML deck writer, folder scanner, saved-deck list, Anki job. |
| `speech.py` | Check my words: keeps one `whisper_worker.py` in serve mode (model loaded, JSON lines, ends after 15 idle minutes or with the app). Uses only models already downloaded. Never pass the expected sentence to Whisper. `short_window()` in the worker makes it work through 10 s instead of 30 s (4x faster; below 10 s it repeats itself, `repeats()` then tries a larger window). `shAhead()` loads the model and hears the original as soon as a subtitle is shown. |
| `dialogs.py` | Native file/folder pickers via tkinter in **one helper process** (never blocks the server), started by `main.py` with `warm()` and kept, because starting Python + tkinter per dialog took seconds. JSON lines over stdin/stdout; it ends when the app ends. UI calls go through `browse()` in `app.js`. Pipes are UTF-8 (`PYTHONIOENCODING`) so non-Latin paths work. |
| `transcribe.py` | Transcribe jobs: yt-dlp download → `whisper_worker.py`; Python/tool detection, cached-model detection, cancel, pip install job. Running `Popen`s live in `PROCS` (not in `JOBS`). |
| `whisper_worker.py` | Standalone (no repo imports, 3.8-compatible). Runs faster-whisper, prints `@@{json}` progress lines, writes the SRT. `sentences_from_words()` regroups word timestamps into sentences; `mode=reference` puts each word into the reference SRT range that holds its middle (`words_into_ranges()`), keeping the reference timings. |
| `static/index.html` | Five tabs: Transcribe, Cut Audio, Words, SRT → Text, Anki Deck, plus the Settings and dictionary modals. `__TOKEN__` is replaced at serve time. |
| `static/app.js` | UI logic for Cut / Text / Anki. Elements with `data-persist` are remembered (`ss:<id>`, see `store.js`). |
| `static/vocab.js` | Words tab: frequency list, known words, i+1 sentences, word cards (`vocab.focus` = {cue id: word} sent as `focus` to the Anki export). |
| `static/editor.js` | Subtitle editor in Cut Audio: waveform (`/api/peaks`), drag edges, nudge, split / merge / delete / undo. Every change: `edSnap()` first (undo), then `markDirty(second)` with `second = edHas2()` when times or the number of cues change. Change `state.cues` in place (the Words tab compares the array). After `saveSrt()` cue ids are new; it moves ticks, chosen words and the open subtitle along. Edits live in `state.cues` with `state.dirty`; `ensureSaved()` writes `<name>.edited.srt` (never the original) before export / Anki / drill. |
| `static/transcribe.js` | Transcribe tab UI (loaded after `app.js`, uses its helpers). Remembers the active tab, recent transcriptions and a running job id. |
| `static/dict.js` | Settings modal (gear) and the word popup (loaded last). `#dictOn` / `#dictFa` are `data-persist` switches. `dictHtml(text)` / `dictWrapHtml(html)` wrap words in `<span class="dw">` only when the dictionary is on; one capturing click listener opens `openWord()`. "I know it" / "+ Card" write to the Words tab's known list / chosen words. |
| `static/session.js` | Session card in Cut Audio: New / Save / Save as / Open / Recent. **One session = one material**: `trUse()` calls `sessNew()`, and picking another audio / first subtitle calls `sessDetach()`, so an existing session file is never overwritten with other files. Call `sessNew()` first in any new code that loads new material; `sess.gen` makes late writes harmless. `sessRender()` fills every `.sessbar` (what is loaded: `state.loaded`, not the fields) and `#sessWhere`. A `.session.json` holds every `[data-persist]` field of the Cut, Words and Anki tabs (+ `ntName`), ticked ids, unsaved cues (with `text2`) when dirty, current cue, `vocab.focus/chosen`. Auto-saves 1.5 s after a change (`sessTouch()`, called from `updateCount`, `markDirty`, `fvGo`); the session reopens after a reload (`sessionStorage`, waits for `appReady`); a fresh start (`freshStart` in `app.js`) is empty and offers Continue. |
| `static/focus.js` | "One by one" view in Cut Audio (toolbar button or double-click a row): current cue large, Previous/Next over the visible (filtered) cues, Play, Select, Auto-play (`#fvAuto`). Keys ← → Space Enter Esc. `renderList`/`setSel`/`markPlaying` call `fvRefresh`/`fvSync`. Edit (button or E) opens the one editor (`openEditor`), which moves into `#fvSlot` while this view is open (`fvEditing()` = `ed.id !== null`). Loaded after `dict.js`. |
| `static/shadow.js` | Shadowing in One by one (loaded after `focus.js`): Speed, Repeat + Pause, Hide text, Record / My voice / Compare, Hands-free (`sh.auto`: original → recording that ends on silence → your voice, N times, then the next visible cue); keys L S V M C A H K via `shKey()`. `app.js` fires `clipend` (detail = cue id) only when a clip played to its end, and takes the speed from `fvRate()` on every `playNow()` (1 outside this view). `shHush()` ends what sounds or waits now, `shStop()` also the comparison / Hands-free, `shRecStop()` the recording: call the last two before the current subtitle or files change. The microphone is an AudioWorklet that sends raw samples (`sh.mic`); recording starts only when samples arrive, and it stays open `MIC_KEEP` ms, because opening it lost the first half second. `shMicOff()` when the view closes. `shQuiet()` = the silence that ends a recording by itself (Hands-free, and Record with Auto-stop `#shEnds`): 1 s, longer when the original has a longer pause. `shTake()` trims the recording, raises its volume and stores a WAV `{url, blob, peaks, ms, lead, said, check}` in memory, key = audio path + start time; null = nothing was heard. `shDraw()` draws both lanes (original from `/api/peaks`). Check my words: `shCheckTake()` → `/api/speech/check`, `shDiff()` → `[{t: good\|close\|wrong\|extra, w, h}]` (word of the subtitle, word heard); `shUnclear()` runs the original too, words misheard there are grey. |
| `static/ui.js` | Loaded last. Start screen of Cut Audio (`renderStart()`, while `state.cues` is empty; `body.nocues` / `nofiles` hide the toolbar / session bar), path fields scrolled to the file name (`pathTail`), page title, shortcuts dialog (`#keysBox`, key `?` — add new shortcuts there and in README). `sessRender()` and `emptyList()` call `uiSync()`. |
| `docs/` | `social-preview.png` (the picture for shared links, 2:1, no text in any particular language being learned; set by hand in the GitHub settings) and README screenshots, made with self-written sample text and a computer voice. Never use copyrighted media or personal paths in them. |
| `static/theme.js` | Loaded in `<head>` (no flash). Sets `<html data-ui="modern\|classic" data-theme="light\|dark">` from `window.LOOK` (server copy, `settings.json` `look`, saved with `/api/look`), else `ss:ui` (default modern) and `ss:colors` (auto/light/dark; auto follows the system). `localStorage` is per port and the port changes when 8765 is busy, so anything that must survive a restart belongs on the server. Fires `themechange` on `document` (used by the Anki preview and the waveform). Also folds the side-panel sections in the modern design (`ss:folds`, key = `tab/heading text`). |
| `static/store.js` | First script in `<head>`. `ssGet(name, default)` / `ssPut(name, text)` = `localStorage` `ss:<name>` **plus** the server's copy (`settings.json` `remember`, `/api/remember`, handed back as `window.STORE`), because `localStorage` is per port. Always use them, never `localStorage` directly. A fresh start takes the server's values, a reload keeps this tab's. `SS_LOCAL` = names that stay in the browser. |
| `static/style.css` | Base styles = the **Classic** design. CSS variables; dark values under `html[data-theme="dark"]` (never `prefers-color-scheme`). |
| `static/modern.css` | The **Modern** design: overrides on top of `style.css`, same DOM. `theme.js` sets its `media` to `not all` in Classic, so its rules need no prefix. Its variables also include `--panel`, `--ok`, `--pop`. |
| `GUIDE.fa.md` | Simple user guide in Persian — update it when user-facing features change. |
| `static/favicon.svg`, `static/icon.ico`, `static/logo.png` | The logo: sound bars over a subtitle line cut in two (green `#2f6b56`, cream `#f4f7f5`, amber `#f0c27b`). The SVG is also the header logo; the `.ico` (16–256 px) is used by `make_shortcut.bat` and `/favicon.ico`. Change all three together. |
| `make_shortcut.bat` | Creates a desktop shortcut to `run.bat` with the icon (optional argument: another folder). |
| `decks.json` | **Runtime data, git-ignored.** Saved decks (name, id, settings). Created on first deck build. `known_words.json` and `settings.json` likewise. |

## API (all `POST`, JSON body, header `X-Token: <token>`)

| Route | Purpose |
|---|---|
| `/api/browse` | `{kind: audio\|srt\|folder\|session\|session_save, initial, name?}` → `{path}` native picker. |
| `/api/load` | `{srt_path, audio_path, srt2_path?, shift2?}` → `{cues (+text2), audio_ok, ffmpeg, second?: {matched, total, rtl} \| {error}}`; remembers the audio for `/audio`. |
| `/api/preview_name` | File-name template preview. |
| `/api/export` | Start clip export job → `{job}`. |
| `/api/text` | `{srt_path, options}` → `{text, count}`. |
| `/api/open_folder` | Open a folder **or file** with the OS (used for "Open in Anki"). `select: true` + a file → Explorer with the file highlighted (Windows). |
| `/api/anki/template` | `{front, back, css}` — the card templates, used by the UI live preview. |
| `/api/anki/scan` | `{folder}` → `{items:[{name, sentence, text_file}]}`; remembers the folder for `/clip`. |
| `/api/anki/decks` | `{forget?: id}` → `{decks}` saved deck list. |
| `/api/anki/export` | Start Anki job → `{job}` (see parameters below). |
| `/api/tr/status` | `{fresh?}` → Pythons (with faster-whisper version), yt-dlp version, ffmpeg, models, cached models. |
| `/api/tr/start` | `{source: link\|file, url, out_dir, file, video, site_subs, transcribe, python, model, language, device: cpu\|cuda\|auto, vad, mode: sentences\|segments\|reference, reference (SRT path), max_dur, prompt, srt_dir, save_txt, txt_options (text_tools options)}` → `{job}`. `python` must be one of the detected interpreters. |
| `/api/tr/translate` | `{srt_path, src, tgt (short codes in transcribe.NLLB), python, device}` → `{job}`; writes `<stem>.<tgt>.srt`. |
| `/api/vocab/known` | `{lang, add?, remove?}` → `{words, langs}`. |
| `/api/speech/warm` | `{python, model, device}` → `{model, models}`; loads the model in the background. |
| `/api/speech/check` | the same + `{pcm (base64, 16 kHz mono int16; empty = the loaded audio from start to end), start, end, digits}` → `{text, language}`. The language is the one of the loaded audio. |
| `/api/peaks` | `{start, end, buckets}` (ms, loaded audio) → `{peaks: [0..1]}`. |
| `/api/save_srt` | `{srt_path, cues:[{start,end,text,text2}], srt2_path?, save_text2?}` → `{path, count, path2?}`; writes `<name>.edited.srt`, and with `save_text2` the second lines with the first subtitle's times to `<second>.edited.srt` (or `<name>.second.srt` without a second file). |
| `/api/retime` | `{srt_path, ref_path, srt2_path?, shift2?}` → `{path, count, ref, words, path2?}`; writes `<name>.retimed.srt` (+ `.retimed.words.json`) and `<second>.retimed.srt`. |
| `/api/save_text` | `{srt_path, options (text_tools, incl. times), out_dir?}` → `{path}`; `<name>.txt`, unique name. |
| `/api/session/save` | `{path (*.json), data}` → `{path}`. `/api/session/load` `{path}` → `{path, data}` (`kind: "session"`). |
| `/api/drill` | Cut params + `repeats` (1–5), `gap` (s; negative = × clip length), `slow`, `order` → `{job}` (`output`, `lrc`, `duration`). |
| `/api/nt/export` | Cut params + `audio` (bool), `tags` (comma separated), `level` (`""` or 1–10), `file_name?` → `{job}` (`output`, `count`, `audio`). `out_dir` = the card's "Save to" or the Output folder. The UI asks when a bare 1–10 sits in File name with no Level (users mixed them up). |
| `/api/look` | `{ui: modern\|classic, colors: auto\|light\|dark}` → remembered in `settings.json`. |
| `/api/remember` | `{values: {name: text or null}}` → merged into `settings.json` `remember` (null forgets a name). |
| `/api/dict/status` | → `{folder, configured, guess, exists, files:[{name, words, persian}], ok}`. |
| `/api/dict/folder` | `{folder}` (empty = automatic) → status; 400 if no Norwegian dictionary there. |
| `/api/dict/word` | `{w}` → `{word, key, lemmas[], compound, name}`. 409 when no dictionary is connected. |
| `/api/tr/cancel` | `{job}` kills the running subprocess. |
| `/api/tr/model` | `{model, python}` → `{job}`: downloads a Whisper model into the models folder (without one: the Hugging Face cache). |
| `/api/tr/models_folder` | `{folder}` (empty = automatic) → `{folder}`; kept in `settings.json` `models_folder`. |
| `/api/tr/install` | `{what: whisper\|ytdlp, python}` → `{job}` running `pip install --upgrade`. |

Transcribe job fields (via `/api/job`): `stage`, `done/total` (0–1000), `lines` (last 60 live cues),
`log` (last 40 lines), `language`, `duration`, `pos`, `elapsed`, `media`, `srt`, `site_subs`.
The SRT is written next to the media (unique name, never overwrites). A CUDA failure retries on CPU.
The worker decodes audio with ffmpeg (path passed as `ffmpeg`) into a 16 kHz float array; without
ffmpeg it falls back to faster-whisper's PyAV decoder with `patch_pyav()` (faster-whisper ≤ 1.2.1
passes `metadata_errors=` that PyAV ≥ 15 rejects). Whisper models: `transcribe.model_path(name)` gives
`<models_folder>/<name>` when it holds a `model.bin` (setting, else `models/` of a Sentence Lab folder next to this app, so both
share one copy), otherwise the name, which Hugging Face caches in `~/.cache/huggingface/hub` (`HF_HOME` / `HF_HUB_CACHE` respected).
The NLLB model is always in that cache.

`GET /api/job?id=…` (token header) → `{done, total, errors[], files[], finished, output, html}`.
`GET /dict_sound?t=TOKEN&f=&e=&n=` returns a dictionary recording (MP3 bytes from `assets`). `GET /audio?t=TOKEN` streams the loaded audio; `GET /clip?t=TOKEN&f=<file name>` streams a file from the
last scanned folder (name only, no paths; extension must be in `anki.MEDIA_EXTS`).

### `/api/anki/export` parameters

`source` (`app`|`folder`), `deck_name` (`::` = sub-deck), `deck_id` (int, 1 < id < 2^53),
`out_dir`, `file_name?`, `order` (`order`|`random`), `tags` (comma separated), `text_on_front`, `footer`,
`footer_on_front`, `make_apkg`, `make_html`, `dictation`, `focus?` ({cue id: word}, app source).
- `source=app`: `srt_path`, `audio_path`, `ids` (cue ids), `pre_ms`, `post_ms`. Clips are cut to MP3.
- `source=folder`: `folder`, `files?` (list of media file names to include), `skip_no_text`.

## Second subtitle

`srt2_path` + `shift2` (ms, may be negative) are accepted by `/api/load`, `/api/export` and `/api/anki/export` (app source).
Cut export writes `<stem>.trans.txt|srt` next to each clip; the folder scanner reads `<stem>.trans.<ext>` as the translation
(`.trans` is excluded from the yt-dlp `stem.<lang>.<ext>` match). The translation goes into the `Translation` field.
RTL text is wrapped in `<div class="sa-rtl" dir="rtl">` (`anki._rich`, JS twin `richHtml`). When a deck has RTL text,
Vazirmatn (`find_fonts()` looks in the system/user font folders, never committed) is shipped as `_vazirmatn.ttf` /
`_vazirmatn-bold.ttf` media and base64 in the HTML deck; `@font-face "SA Persian"` uses a unicode-range for Arabic script only.

## Anki package details (`anki.py`)

- Legacy `collection.anki2`, schema **ver 11** — importable by all Anki clients. Zip members:
  `collection.anki2`, media files named `0`, `1`, … and a `media` JSON map `{ "0": "real_name.mp3" }`.
- **Note type** `Sub-Audio Sentence 2` (the old app name: keep it, users have it in Anki), fixed `MODEL_ID = 1733200000734` (v1.x used …733). Fields (order matters):
  `Sentence, Audio, Translation, Number, Source, TextOnFront, Footer, FooterOnFront, Labels, Dictation, Focus`.
  `Dictation` = `"1"` switches on `{{type:Sentence}}` (front input, diff on the back; JS preview twin `wordDiff()`).
  `Focus` = the word from the Words tab; it is also `<mark class="sa-focus">`-highlighted inside `Sentence`.
  `Source` = start time (app source) or empty (folder) — never the file name. `Labels` = pre-rendered
  `<span class="sa-tag">` chips from the deck's tags.
- Tags: `parse_tags()` splits on `,` `،` `;` or new line (JS twin `parseTags()`); spaces inside a tag
  become `_` only in Anki's own tag column. Card back shows: deck · #number · time, tag chips, footer.
  **If you change fields or their order, bump `MODEL_ID`** — otherwise imports into collections that
  already have the old note type break.
- Templates `FRONT` / `BACK` use Anki mustache (`{{#Field}}…{{/Field}}`, `{{^Field}}`, `{{FrontSide}}`).
  `TextOnFront` / `FooterOnFront` are `"1"` or empty and act as switches.
- Theme: CSS variables on `.card`, dark values under `.nightMode` / `.night_mode` (Anki desktop,
  AnkiDroid, AnkiMobile). Back side merges with the front panel via `:has()`.
- `deck_id` is the Anki deck id. Note `guid` = hash(deck_id, key, sentence text) where `key` is
  `audio_stem|start_ms` (app) or `folder|file_stem` (folder), so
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
auto/light/dark, speed 0.75/1/1.25×, keyboard (Space, ←/→, P/R, S, L, V, M, C), position saved in `localStorage`.
Also: dictation input with word diff, loop, record yourself (`MediaRecorder`) + compare, karaoke (`kh` = sentence
as `<span class="w">`, `kt` = [start, end] ms per word or null → estimated from the audio length).
Data goes in via `__DATA__` (JSON with `</` escaped). No external requests.

## Folder scanning

`scan_folder()` pairs each media file (`MEDIA_EXTS` = audio + video containers) with a text file:
exact `stem + ext` for `TEXT_EXTS` (`.txt .srt .vtt .ass .ssa .lrc`) first, then yt-dlp style
`stem.<lang>.<ext>`. `read_sentence()` strips timings/tags per format. Sorting is natural
(`clip_2` before `clip_10`).

## Jobs

Long work runs in a daemon thread; state lives in `exporter.JOBS[job_id]` and the UI polls
`/api/job` every 300 ms with `jobState(job)` (a stopped app counts as a failed job). Per-item failures go to `errors[]` and the job continues. Write outputs
to `*.part` first, then `os.replace` (atomic).

## Security

- Random `TOKEN` per run, injected into `index.html`; required on every API call and on media URLs.
- Requests whose `Host` is not `127.0.0.1` / `localhost` get 403 (DNS rebinding: the page contains the token).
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
- Style changes: check both designs (Modern, Classic) in light and dark; use the CSS variables, no fixed colours.
- Python must parse on 3.8: no backslash or same-type quotes inside f-string `{}`.
- Keyboard shortcuts with letters use `e.code` (`KeyE`), not `e.key`: the user types with a Persian layout too.
- New UI settings: add `data-persist` + a unique `id` so they survive reloads.
