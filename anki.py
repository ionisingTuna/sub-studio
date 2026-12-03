"""Anki deck (.apkg) + stand-alone HTML deck builder - standard library only.

Writes a legacy "collection.anki2" package (schema 11), which every Anki version
(desktop, AnkiDroid, AnkiMobile) can import.
"""
from __future__ import annotations

import base64
import hashlib
import html
import json
import os
import random
import re
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path

import audio_tools
import exporter
import srt_parser
import text_tools

MODEL_ID = 1733200000732          # fixed, so every deck shares the same note type
MODEL_NAME = "Sub-Audio Sentence"
FIELDS = ["Sentence", "Audio", "Translation", "Number", "Source", "TextOnFront", "Footer", "FooterOnFront"]
AUDIO_EXTS = {".mp3", ".m4a", ".wav", ".ogg", ".oga", ".opus", ".flac", ".aac", ".wma", ".m4b", ".amr", ".aif", ".aiff"}
VIDEO_EXTS = {".mp4", ".m4v", ".webm", ".mkv", ".mka", ".mov", ".avi", ".3gp", ".flv", ".ts", ".wmv", ".mpg", ".mpeg"}
MEDIA_EXTS = AUDIO_EXTS | VIDEO_EXTS
TEXT_EXTS = (".txt", ".srt", ".vtt", ".ass", ".ssa", ".lrc")
CLEAN = {"html": True, "ass": True}

# ---------------------------------------------------------------- card design
FRONT = """<div class="sa">
  <div class="sa-head"><span class="sa-pill">{{Deck}}</span>{{#Number}}<span class="sa-num">#{{Number}}</span>{{/Number}}</div>
  <div class="sa-audio">{{Audio}}</div>
  {{#TextOnFront}}<div class="sa-sentence" dir="auto">{{Sentence}}</div>{{/TextOnFront}}
  {{^TextOnFront}}<div class="sa-hint">Listen &middot; recall the sentence</div>{{/TextOnFront}}
  {{#FooterOnFront}}<div class="sa-foot sa-foot-front" dir="auto">{{Footer}}</div>{{/FooterOnFront}}
</div>"""

BACK = """{{FrontSide}}
<div id="answer" class="sa sa-back">
  {{^TextOnFront}}<div class="sa-sentence" dir="auto">{{Sentence}}</div>{{/TextOnFront}}
  {{#Translation}}<div class="sa-trans" dir="auto">{{Translation}}</div>{{/Translation}}
  {{#Source}}<div class="sa-meta">{{Source}}</div>{{/Source}}
  {{^FooterOnFront}}{{#Footer}}<div class="sa-foot" dir="auto">{{Footer}}</div>{{/Footer}}{{/FooterOnFront}}
</div>"""

