# Subtitle Studio

**[راهنمای فارسی ساده](GUIDE.fa.md)**

A small local app (Python, standard library only) with a browser UI:

- **Transcribe** — paste a link (YouTube, NRK, Instagram… via yt-dlp) or pick a local file, and
  [faster-whisper](https://github.com/SYSTRAN/faster-whisper) makes an `.srt` split into sentences.
  Free and offline (the model downloads once). One click sends the result to Cut Audio or Anki.
  Split into sentences, Whisper segments, or **the time ranges of another SRT**; save `.srt` and
  optionally plain `.txt` (layout options, start times) to any folder — or later from any result.

- **Cut Audio** — split an audio/video file into clips using an `.srt` file, with name templates,
  offsets and optional text files per clip. Add a **second subtitle** (e.g. a translation): it is
  matched to the first one by time (largest overlap, nearest within 1 s, optional shift in ms; a clip
  left empty borrows a long line that covers it) and saved as `clip.trans.txt`. Clips without a pair
  are marked and can be listed. Or **cut by the times of another SRT**: its time ranges, the text of
  your subtitles (word by word with Whisper's timings).
  **Sessions**: save everything (files, ticks, edits of both lines, current sentence, settings) to a
  `.session.json`, open it again in one click from a recent list, auto-save, or clear and start over.
  Edit both lines in the **One by one** view.
- **SRT → Text** — turn subtitles into clean plain text (several layouts and cleanup options).
- **Anki Deck** — build beautiful listening flash cards:
  - from the subtitles selected in the app, or from a folder of saved clips
    (mp3, m4a, mp4, webm, wav… + .txt / .srt / .vtt / .ass / .lrc with the same name);
  - choose which cards to include, in order or random;
  - deck name + unique ID, kept in a saved-decks list;
  - fixed text with links on every card;
  - the second subtitle appears under the sentence; Persian / Arabic text is right-aligned in the
    Vazirmatn font (embedded in the deck when it is installed on this computer);
  - modern design that follows Anki's light / dark mode;
  - also exports a stand-alone **HTML** page with all cards and audio inside: karaoke (the spoken
    word lights up, click a word to play from it), dictation, loop, and record-yourself / compare;
  - **dictation** cards (type what you hear, mistakes shown word by word).
- **Words** — word frequency of the subtitles, your known-word list, and **i+1 sentences** (exactly
  one new word). One click turns them, or chosen words, into cards with the new word highlighted.
- **Edit subtitles** in Cut Audio: waveform, drag start/end, split, merge, delete → `name.edited.srt`.
- **Listening drill MP3** — sentence → pause → repeat (optionally slower first), with an `.lrc` so
  phones show the text.
- **Offline translation** (optional) — NLLB-200 makes a second subtitle in Persian (or 25 other
  languages) with no internet after the first model download (~620 MB, non-commercial licence).
- **Norsk Trainer export** — the selected sentences, their translation, your tags and level, and
  (optionally) the real audio clips as a `.norsk.zip` for the Import page of
  [Norsk Trainer](https://github.com/mjbahonar/norsk-trainer), which then plays the real audio
  instead of its computer voice.
- **Dictionary** (optional, Norwegian) — click any word to see it in the Lexin dictionary saved by
  Anki Card Generator: meanings in English and optionally Persian, examples, word forms with
  recordings (the computer's Norwegian voice when there is no recording), compound words split into parts. Switch it on in **Settings** (the gear at the top).
- **Two designs** — Modern (minimal) and Classic, each in light, dark or automatic colours: **Settings → Appearance**.

## Requirements

- Python 3.8+
- [ffmpeg](https://ffmpeg.org/) on `PATH` (or `ffmpeg.exe` next to `main.py`) for cutting/converting audio
- Optional, for the Transcribe tab (it has Install buttons): `faster-whisper` and `yt-dlp`

## Run

```powershell
python main.py
```

or double-click `run.bat`. The browser opens automatically.

For developers and coding agents, see [AGENTS.md](AGENTS.md).
