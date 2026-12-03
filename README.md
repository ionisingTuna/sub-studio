# Subtitle Studio

A small local app (Python, standard library only) with a browser UI:

- **Cut Audio** — split an audio/video file into clips using an `.srt` file, with name templates,
  offsets and optional text files per clip.
- **SRT → Text** — turn subtitles into clean plain text (several layouts and cleanup options).
- **Anki Deck** — build beautiful listening flash cards:
  - from the subtitles selected in the app, or from a folder of saved clips
    (mp3, m4a, mp4, webm, wav… + .txt / .srt / .vtt / .ass / .lrc with the same name);
  - choose which cards to include, in order or random;
  - deck name + unique ID, kept in a saved-decks list;
  - fixed text with links on every card;
  - modern design that follows Anki's light / dark mode;
  - also exports a stand-alone **HTML** page with all cards and audio inside.

## Requirements

- Python 3.8+
- [ffmpeg](https://ffmpeg.org/) on `PATH` (or `ffmpeg.exe` next to `main.py`) for cutting/converting audio

## Run

```powershell
python main.py
```

or double-click `run.bat`. The browser opens automatically.

For developers and coding agents, see [AGENTS.md](AGENTS.md).