CSS = """.card {
  --bg: #f3f4f9; --panel: #ffffff; --text: #1a1e2c; --muted: #7c839a; --line: #e5e7ef;
  --accent: #5b5bf0; --accent2: #9a6bff; --soft: #efeffe; --shadow: 0 1px 2px rgba(20,25,50,.05), 0 12px 32px rgba(20,25,50,.08);
  margin: 0; padding: 28px 14px; min-height: 100vh; box-sizing: border-box;
  background: var(--bg); color: var(--text); text-align: center;
  font-family: -apple-system, "Segoe UI", Inter, Roboto, Vazirmatn, Tahoma, system-ui, sans-serif;
  font-size: 18px; line-height: 1.6; -webkit-font-smoothing: antialiased;
}
.card.nightMode, .card.night_mode, .nightMode .card, .night_mode .card {
  --bg: #111319; --panel: #1a1d27; --text: #eceef6; --muted: #8b92a8; --line: #2a2e3c;
  --accent: #8080ff; --accent2: #b28bff; --soft: #24274a; --shadow: 0 12px 32px rgba(0,0,0,.35);
}
.sa { max-width: 640px; margin: 0 auto; background: var(--panel); border: 1px solid var(--line);
  border-radius: 22px; padding: 22px 24px 26px; box-shadow: var(--shadow); }
.sa-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 10px; }
.sa-pill { font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--accent); background: var(--soft);
  padding: 4px 12px; border-radius: 999px; max-width: 75%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-num { font: 12px ui-monospace, Menlo, Consolas, monospace; color: var(--muted); }
.sa-audio { margin: 18px 0 8px; }
.sa-audio .replay-button, .sa-audio .replaybutton { display: inline-block; text-decoration: none; }
.sa-audio .replay-button svg, .sa-audio .replaybutton svg { width: 76px; height: 76px; border-radius: 50%;
  filter: drop-shadow(0 8px 18px rgba(91,91,240,.35)); transition: transform .15s ease; }
.sa-audio .replay-button:hover svg, .sa-audio .replaybutton:hover svg { transform: scale(1.06); }
.sa-audio .replay-button svg circle, .sa-audio .replaybutton svg circle { fill: var(--accent); stroke: none; }
.sa-audio .replay-button svg path, .sa-audio .replaybutton svg path { fill: #fff; stroke: none; }
.sa-hint { color: var(--muted); font-size: 14px; margin-top: 6px; }
.card:has(#answer) .sa-hint { display: none; }
.sa-sentence { font-size: 1.45em; font-weight: 600; line-height: 1.55; margin-top: 14px; unicode-bidi: plaintext; word-wrap: break-word; }
.sa:has(+ .sa-back) { border-bottom: 0; border-bottom-left-radius: 0; border-bottom-right-radius: 0; padding-bottom: 8px; }
.sa-back { margin-top: 0; border-top: 0; border-top-left-radius: 0; border-top-right-radius: 0; padding-top: 10px; }
.sa-back::before { content: ""; display: block; height: 4px; width: 56px; border-radius: 4px; margin: 0 auto 4px;
  background: linear-gradient(90deg, var(--accent), var(--accent2)); }
.sa-back:not(:has(> .sa-sentence, > .sa-trans, > .sa-meta, > .sa-foot)) { display: none; }
.sa-trans { color: var(--muted); font-size: 1.05em; margin-top: 12px; unicode-bidi: plaintext; }
.sa-meta { color: var(--muted); font-size: 12px; margin-top: 16px; opacity: .8; }
.sa-foot { margin-top: 18px; padding-top: 14px; border-top: 1px dashed var(--line); font-size: 13.5px; color: var(--muted); unicode-bidi: plaintext; }
.sa-foot a { color: var(--accent); text-decoration: none; font-weight: 600; border-bottom: 1px solid transparent; }
.sa-foot a:hover { border-bottom-color: var(--accent); }
@media (max-width: 480px) { .card { padding: 14px 8px; font-size: 16px; } .sa { padding: 18px 16px 22px; border-radius: 18px; } }
"""


def template_info() -> dict:
    return {"front": FRONT, "back": BACK, "css": CSS}


# ---------------------------------------------------------------- fixed text with links
_MD_LINK = re.compile(r"\[([^\]\n]+)\]\(((?:https?://|mailto:)[^)\s]+)\)")
_URL = re.compile(r"(?<![\"'=>])\b((?:https?://|www\.)[^\s<]+[^\s<.,;:!?)\]'\"])")


def linkify(text: str) -> str:
    """Plain text -> safe HTML. Supports [label](https://url) and bare URLs; new lines -> <br>."""
    if not (text or "").strip():
        return ""
    links = []

    def keep(label, url):
        links.append(f'<a href="{html.escape(url)}" target="_blank" rel="noopener">{label}</a>')
        return f"\x00{len(links) - 1}\x00"

    s = html.escape(text.strip(), quote=False)
    s = _MD_LINK.sub(lambda m: keep(m.group(1), html.unescape(m.group(2))), s)
    s = _URL.sub(lambda m: keep(m.group(1), html.unescape(m.group(1) if "://" in m.group(1) else "https://" + m.group(1))), s)
    s = re.sub(r"\x00(\d+)\x00", lambda m: links[int(m.group(1))], s)
    return s.replace("\r\n", "\n").replace("\n", "<br>")


# ---------------------------------------------------------------- collection
SCHEMA = """
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null,
  ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null,
  models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null,
  usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null,
  flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null,
  mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null,
  ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null,
  odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null,
  ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
"""


def _dconf():
    return {"1": {
        "id": 1, "name": "Default", "mod": 0, "usn": 0, "maxTaken": 60, "autoplay": True, "timer": 0,
        "replayq": True, "dyn": False,
        "new": {"bury": True, "delays": [1, 10], "initialFactor": 2500, "ints": [1, 4, 7], "order": 1, "perDay": 20, "separate": True},
        "lapse": {"delays": [10], "leechAction": 0, "leechFails": 8, "minInt": 1, "mult": 0},
        "rev": {"bury": True, "ease4": 1.3, "fuzz": 0.05, "ivlFct": 1, "maxIvl": 36500, "minSpace": 1, "perDay": 200},
    }}


def _deck(did, name, now, desc=""):
    return {"id": did, "name": name, "mod": now, "usn": -1, "lrnToday": [0, 0], "revToday": [0, 0],
            "newToday": [0, 0], "timeToday": [0, 0], "collapsed": False, "browserCollapsed": False,
            "desc": desc, "dyn": 0, "conf": 1, "extendNew": 0, "extendRev": 0}


