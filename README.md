<p align="center"><img src="static/logo.png" width="96" alt="Sub Studio logo"></p>
<h1 align="center">Sub Studio</h1>
<p align="center"><b>Learn a language from real speech.</b><br>
Turn any video or audio into subtitles, sentence clips, shadowing practice and Anki flashcards with the original voices.</p>
<p align="center"><a href="https://github.com/mjbahonar/sub-studio/releases/latest">Download</a> · <a href="#quick-start">Quick start</a> · <a href="GUIDE.fa.md">راهنمای فارسی</a></p>

[Watch the 8-second promo video](assets/promo.mp4)

![Sub Studio cuts audio by SRT subtitles: every sentence with its translation, ready to play and export](docs/cut.png)

Sub Studio is a free, open-source language learning app for listening and pronunciation. It works with any language Whisper can transcribe, or any subtitles you already have. It runs on your own computer, opens in your browser and needs no account.

## How it works

1. **Transcribe.** Paste a link or choose a file. [faster-whisper](https://github.com/SYSTRAN/faster-whisper) writes the subtitles, split into sentences. Already have an SRT? Skip this step.
2. **Cut Audio.** Every subtitle becomes a clip. Listen, fix the edges, add a translation, tick what you want to learn.
3. **Anki Deck.** Build an `.apkg` with the original audio on every card, and a web page that needs no Anki at all.

## What it does

### Practise one sentence at a time

![One by one: repeat, slow down, record yourself and compare](docs/one-by-one.png)

**One by one** shows a single subtitle in large type. For **shadowing**, let it repeat with enough silence to say the sentence yourself, slow it down to half speed, record your voice (it stops by itself about a second after you do) and hear the original and yourself back to back. Both waveforms sit on the same time scale, so you see where your rhythm differs.

**Hands-free** does it all by itself: you listen, you speak, you hear yourself, and it moves on to the next sentence. The recording ends when you stop talking.

**Check my words** lets Whisper write down what it heard in your recording: right words turn green, nearly right ones amber and wrong ones red, each with what was heard below it. Words it cannot make out in the original either stay grey. It runs on your computer and checks the words, not the accent.

### Make cards from real speech

| Anki card, dark | Web page with all cards |
|---|---|
| ![Anki flashcard with audio, sentence and translation](docs/anki-dark.png) | ![Flashcards with audio on a single web page](docs/html-deck.png) |

- Audio on the front, sentence and translation on the back. Or show the sentence first, or type what you hear (**dictation**) and see each mistake.
- Tags, sub-decks, card order and a fixed line of text with links. Build the same deck again and Anki updates the cards instead of doubling them.
- The web page is one file with all audio inside. The spoken word lights up, and you can loop, slow down and record yourself.

### Learn the words that matter

![Words: frequency list, known words and i+1 sentences](docs/words.png)

**Words** lists what the video really uses, most frequent first. Mark what you know, and it finds the **i+1 sentences**: those with exactly one new word.

### Get the subtitles right

| Transcribe | Edit on the waveform |
|---|---|
| ![Transcribing audio to SRT subtitles with Whisper](docs/transcribe.png) | ![Subtitle editor with waveform](docs/editor.png) |

- Drag the start and end on the waveform, split, merge, delete, undo. Your original file is never changed.
- Add a **second subtitle** in another language. The two are paired by time, even when their lines don't match.
- No translation? Make one offline with NLLB-200, in 26 languages.
- Cut by the time ranges of another SRT, and keep your own text.

### And also

- **Listening drill:** one MP3 for a walk or the car. Sentence, pause to repeat, sentence again, with an `.lrc` so your phone shows the text.
- **SRT to text:** clean, readable text from subtitles, in several layouts.
- **Sessions:** files, ticks, edits and settings in one file. Close the app and continue tomorrow.
- **Norwegian dictionary:** click any word for its meaning, forms and recorded pronunciation (see [Optional tools](#optional-tools)).
- **[Sentence Lab](https://github.com/mjbahonar/sentence-lab) export:** send sentences, translations and clips to my app for spaced practice.
- Light and dark colours, two designs, and proper right-to-left text for Persian, Arabic and Hebrew.

## Quick start

1. Install [Python 3.8 or newer](https://www.python.org/downloads/) and [ffmpeg](https://ffmpeg.org/download.html). On Windows, `winget install ffmpeg` does the second one.
2. Download the [latest release](https://github.com/mjbahonar/sub-studio/releases/latest) and unzip it, or clone the repository:

   ```
   git clone https://github.com/mjbahonar/sub-studio.git
   ```
3. Start it in its folder. On Windows you can double-click `run.bat`.

   ```
   python main.py
   ```

Your browser opens by itself. Keep the terminal window open while you work. For a desktop shortcut with the app's icon, double-click `make_shortcut.bat` once (Windows).

I develop and test it on Windows. It should also run on macOS and Linux with `python3 main.py`, but I have not tested that.

## Optional tools

Everything else works without these. The app tells you when one is missing.

| Tool | Needed for | How to get it |
|---|---|---|
| [ffmpeg](https://ffmpeg.org/) | Cutting audio, decks and drills from your files | On `PATH`, or `ffmpeg.exe` next to `main.py` |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) | Transcribing, offline translation | **Install** button in the Transcribe tab |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Downloading from a link | **Install** button in the Transcribe tab |
| Lexin dictionary files | Norwegian dictionary | From my [Anki Card Generator](https://github.com/mjbahonar/Anki-Card-Generator); choose the folder in Settings |

Models download once and then work offline: Whisper *small* is about 480 MB, the NLLB translation model about 620 MB. The Transcribe tab has a Download button for each Whisper model, and *Models folder* lets Sub Studio share its models with [Sentence Lab](https://github.com/mjbahonar/sentence-lab). An NVIDIA card makes Whisper faster but is not required.

## File formats

| | |
|---|---|
| Audio and video | mp3, m4a, wav, mp4, webm and whatever else ffmpeg reads |
| Subtitles in | `.srt`, `.vtt`, `.ass` |
| Out | clips with text files, `.apkg`, `.html`, `.srt`, `.txt`, drill `.mp3` + `.lrc`, `.lab.zip` for Sentence Lab |

## Keyboard shortcuts

Press <kbd>?</kbd> in the app to see them all. The most useful ones, in **One by one**:

| Key | | Key | |
|---|---|---|---|
| <kbd>←</kbd> <kbd>→</kbd> | Previous / next | <kbd>L</kbd> | Repeat |
| <kbd>Space</kbd> | Play / pause | <kbd>S</kbd> | Slower |
| <kbd>Enter</kbd> | Tick / untick | <kbd>V</kbd> | Record yourself |
| <kbd>E</kbd> | Edit | <kbd>C</kbd> | Compare |
| <kbd>H</kbd> | Hide the text | <kbd>A</kbd> | Hands-free |
| <kbd>K</kbd> | Check my words | | |

## Privacy

Your files, recordings and word lists stay on your computer. The app listens only on `127.0.0.1`, so other devices cannot reach it. It goes online only when you ask it to: to download a link, install a tool or fetch a model. Voice recordings are kept in memory and are gone when you close the page.

## Good to know

- Download only what you are allowed to, and keep decks made from other people's videos for yourself.
- The NLLB translation model is licensed for non-commercial use (CC-BY-NC).
- Developers and coding agents: [AGENTS.md](AGENTS.md) explains the code. There is no build step and there are no dependencies.
- Found a bug or have an idea? [Open an issue](https://github.com/mjbahonar/sub-studio/issues).

## License

[MIT](LICENSE)