def _model(did, now):
    return {
        "id": MODEL_ID, "name": MODEL_NAME, "type": 0, "mod": now, "usn": -1, "sortf": 0, "did": did,
        "tmpls": [{"name": "Listening", "ord": 0, "qfmt": FRONT, "afmt": BACK, "bqfmt": "", "bafmt": "",
                   "did": None, "bfont": "", "bsize": 0}],
        "flds": [{"name": n, "ord": i, "sticky": False, "rtl": False, "font": "Arial", "size": 20, "media": []}
                 for i, n in enumerate(FIELDS)],
        "css": CSS, "latexPre": "", "latexPost": "", "latexsvg": False,
        "req": [[0, "any", [1]]], "tags": [], "vers": [],
    }


def _csum(text: str) -> int:
    return int(hashlib.sha1(text.encode("utf-8")).hexdigest()[:8], 16)


def _guid(*parts) -> str:
    return hashlib.sha1("\x1f".join(map(str, parts)).encode("utf-8")).hexdigest()[:16]


def _field_html(text: str) -> str:
    """Join wrapped subtitle lines into one sentence; keep a break before dialogue dashes."""
    out = []
    for l in text_tools.clean_lines(text or "", CLEAN):
        if out and not re.match(r"[-–—]", l):
            out[-1] += " " + l
        else:
            out.append(l)
    return "<br>".join(html.escape(l, quote=False) for l in out)


def _strip(s: str) -> str:
    return re.sub(r"<[^>]+>", " ", s).strip()


def build_apkg(out_path: Path, deck_name: str, deck_id: int, notes: list, opts: dict) -> None:
    """notes (already in study order): [{sentence_html, audio(Path), media_name, number, source}]."""
    now = int(time.time())
    base_id = int(time.time() * 1000)
    footer = opts.get("footer_html", "")
    tags = [t for t in re.split(r"[\s,]+", opts.get("tags") or "") if t]
    tag_str = f" {' '.join(tags)} " if tags else ""

    with tempfile.TemporaryDirectory() as tmp:
        db_path = Path(tmp) / "collection.anki2"
        con = sqlite3.connect(db_path)
        con.executescript(SCHEMA)
        desc = footer or "Created with Subtitle Studio"
        decks = {"1": _deck(1, "Default", now), str(deck_id): _deck(deck_id, deck_name, now, desc)}
        con.execute("INSERT INTO col VALUES (1,?,?,?,11,0,0,0,?,?,?,?,?)", (
            now - now % 86400, now * 1000, now * 1000,
            json.dumps({"curDeck": deck_id, "curModel": str(MODEL_ID), "nextPos": len(notes) + 1, "sortType": "noteFld",
                        "sortBackwards": False, "activeDecks": [deck_id], "newSpread": 0, "collapseTime": 1200,
                        "estTimes": True, "dueCounts": True, "timeLim": 0, "addToCur": True}),
            json.dumps({str(MODEL_ID): _model(deck_id, now)}), json.dumps(decks), json.dumps(_dconf()), "{}"))

        for i, n in enumerate(notes):
            sentence = n["sentence_html"]
            flds = [sentence, f"[sound:{n['media_name']}]", "", str(n.get("number", "")),
                    html.escape(n.get("source", "") or ""), "1" if opts.get("text_on_front") else "",
                    footer, "1" if footer and opts.get("footer_on_front") else ""]
            nid = cid = base_id + i
            guid = _guid(deck_id, n.get("source", ""), n.get("number", ""), _strip(sentence))
            con.execute("INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        (nid, guid, MODEL_ID, now, -1, tag_str, "\x1f".join(flds), _strip(sentence),
                         _csum(_strip(sentence)), 0, ""))
            con.execute("INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (cid, nid, deck_id, 0, now, -1, 0, 0, i + 1, 0, 0, 0, 0, 0, 0, 0, 0, ""))
        con.commit()
        con.close()

        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_out = out_path.with_name(out_path.name + ".part")
        with zipfile.ZipFile(tmp_out, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(db_path, "collection.anki2")
            for i, n in enumerate(notes):
                z.write(n["audio"], str(i))
            z.writestr("media", json.dumps({str(i): n["media_name"] for i, n in enumerate(notes)}))
        os.replace(tmp_out, out_path)


# ---------------------------------------------------------------- stand-alone HTML deck
HTML_PAGE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root { --bg:#f3f4f9; --panel:#fff; --text:#1a1e2c; --muted:#7c839a; --line:#e5e7ef; --accent:#5b5bf0; --accent2:#9a6bff; --soft:#efeffe;
  --shadow:0 1px 2px rgba(20,25,50,.05),0 12px 32px rgba(20,25,50,.08); color-scheme: light; }
@media (prefers-color-scheme: dark) { :root:not([data-theme=light]) { --bg:#111319; --panel:#1a1d27; --text:#eceef6; --muted:#8b92a8; --line:#2a2e3c;
  --accent:#8080ff; --accent2:#b28bff; --soft:#24274a; --shadow:0 12px 32px rgba(0,0,0,.35); color-scheme: dark; } }
:root[data-theme=dark] { --bg:#111319; --panel:#1a1d27; --text:#eceef6; --muted:#8b92a8; --line:#2a2e3c;
  --accent:#8080ff; --accent2:#b28bff; --soft:#24274a; --shadow:0 12px 32px rgba(0,0,0,.35); color-scheme: dark; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:16px/1.6 -apple-system,"Segoe UI",Inter,Roboto,Vazirmatn,Tahoma,system-ui,sans-serif; -webkit-font-smoothing:antialiased; }
header { position:sticky; top:0; z-index:5; background:color-mix(in srgb, var(--bg) 86%, transparent); backdrop-filter:blur(10px);
  border-bottom:1px solid var(--line); padding:14px 20px; display:flex; gap:14px; align-items:center; flex-wrap:wrap; }
.logo { width:36px; height:36px; border-radius:11px; display:grid; place-items:center; color:#fff; font-weight:700;
  background:linear-gradient(135deg,var(--accent),var(--accent2)); }
h1 { margin:0; font-size:17px; } .sub { color:var(--muted); font-size:12.5px; }
.sp { flex:1; }
.seg { display:inline-flex; gap:3px; padding:3px; border:1px solid var(--line); border-radius:11px; background:var(--panel); }
.seg button, .btn { border:0; background:transparent; color:var(--muted); padding:6px 12px; border-radius:8px; font:inherit; font-size:13.5px; font-weight:600; cursor:pointer; }
.seg button.on { background:var(--soft); color:var(--accent); }
.btn { border:1px solid var(--line); background:var(--panel); color:var(--text); }
.btn:hover { border-color:var(--accent); }
main { max-width:980px; margin:0 auto; padding:26px 16px 60px; }
.deckfoot { max-width:680px; margin:0 auto 22px; text-align:center; color:var(--muted); font-size:14px; unicode-bidi:plaintext; }
a { color:var(--accent); text-decoration:none; font-weight:600; } a:hover { text-decoration:underline; }
.sa { max-width:640px; margin:0 auto; background:var(--panel); border:1px solid var(--line); border-radius:22px; padding:22px 24px 26px; box-shadow:var(--shadow); text-align:center; }
.head { display:flex; justify-content:space-between; align-items:center; gap:10px; }
.pill { font-size:12px; font-weight:600; color:var(--accent); background:var(--soft); padding:4px 12px; border-radius:999px; max-width:75%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.num { font:12px ui-monospace,Menlo,Consolas,monospace; color:var(--muted); }
.play { width:76px; height:76px; border-radius:50%; border:0; cursor:pointer; margin:18px auto 6px; display:grid; place-items:center;
  background:var(--accent); box-shadow:0 8px 22px color-mix(in srgb, var(--accent) 45%, transparent); transition:transform .15s; }
.play:hover { transform:scale(1.06); } .play svg { width:30px; height:30px; fill:#fff; margin-left:4px; }
.play.sm { width:42px; height:42px; margin:0; box-shadow:none; } .play.sm svg { width:16px; height:16px; margin-left:2px; }
.play.on svg { margin-left:0; }
.hint { color:var(--muted); font-size:14px; }
.sentence { font-size:1.55em; font-weight:600; line-height:1.55; margin-top:12px; unicode-bidi:plaintext; overflow-wrap:anywhere; }
.answer { border-top:0; }
.divider { height:4px; width:56px; border-radius:4px; margin:16px auto 4px; background:linear-gradient(90deg,var(--accent),var(--accent2)); }
.meta { color:var(--muted); font-size:12px; margin-top:14px; opacity:.85; }
.foot { margin-top:16px; padding-top:12px; border-top:1px dashed var(--line); font-size:13.5px; color:var(--muted); unicode-bidi:plaintext; }
.nav { display:flex; justify-content:center; align-items:center; gap:10px; margin:22px auto 0; max-width:640px; }
.nav .btn { padding:9px 18px; } .nav .primary { background:var(--accent); border-color:var(--accent); color:#fff; min-width:130px; }
.bar { height:5px; background:var(--line); border-radius:9px; overflow:hidden; max-width:640px; margin:0 auto 16px; }
.bar div { height:100%; background:linear-gradient(90deg,var(--accent),var(--accent2)); transition:width .2s; }
.pos { text-align:center; color:var(--muted); font-size:12.5px; margin-bottom:8px; }
.keys { text-align:center; color:var(--muted); font-size:12px; margin-top:12px; opacity:.8; }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:14px; }
.mini { background:var(--panel); border:1px solid var(--line); border-radius:18px; padding:14px 16px; box-shadow:var(--shadow); display:flex; gap:12px; align-items:flex-start; }
.mini .t { flex:1; min-width:0; font-weight:600; unicode-bidi:plaintext; overflow-wrap:anywhere; }
.mini .m { color:var(--muted); font-size:11.5px; margin-top:4px; font-weight:400; }
.veil .mini .t > span { filter:blur(7px); cursor:pointer; transition:filter .2s; user-select:none; }
.veil .mini .t > span.show { filter:none; user-select:text; }
.hidden { display:none !important; }
@media (max-width:560px) { header { padding:12px; } .sa { padding:18px 16px 22px; } body { font-size:15px; } }
</style></head>
<body>
<header>
  <div class="logo">A</div>
  <div><h1 id="title"></h1><div class="sub" id="count"></div></div>
  <div class="sp"></div>
  <div class="seg" id="view"><button data-v="study" class="on">Study</button><button data-v="all">All cards</button></div>
  <button class="btn" id="speed" title="Playback speed">1&times;</button>
  <button class="btn" id="shuffle" title="Shuffle the cards">Shuffle</button>
  <button class="btn" id="hide" title="Hide / show the sentences in the list">Hide text</button>
  <button class="btn" id="theme" title="Theme: auto / light / dark">Auto</button>
</header>
<main>
  <div class="deckfoot" id="deckfoot"></div>
  <section id="study">
    <div class="pos" id="pos"></div>
    <div class="bar"><div id="prog"></div></div>
    <div class="sa" id="card">
      <div class="head"><span class="pill" id="pill"></span><span class="num" id="num"></span></div>
      <button class="play" id="bigplay" title="Play (P)"></button>
      <div class="hint" id="hint">Listen &middot; recall the sentence</div>
      <div id="ans">
        <div class="divider"></div>
        <div class="sentence" dir="auto" id="sent"></div>
        <div class="meta" id="meta"></div>
      </div>
      <div class="foot hidden" dir="auto" id="cfoot"></div>
    </div>
    <div class="nav">
      <button class="btn" id="prev">&larr; Prev</button>
      <button class="btn primary" id="flip">Show answer</button>
      <button class="btn" id="next">Next &rarr;</button>
    </div>
    <div class="keys">Space: show / next &middot; &larr; &rarr;: move &middot; P / R: play again &middot; S: speed</div>
  </section>
  <section id="all" class="hidden"><div class="grid" id="grid"></div></section>
</main>
<script>
const DECK = __DATA__;
const $ = (s) => document.querySelector(s);
const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
const audio = new Audio();
let order = DECK.cards.map((_, i) => i), cur = 0, shown = false, playing = -1;
document.title = DECK.name; $('#title').textContent = DECK.name; $('#pill').textContent = DECK.name;
$('#count').textContent = DECK.cards.length + ' cards';
$('#deckfoot').innerHTML = DECK.footer; $('#deckfoot').classList.add('hidden');
if (DECK.footer && DECK.footerOnCard) { $('#cfoot').innerHTML = DECK.footer; $('#cfoot').classList.remove('hidden'); }

function setIcons() {
  $('#bigplay').innerHTML = playing === order[cur] && !audio.paused ? PAUSE : PLAY;
  document.querySelectorAll('.mini .play').forEach(b => { const on = +b.dataset.i === playing && !audio.paused; b.innerHTML = on ? PAUSE : PLAY; b.classList.toggle('on', on); });
}
function play(i) {
  if (playing === i && !audio.paused) { audio.pause(); return; }
  if (playing !== i) { audio.src = DECK.cards[i].a; playing = i; }
  audio.currentTime = 0; audio.play().catch(() => {});
}
['play', 'pause', 'ended'].forEach(e => audio.addEventListener(e, setIcons));
function render() {
  const c = DECK.cards[order[cur]];
  $('#num').textContent = '#' + c.n; $('#sent').innerHTML = c.s; $('#meta').textContent = c.src;
  $('#pos').textContent = (cur + 1) + ' / ' + order.length;
  $('#prog').style.width = ((cur + 1) / order.length * 100) + '%';
  const open = shown || DECK.textOnFront;
  $('#ans').classList.toggle('hidden', !open); $('#hint').classList.toggle('hidden', open);
  $('#flip').textContent = open ? 'Next card' : 'Show answer';
  setIcons();
}
function go(d) { cur = (cur + d + order.length) % order.length; shown = false; render(); save(); play(order[cur]); }
const KEY = 'sa-pos:' + DECK.name + ':' + DECK.cards.length;
function save() { try { localStorage.setItem(KEY, JSON.stringify({ order, cur })); } catch (e) {} }
try {
  const st = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (st && st.order && st.order.length === order.length) { order = st.order; cur = Math.min(st.cur || 0, order.length - 1); }
} catch (e) {}
const SPEEDS = [0.75, 1, 1.25];
let speed = 1;
function setSpeed(v) { speed = v; audio.playbackRate = v; audio.defaultPlaybackRate = v; $('#speed').innerHTML = v + '&times;'; }
$('#speed').onclick = () => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
audio.addEventListener('play', () => { audio.playbackRate = speed; });
function flip() { if (shown || DECK.textOnFront) go(1); else { shown = true; render(); } }
function renderGrid() {
  const g = $('#grid'); g.innerHTML = '';
  order.forEach(i => {
    const c = DECK.cards[i], el = document.createElement('div');
    el.className = 'mini';
    el.innerHTML = '<button class="play sm" title="Play"></button><div class="t" dir="auto"><span></span><div class="m"></div></div>';
    el.querySelector('span').innerHTML = c.s;
    el.querySelector('span').onclick = (e) => e.currentTarget.classList.toggle('show');
    el.querySelector('.m').textContent = '#' + c.n + (c.src ? ' · ' + c.src : '');
    const b = el.querySelector('.play'); b.dataset.i = i; b.onclick = () => play(i);
    g.appendChild(el);
  });
  setIcons();
}
$('#bigplay').onclick = () => play(order[cur]);
$('#prev').onclick = () => go(-1); $('#next').onclick = () => go(1); $('#flip').onclick = flip;
document.querySelectorAll('#view button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#view button').forEach(x => x.classList.toggle('on', x === b));
  $('#study').classList.toggle('hidden', b.dataset.v !== 'study'); $('#all').classList.toggle('hidden', b.dataset.v !== 'all');
  $('#deckfoot').classList.toggle('hidden', b.dataset.v === 'study' || !DECK.footer);
});
$('#shuffle').onclick = () => {
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  cur = 0; shown = false; render(); renderGrid(); save();
};
$('#hide').onclick = () => { const on = document.body.classList.toggle('veil'); $('#hide').textContent = on ? 'Show text' : 'Hide text'; };
const THEMES = ['auto', 'light', 'dark'];
function setTheme(t) {
  if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = t;
  $('#theme').textContent = t[0].toUpperCase() + t.slice(1);
  try { localStorage.setItem('sa-theme', t); } catch (e) {}
}
$('#theme').onclick = () => setTheme(THEMES[(THEMES.indexOf($('#theme').textContent.toLowerCase()) + 1) % 3]);
try { setTheme(localStorage.getItem('sa-theme') || 'auto'); } catch (e) { setTheme('auto'); }
document.addEventListener('keydown', (e) => {
  if (e.target.closest('button') && e.key === ' ') e.preventDefault();
  if ($('#study').classList.contains('hidden')) return;
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); }
  else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1);
  else if (e.key.toLowerCase() === 'p' || e.key.toLowerCase() === 'r') { if (playing === order[cur] && !audio.paused) audio.currentTime = 0; else play(order[cur]); }
  else if (e.key.toLowerCase() === 's') $('#speed').click();
});
render(); renderGrid();
</script>
</body></html>
"""

MIME = {".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac"}


def build_html(out_path: Path, deck_name: str, notes: list, opts: dict) -> None:
    cards = []
    for n in notes:
        mime = MIME.get(Path(n["media_name"]).suffix.lower(), "audio/mpeg")
        data = base64.b64encode(Path(n["audio"]).read_bytes()).decode("ascii")
        cards.append({"n": n.get("number", ""), "s": n["sentence_html"], "src": n.get("source", ""),
                      "a": f"data:{mime};base64,{data}"})
    payload = {"name": deck_name, "footer": opts.get("footer_html", ""), "footerOnCard": True,
               "textOnFront": bool(opts.get("text_on_front")), "cards": cards}
    data_js = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    page = HTML_PAGE.replace("__TITLE__", html.escape(deck_name)).replace("__DATA__", data_js)
    tmp_out = out_path.with_name(out_path.name + ".part")
    tmp_out.write_text(page, encoding="utf-8")
    os.replace(tmp_out, out_path)


# ---------------------------------------------------------------- saved clips folder
def _natural(s: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


_TIMING = re.compile(r"^\s*(\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3}\s*-->")


def read_sentence(p: Path) -> str:
    """Text of a .txt / .srt / .vtt / .ass / .ssa / .lrc file, without timings or styling."""
    raw = srt_parser.read_text(str(p)).replace("\r\n", "\n").replace("\r", "\n").lstrip("﻿")
    ext = p.suffix.lower()
    if ext == ".srt":
        cues = srt_parser.parse_srt(raw)
        if cues:
            return "\n".join(c.text for c in cues)
    if ext in (".srt", ".vtt"):
        out, skip = [], False
        for block in re.split(r"\n\s*\n", raw.strip()):
            lines = block.split("\n")
            if lines[0].startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
                continue
            for i, l in enumerate(lines):
                if _TIMING.match(l):
                    out.extend(x for x in lines[i + 1:] if x.strip())
                    break
        lines = [re.sub(r"<[^>]+>", "", l).strip() for l in out]
        dedup = [l for i, l in enumerate(lines) if l and (i == 0 or l != lines[i - 1])]
        return "\n".join(dedup)
    if ext in (".ass", ".ssa"):
        out = []
        for l in raw.split("\n"):
            if l.startswith("Dialogue:"):
                text = l.split(",", 9)[-1]
                out.append(re.sub(r"\{[^}]*\}", "", text).replace("\\N", "\n").replace("\\n", "\n").strip())
        return "\n".join(x for x in out if x)
    if ext == ".lrc":
        lines = [re.sub(r"\[[^\]]*\]", "", l).strip() for l in raw.split("\n")]
        return "\n".join(l for l in lines if l)
    return raw.strip()


def _match_text(stem: str, by_lower: dict):
    """Exact 'name.txt' first, then yt-dlp style 'name.en.vtt'."""
    s = stem.lower()
    for e in TEXT_EXTS:
        if s + e in by_lower:
            return by_lower[s + e]
    for name, p in sorted(by_lower.items()):
        if name.startswith(s + ".") and name.endswith(TEXT_EXTS) and "." not in name[len(s) + 1:name.rfind(".")]:
            return p
    return None


def scan_folder(folder: str) -> list:
    d = Path(folder)
    if not d.is_dir():
        raise ValueError("Folder not found.")
    files = [p for p in d.iterdir() if p.is_file()]
    by_lower = {p.name.lower(): p for p in files if p.suffix.lower() in TEXT_EXTS}
    items = []
    for p in sorted(files, key=lambda x: _natural(x.name)):
        if p.suffix.lower() not in MEDIA_EXTS:
            continue
        text_file = _match_text(p.stem, by_lower)
        sentence = ""
        if text_file:
            try:
                sentence = read_sentence(text_file)
            except Exception:
                sentence = ""
        items.append({"audio": str(p), "name": p.name, "sentence": sentence,
                      "text_file": text_file.name if text_file else ""})
    return items


# ---------------------------------------------------------------- saved decks (name + id + settings)
DECKS_FILE = Path(__file__).resolve().parent / "decks.json"
DECK_KEYS = ("name", "id", "order", "tags", "text_on_front", "footer", "footer_on_front", "make_apkg", "make_html")
_decks_lock = threading.Lock()


def load_decks() -> list:
    try:
        data = json.loads(DECKS_FILE.read_text(encoding="utf-8"))
        return [d for d in data if isinstance(d, dict) and d.get("id") and d.get("name")]
    except (OSError, ValueError):
        return []


def _save_decks(decks: list) -> None:
    tmp = DECKS_FILE.with_name(DECKS_FILE.name + ".part")
    tmp.write_text(json.dumps(decks, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, DECKS_FILE)


def remember_deck(entry: dict, cards: int = 0) -> None:
    with _decks_lock:
        decks = [d for d in load_decks() if int(d["id"]) != int(entry["id"])]
        old = next((d for d in load_decks() if int(d["id"]) == int(entry["id"])), {})
        new = {k: entry.get(k) for k in DECK_KEYS}
        new["builds"] = int(old.get("builds", 0)) + 1
        new["cards"] = cards or old.get("cards", 0)
        new["last_used"] = time.strftime("%Y-%m-%d %H:%M")
        _save_decks([new] + decks)


def forget_deck(deck_id: int) -> None:
    with _decks_lock:
        _save_decks([d for d in load_decks() if int(d["id"]) != int(deck_id)])


# ---------------------------------------------------------------- jobs
def start(params: dict) -> str:
    job_id = uuid.uuid4().hex
    job = {"done": 0, "total": 0, "errors": [], "files": [], "finished": False, "output": "", "html": ""}
    exporter.JOBS[job_id] = job
    threading.Thread(target=_run, args=(job, params), daemon=True).start()
    return job_id


def _run(job: dict, p: dict) -> None:
    try:
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            notes = _collect_from_app(job, p, tmp) if p["source"] == "app" else _collect_from_folder(job, p, tmp)
            if not notes:
                raise RuntimeError("No cards to export.")
            if p["order"] == "random":
                random.shuffle(notes)
            used = set()
            for i, n in enumerate(notes):
                src = Path(n["audio"])
                name = re.sub(r"_+", "_", re.sub(r"[^\w.\-]+", "_", f"sa{p['deck_id']}_{src.stem}", flags=re.ASCII))[:120] + src.suffix.lower()
                if name in used:
                    name = f"{Path(name).stem}_{i}{src.suffix.lower()}"
                used.add(name)
                n["media_name"] = name
                n["sentence_html"] = _field_html(n["sentence"])
            opts = {"footer_html": linkify(p.get("footer", "")), "footer_on_front": p.get("footer_on_front"),
                    "text_on_front": p["text_on_front"], "tags": p["tags"]}
            out = Path(p["out_path"])
            if p.get("make_apkg", True):
                build_apkg(out, p["deck_name"], p["deck_id"], notes, opts)
                job["output"] = str(out)
            if p.get("make_html"):
                html_path = out.with_suffix(".html")
                build_html(html_path, p["deck_name"], notes, opts)
                job["html"] = str(html_path)
            job["files"] = [n["media_name"] for n in notes]
            job["done"] = job["total"]
            try:
                remember_deck({**p, "name": p["deck_name"], "id": p["deck_id"]}, len(notes))
            except OSError as e:
                job["errors"].append(f"Could not save the deck to the list: {e}")
    except Exception as e:
        job["errors"].append(str(e))
    finally:
        job["finished"] = True


def _collect_from_app(job, p, tmp: Path) -> list:
    cues = srt_parser.parse_srt(srt_parser.read_text(p["srt_path"]))
    by_id = {c.id: c for c in cues}
    chosen = [by_id[i] for i in sorted(p["ids"]) if i in by_id]
    source = Path(p["audio_path"]).stem
    job["total"] = len(chosen) + 1
    notes = []
    for seq, c in enumerate(chosen, 1):
        try:
            if not text_tools.clean_lines(c.text, CLEAN):
                raise RuntimeError("empty subtitle text")
            dst = tmp / f"{source}_{c.index:05d}.mp3"
            audio_tools.cut(p["audio_path"], max(0, c.start - p["pre_ms"]), c.end + p["post_ms"], dst, ".mp3")
            notes.append({"sentence": c.text, "audio": dst, "number": c.index,
                          "source": f"{source} · {srt_parser.fmt_ts(c.start)[:8]}"})
        except Exception as e:
            job["errors"].append(f"#{c.index}: {e}")
        job["done"] = seq
    return notes


def _collect_from_folder(job, p, tmp: Path) -> list:
    items = scan_folder(p["folder"])
    wanted = p.get("files")
    if wanted is not None:
        wanted = set(wanted)
        items = [it for it in items if it["name"] in wanted]
    skip_empty = p.get("skip_no_text", True)
    folder_name = Path(p["folder"]).name
    has_ff = audio_tools.find_ffmpeg() is not None
    job["total"] = len(items) + 1
    notes = []
    for seq, it in enumerate(items, 1):
        try:
            sentence = it["sentence"] or ("" if skip_empty else Path(it["name"]).stem)
            if not sentence:
                raise RuntimeError("no matching text file - skipped")
            audio = Path(it["audio"])
            if audio.suffix.lower() != ".mp3":
                # Anki on phones only plays common audio formats: turn video / other audio into MP3
                if not has_ff:
                    if audio.suffix.lower() in VIDEO_EXTS:
                        raise RuntimeError("ffmpeg is needed to take the audio out of this video file")
                else:
                    dst = tmp / f"{seq:05d}_{re.sub(r'[^\w.-]+', '_', audio.stem)[:80]}.mp3"
                    audio_tools.to_mp3(str(audio), dst)
                    audio = dst
            notes.append({"sentence": sentence, "audio": audio, "number": len(notes) + 1,
                          "source": f"{folder_name} · {Path(it['name']).stem}"})
        except Exception as e:
            job["errors"].append(f"{it['name']}: {e}")
        job["done"] = seq
    return notes
