"""Word lookups in the Lexin dictionaries saved by Anki Card Generator (Meaning-Ankidroid).
Ported from sentence-lab (sentence_lab/dictionary.py); keep the two in step.

Read only, standard library only. The folder holds SQLite files (*.sqlite3) with Lexin entries
(tables `entries`, `entry_forms`, `entry_media`, `assets`; see that project's docs/database.md).
Every file is opened with ?mode=ro and PRAGMA query_only, for one request at a time, so Anki Card
Generator can keep writing to it. Nothing is ever looked up online and nothing is written there.

An entry is stored as card HTML; `parse_entry` turns it into plain data: headword, word class,
English and Persian meaning, explanation, examples, expressions, inflection tables (with the
recorded pronunciation of each form).
"""
import collections
import html
import re
import sqlite3
import threading
import time
import unicodedata
import zlib
from contextlib import contextmanager
from html.parser import HTMLParser
from pathlib import Path

import settings


class ApiError(Exception):
    """Lookup failure; server.py turns it into a JSON error."""
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code, self.msg = code, msg


PROJECT_ROOT = Path(__file__).resolve().parent

GUESS = PROJECT_ROOT.parent / "Meaning-Ankidroid" / "Cache"   # Anki Card Generator next to this project
VARIANTS = ("bokmal", "bokmal-persian")
WORD_RE = re.compile(r"[^\W\d_]+(?:[-'’][^\W\d_]+)*")

CLASS_EN = {"substantiv": "noun", "verb": "verb", "adjektiv": "adjective", "adverb": "adverb",
            "preposisjon": "preposition", "determinativ": "determiner", "kvantor": "quantifier",
            "demonstrativ": "demonstrative", "possessiv": "possessive", "subjunksjon": "subjunction",
            "konjunksjon": "conjunction", "interjeksjon": "interjection", "pronomen": "pronoun",
            "personlig": "personal", "spørrepronomen": "question pronoun", "relativt": "relative",
            "resiprokt": "reciprocal", "refleksivt": "reflexive", "navn": "name", "forkortelse": "abbreviation",
            "symbol": "symbol", "infinitivsmerke": "infinitive marker", "tallord": "numeral"}
ARTICLES = {"hankjønn": "en", "hunkjønn": "ei", "intetkjønn": "et"}
GRAMMAR_EN = {"entall": "singular", "flertall": "plural", "ubestemt form": "indefinite", "bestemt form": "definite",
              "infinitiv": "infinitive", "presens": "present", "preteritum": "past", "presens perfektum": "present perfect",
              "imperativ": "imperative", "perfektum partisipp": "past participle", "presens partisipp": "present participle",
              "hankjønn/hunkjønn": "masculine/feminine", "hankjønn": "masculine", "hunkjønn": "feminine",
              "intetkjønn": "neuter", "positiv": "positive", "komparativ": "comparative", "superlativ": "superlative",
              "gradbøyning": "comparison"}
LABEL_LANG = {"bokmål": "nb", "engelsk": "en", "persisk": "fa"}


def normalize(text):
    return " ".join(unicodedata.normalize("NFC", text or "").replace("|", "").split()).casefold()


def words(text):
    """The words of a sentence, in order (letters, inner hyphens and apostrophes)."""
    return WORD_RE.findall(unicodedata.normalize("NFC", text or ""))


def _clean(s):
    return " ".join((s or "").split())


# ---------------------------------------------------------------- where the dictionaries are
def folder():
    f = settings.get("dict_folder")
    if f:
        return Path(f)
    return GUESS if GUESS.is_dir() else None


@contextmanager
def _open(path):
    try:
        con = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=2, check_same_thread=False)
    except sqlite3.Error as e:
        raise ApiError(503, "The dictionary file could not be opened: %s" % e)
    try:
        con.execute("PRAGMA query_only=1")
        yield con
    except sqlite3.OperationalError as e:
        if "locked" in str(e) or "busy" in str(e):
            raise ApiError(503, "The dictionary is busy (Anki Card Generator is saving). Try again in a moment.")
        raise
    finally:
        con.close()


_FILES = {"key": None, "at": 0.0, "files": [], "skipped": []}
_FLOCK = threading.Lock()


def _scan(f):
    """(usable files, [(name, reason)]) of a folder."""
    ok, skipped = [], []
    for p in sorted(f.glob("*.sqlite3")):
        if ".before-" in p.name:
            continue
        try:
            with _open(p) as db:
                tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if not {"entries", "entry_forms"} <= tables:
                    skipped.append((p.name, "no Lexin entries"))
                elif not db.execute("SELECT 1 FROM entries WHERE variant IN ('bokmal','bokmal-persian') LIMIT 1").fetchone():
                    skipped.append((p.name, "no Norwegian (Bokmål) entries"))
                else:
                    ok.append(p)
        except (ApiError, sqlite3.Error) as e:
            skipped.append((p.name, str(e)))
    return ok, skipped


def files():
    """Usable dictionary files (cached for 60 seconds)."""
    f = folder()
    if not f or not f.is_dir():
        return []
    with _FLOCK:
        key = str(f)
        if _FILES["key"] != key or time.time() - _FILES["at"] > 60:
            _FILES["files"], _FILES["skipped"] = _scan(f)
            _FILES["key"], _FILES["at"] = key, time.time()
        return list(_FILES["files"])


def status():
    f = folder()
    fs = files()
    info = {"folder": str(f) if f else "", "configured": bool(settings.get("dict_folder")), "guess": str(GUESS),
            "exists": bool(f and f.is_dir()), "files": [], "skipped": [{"name": n, "why": w} for n, w in _FILES["skipped"]]}
    for p in fs:
        try:
            with _open(p) as db:
                n = db.execute("SELECT COUNT(DISTINCT headword_key) FROM entries WHERE variant='bokmal'").fetchone()[0]
                fa = db.execute("SELECT 1 FROM entries WHERE variant='bokmal-persian' LIMIT 1").fetchone() is not None
            info["files"].append({"name": p.name, "words": n, "persian": fa, "size": p.stat().st_size})
        except ApiError as e:
            info["files"].append({"name": p.name, "words": None, "error": e.msg})
    info["ok"] = bool(info["files"])
    return info


def set_folder(path):
    path = (path or "").strip().strip('"')
    if not path:
        settings.put("dict_folder", "")
    else:
        p = Path(path).expanduser()
        if p.is_file():
            p = p.parent
        if not p.is_dir():
            raise ApiError(400, "That folder does not exist.")
        ok, skipped = _scan(p)
        if not ok:
            raise ApiError(400, "No dictionary with Norwegian entries was found in that folder. "
                                "Choose the Cache folder of Anki Card Generator.")
        settings.put("dict_folder", str(p.resolve()))
    with _FLOCK:
        _FILES["key"] = None
    return status()


def _need_files():
    fs = files()
    if not fs:
        raise ApiError(409, "No dictionary is connected. Choose the dictionary folder in Settings (the gear at the top).")
    return fs


# ---------------------------------------------------------------- entry HTML -> data
VOID = {"br", "hr", "img", "input", "meta", "link", "wbr", "source", "col"}


class _EntryParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []                     # (tag, role, emitted into table html)
        self.on = collections.Counter()
        self.rows = []                      # (lang, kind, text)
        self.kind, self.dt_lang = "", ""
        self.head = self.pron = ""
        self.dt = self.dd = self.tbl = None
        self.tables = []

    def handle_starttag(self, tag, attrs):
        a = {k: v or "" for k, v in attrs}
        cls = a.get("class", "")
        role, emit = None, False
        if self.on["skip"]:
            pass
        elif tag in ("button", "script", "style", "svg"):
            role = "skip"
        elif self.on["table"]:
            role, emit = self._table_tag(tag, a)
        else:
            if tag in ("span", "div", "b", "i", "em", "strong", "br", "p"):    # keep words in separate spans apart
                if self.on["dd"]:
                    self.dd["text"] += " "
                if self.on["dt"] and not self.on["kind"]:
                    self.dt["text"] += " "
            role, emit = self._block_tag(tag, a, cls)
        if tag in VOID:
            return
        self.stack.append((tag, role, emit))
        if role:
            self.on[role] += 1

    def _block_tag(self, tag, a, cls):
        role = None
        if tag in ("button", "script", "style", "svg"):
            role = "skip"
        if tag == "table" and "inflection-table" in cls:
            role = "table"
            self.tbl = {"html": ["<table>"], "rows": [], "row": None, "cell": None}
        elif tag == "dt":
            role, self.dt = "dt", {"text": "", "kind": ""}
        elif tag == "dd":
            role, self.dd = "dd", {"lang": a.get("lang", ""), "text": ""}
        elif tag == "span" and "grunnform" in cls.split():
            role = "head"
        elif tag == "span" and "pronunciation" in cls.split() and not self.on["pron"]:
            role = "pron"
        elif tag == "span" and "nor-text-new" in cls and self.on["dt"]:
            role = "kind"
        return role, False

    def _table_tag(self, tag, a):
        t = self.tbl
        if tag == "tr":
            t["row"] = []
            t["rows"].append(t["row"])
            t["html"].append("<tr>")
            return None, True
        if tag in ("td", "th"):
            def span(k):
                try:
                    return max(1, min(20, int(a.get(k) or 1)))
                except ValueError:
                    return 1
            cell = {"th": tag == "th", "text": "", "colspan": span("colspan"), "rowspan": span("rowspan"), "snd": ""}
            if t["row"] is None:
                t["row"] = []
                t["rows"].append(t["row"])
            t["row"].append(cell)
            t["cell"] = cell
            t["html"].append("<%s%s>" % (tag, "".join(' %s="%d"' % (k, cell[k]) for k in ("colspan", "rowspan") if cell[k] > 1)))
            return None, True
        if tag in ("thead", "tbody", "em", "b"):
            t["html"].append("<%s>" % tag)
            return None, True
        if tag == "audio":
            src = a.get("src", "")
            if src:
                if t["cell"] is not None and not t["cell"]["snd"]:
                    t["cell"]["snd"] = src
                t["html"].append('<button type="button" class="wd-say" data-snd="%s" aria-label="Play"></button>' % html.escape(src))
            return "skip", False
        return None, False

    def handle_endtag(self, tag):
        if tag in VOID or not any(f[0] == tag for f in self.stack):
            return
        while self.stack:
            t, role, emit = self.stack.pop()
            if emit and self.tbl is not None:
                self.tbl["html"].append("</%s>" % t)
                if t in ("td", "th"):
                    self.tbl["cell"] = None
            if role:
                self.on[role] -= 1
                self._close(role)
            if t == tag:
                break

    def handle_data(self, d):
        if self.on["skip"]:
            return
        if self.on["table"]:
            self.tbl["html"].append(html.escape(d, quote=False))
            if self.tbl["cell"] is not None:
                self.tbl["cell"]["text"] += d
            return
        if self.on["head"]:
            self.head += d
        if self.on["pron"]:
            self.pron += d
        if self.on["kind"]:
            self.dt["kind"] += d
        elif self.on["dt"]:
            self.dt["text"] += d
        if self.on["dd"]:
            self.dd["text"] += d

    def _close(self, role):
        if role == "dt":
            label = self.dt["text"].split()
            self.dt_lang = LABEL_LANG.get(label[0].lower(), "") if label else ""
            if self.dt["kind"].strip():
                self.kind = self.dt["kind"].strip()
        elif role == "dd":
            lang = self.dd["lang"] or self.dt_lang
            lang = {"nb": "nb", "no": "nb", "en": "en", "fa": "fa"}.get(lang, lang)
            self.rows.append((lang, self.kind, _clean(self.dd["text"])))
        elif role == "table":
            self.tbl["html"].append("</table>")
            self.tables.append({"html": "".join(self.tbl["html"]), "forms": _labels(self.tbl["rows"])})
            self.tbl = None


def _labels(rows):
    """Every data cell of an inflection table with the headers above it: [{text, label, snd}]."""
    grid = {}
    for r, row in enumerate(rows):
        c = 0
        for cell in row:
            while (r, c) in grid:
                c += 1
            cell["r"], cell["c"] = r, c
            for dr in range(cell["rowspan"]):
                for dc in range(cell["colspan"]):
                    grid[(r + dr, c + dc)] = cell
            c += cell["colspan"]
    out = []
    for row in rows:
        for cell in row:
            if cell["th"]:
                continue
            heads = []
            for col in range(cell["c"], cell["c"] + cell["colspan"]):
                for rr in range(cell["r"]):
                    h = grid.get((rr, col))
                    t = _clean(h["text"]) if h and h["th"] else ""
                    if t and t not in heads:
                        heads.append(t)
            text = _clean(cell["text"])
            if text:
                out.append({"text": text, "label": " ".join(heads),
                            "label_en": " ".join(GRAMMAR_EN.get(h, h) for h in heads), "snd": cell["snd"]})
    return out


def form_word(cell_text):
    """'et hus' -> 'hus', 'har gått' -> 'gått', 'gå!' -> 'gå'."""
    w = words(cell_text)
    return normalize(w[-1]) if w else ""


def class_info(cls):
    """('substantiv hankjønn eller hunkjønn') -> ('noun', 'en/ei')."""
    ws = cls.replace(",", " ").split()
    arts = [ARTICLES[w] for w in ws if w in ARTICLES]
    names = [CLASS_EN.get(w, w) for w in ws if w not in ARTICLES and w != "eller"]
    return " ".join(names), "/".join(dict.fromkeys(arts))


def parse_entry(markup):
    p = _EntryParser()
    p.feed(markup)
    p.close()
    e = {"headword": _clean(p.head), "pron": _clean(p.pron), "cls": "", "cls_t": {}, "gloss": {}, "items": [],
         "tables": [t["html"] for t in p.tables], "forms": [f for t in p.tables for f in t["forms"]]}
    item = None
    for lang, kind, text in p.rows:
        if not text:
            continue
        if kind == "oppslagsord":
            if lang != "nb":
                e["gloss"].setdefault(lang, text)
        elif kind == "ordklasse":
            if lang == "nb":
                e["cls"] = e["cls"] or text
            else:
                e["cls_t"].setdefault(lang, text)
        elif lang == "nb":
            item = {"kind": kind, "nb": text}
            e["items"].append(item)
        elif item is not None and lang not in item:
            item[lang] = text
        else:
            item = {"kind": kind, lang: text}
            e["items"].append(item)
    e["cls_en"], e["article"] = class_info(e["cls"])
    return e


# ---------------------------------------------------------------- lookups
_CACHE = collections.OrderedDict()      # entry id -> parsed entry
_CLOCK = threading.Lock()
CACHE_SIZE = 8000


def _entry(db, eid):
    with _CLOCK:
        if eid in _CACHE:
            _CACHE.move_to_end(eid)
            return _CACHE[eid]
    row = db.execute("SELECT html FROM entries WHERE id=?", (eid,)).fetchone()
    e = parse_entry(zlib.decompress(row[0]).decode("utf-8", "replace")) if row else None
    with _CLOCK:
        _CACHE[eid] = e
        while len(_CACHE) > CACHE_SIZE:
            _CACHE.popitem(last=False)
    return e


def _find(db, forms):
    """form -> [(entry id, variant, headword, headword_key, lexin_id)] of one file."""
    out, forms = {}, list(dict.fromkeys(forms))
    for i in range(0, len(forms), 400):
        chunk = forms[i:i + 400]
        q = ("SELECT f.form, e.id, e.variant, e.headword, e.headword_key, e.lexin_id, e.rowid FROM entry_forms f "
             "JOIN entries e ON e.id=f.entry_id WHERE f.form IN (%s) AND e.variant IN ('bokmal','bokmal-persian')"
             % ",".join("?" * len(chunk)))
        for r in db.execute(q, chunk):
            out.setdefault(r[0], []).append(r[1:])
    return out


def _nb_texts(e):
    return {(i["kind"], i.get("nb")) for i in e["items"] if i.get("nb")}


def _gloss_en(e):
    """The English meaning; without one (some words live only in expressions) the English explanation or expression."""
    if e["gloss"].get("en"):
        return e["gloss"]["en"]
    for kind in ("forklaring", "tilleggsforklaring", "uttrykk", "sammensetning", "eksempel"):
        for i in e["items"]:
            if i["kind"] == kind and i.get("en"):
                return i["en"] if kind.endswith("forklaring") or not i.get("nb") else "%s: %s" % (i["nb"], i["en"])
    return ""


def _lemma(db, fname, key, hits, form=None, first_only=False):
    """One headword with all its meanings (English entries, Persian added from the matching Persian entry).
    first_only: only the main meaning (enough for word lists, much faster)."""
    en = [h for h in hits if h[1] == "bokmal"]
    fa = [h for h in hits if h[1] == "bokmal-persian"]
    n = len(en or fa)
    primary = (en or fa)[:3] if first_only else (en or fa)
    if first_only and en:
        fa = [h for h in fa if h[4] == en[0][4]][:3]
    fa_parsed = [(h, _entry(db, h[0])) for h in fa] if en else []
    meanings, tables, ids, sigs = [], [], [], set()
    for h in primary:
        e = _entry(db, h[0])
        if not e:
            continue
        sig = (e["cls"], e["gloss"].get("en", ""), e["gloss"].get("fa", ""), tuple(sorted(_nb_texts(e))))
        if sig in sigs:
            continue                                # the same meaning saved twice
        sigs.add(sig)
        ids.append(h[0])
        m = {"id": h[0], "cls": e["cls"], "cls_en": e["cls_en"], "article": e["article"], "pron": e["pron"],
             "gloss_en": _gloss_en(e), "gloss_fa": e["gloss"].get("fa", ""),
             "cls_fa": e["cls_t"].get("fa", ""), "items": [dict(i) for i in e["items"]], "table": None, "forms": e["forms"]}
        same = [(fh, fe) for fh, fe in fa_parsed if fe and fh[4] == h[4]]
        if same:
            mine = _nb_texts(e)
            fh, fe = max(same, key=lambda x: len(mine & _nb_texts(x[1])))
            ids.append(fh[0])
            m["gloss_fa"] = fe["gloss"].get("fa", "")
            m["cls_fa"] = fe["cls_t"].get("fa", "")
            by_nb = {(i["kind"], i.get("nb")): i.get("fa") for i in fe["items"] if i.get("nb")}
            for it in m["items"]:
                if it.get("nb") and (it["kind"], it["nb"]) in by_nb and by_nb[(it["kind"], it["nb"])]:
                    it["fa"] = by_nb[(it["kind"], it["nb"])]
        if e["tables"]:
            t = "".join(e["tables"])
            if t not in tables:
                tables.append(t)
            m["table"] = tables.index(t)
        meanings.append(m)
        if first_only and (m["gloss_en"] or m["gloss_fa"]):
            break                                   # a word list only needs the first meaning that has a translation
    if not first_only:                              # meanings that only the Persian dictionary has
        seen = {m["gloss_fa"] for m in meanings}
        for h, e in fa_parsed:
            fa_gloss = e["gloss"].get("fa", "") if e else ""
            if fa_gloss and h[0] not in ids and fa_gloss not in seen:
                seen.add(fa_gloss)
                ids.append(h[0])
                meanings.append({"id": h[0], "cls": e["cls"], "cls_en": e["cls_en"], "article": e["article"], "pron": e["pron"],
                                 "gloss_en": "", "gloss_fa": fa_gloss, "cls_fa": e["cls_t"].get("fa", ""),
                                 "items": [dict(i) for i in e["items"]], "table": None, "forms": e["forms"]})
    if not meanings:
        return None
    first = meanings[0]
    sound = None
    for m in meanings:
        for f in m["forms"]:
            if f["snd"] and (f["snd"].startswith("lexin_") or form_word(f["text"]) == key):
                sound = {"f": fname, "e": m["id"], "n": f["snd"]}
                break
        if sound:
            break
    label = None
    if form and form != key:
        for m in meanings:
            hit = next((f for f in m["forms"] if form_word(f["text"]) == form), None)
            if hit:
                label = {"label": hit["label"], "label_en": hit["label_en"], "text": hit["text"]}
                break
    form_texts = list(dict.fromkeys(f["text"] for f in first["forms"]))
    labels = {}
    for m in meanings:
        for f in m["forms"]:
            labels.setdefault(form_word(f["text"]), f["label"])
        del m["forms"]
    return {"key": key, "form_texts": form_texts, "headword": hits[0][2], "file": fname, "sound": sound, "pron": first["pron"],
            "form": form, "form_label": label, "meanings": meanings, "tables": tables, "ids": ids,
            "gloss_en": next((m["gloss_en"] for m in meanings if m["gloss_en"]), ""),
            "gloss_fa": next((m["gloss_fa"] for m in meanings if m["gloss_fa"]), ""),
            "cls_en": first["cls_en"], "article": first["article"], "_fl": labels, "_n": n}


def _grouped(hits, form):
    """Hits of one form grouped by headword (own headword first, then by number of meanings)."""
    g = collections.OrderedDict()
    for h in sorted(hits, key=lambda h: (h[3], h[1], h[5])):
        g.setdefault(h[3], []).append(h)
    order = sorted(g, key=lambda k: (k != form, -sum(1 for h in g[k] if h[1] == "bokmal") or -len(g[k]), k))
    return collections.OrderedDict((k, g[k]) for k in order)


def _rank(lems, form):
    """Best headword for a written form first. The form's own headword wins (vi -> vi, not the verb vie),
    except a noun against a verb whose present or past tense the form is (bor -> bo, skrev -> skrive);
    otherwise the headword with more meanings (bøker -> bok, not bøk)."""
    own = next((l for l in lems if l["key"] == form), None)

    def finite_verb(l):
        return l["cls_en"] == "verb" and (l["_fl"].get(form) or "").split()[:1] in (["presens"], ["preteritum"])

    def score(l):
        if own is not None and l is not own and own["cls_en"].startswith("noun") and finite_verb(l):
            return (0, 0, 0, l["key"])
        return (1, l is not own, -l["_n"], l["key"])
    return sorted(lems, key=score)


def _public(l):
    return {k: v for k, v in l.items() if not k.startswith("_")}


def lemmas_of(word, limit=6):
    """All headwords a written word can belong to, best first (gikk -> gå; bøker -> bok, bøk)."""
    w = normalize(word)
    out = []
    for p in _need_files():
        with _open(p) as db:
            hits = _find(db, [w]).get(w, [])
            for key, hs in list(_grouped(hits, w).items())[:limit * 2]:
                if any(l["key"] == key for l in out):
                    continue
                lem = _lemma(db, p.name, key, hs, w)
                if lem:
                    out.append(lem)
    return [_public(l) for l in _rank(out, w)[:limit]]


def forms_of(entry_ids):
    """Every form in the inflection tables of these entries."""
    out = set()
    if not entry_ids:
        return out
    for p in _need_files():
        with _open(p) as db:
            q = "SELECT DISTINCT form FROM entry_forms WHERE entry_id IN (%s)" % ",".join("?" * len(entry_ids))
            out.update(r[0] for r in db.execute(q, list(entry_ids)))
    return out


def _split_candidates(w):
    """Ways to read w as head + tail (bensinstasjon = bensin + stasjon; parkeringsplass = parkering + s + plass;
    bussjåfør = buss + sjåfør, where three equal letters become two)."""
    out = []
    for i in range(3, len(w) - 2):
        head, tail = w[:i], w[i:]
        heads = [(head, "")]
        if head[-1] in "se" and len(head) > 4:
            heads.append((head[:-1], head[-1]))
        tails = [tail]
        if len(head) >= 2 and head[-1] == head[-2] and head[-1] not in "aeiouyæøå":
            tails.append(head[-1] + tail)
        for hb, link in heads:
            for t in tails:
                out.append((hb, link, t))
    return out


def split_compound(word):
    """A compound the dictionary does not know, as parts it does know, or None."""
    w = normalize(word)
    if len(w) < 6 or " " in w:
        return None
    cands = _split_candidates(w)
    need = {c[0] for c in cands} | {c[2] for c in cands}
    for p in _need_files():
        with _open(p) as db:
            found = _find(db, need)
            ok = [c for c in cands if c[0] in found and c[2] in found and len(c[0]) >= 3 and len(c[2]) >= 3]
            if not ok:
                continue
            hb, link, tail = max(ok, key=lambda c: (min(len(c[0]), len(c[2])), len(c[2])))
            parts = []
            for text in (hb, tail):
                g = _grouped(found[text], text)
                key, hs = next(iter(g.items()))
                lem = _lemma(db, p.name, key, hs, text)
                lem = lem and _public(lem)
                parts.append({"text": text, "key": key, "headword": lem["headword"] if lem else text,
                              "ids": lem["ids"] if lem else [], "article": lem["article"] if lem else "",
                              "gloss_en": lem["gloss_en"] if lem else "", "gloss_fa": lem["gloss_fa"] if lem else "",
                              "cls_en": lem["cls_en"] if lem else ""})
            return {"parts": parts, "link": link}
    return None


def lookup(word):
    w = normalize(word)
    if not w:
        raise ApiError(400, "No word given.")
    lem = lemmas_of(w)
    res = {"word": word, "key": w, "lemmas": lem, "compound": None, "name": False}
    if not lem:
        res["compound"] = split_compound(w)
        res["name"] = not res["compound"] and word[:1].isupper()
    return res


def sound(fname, eid, name):
    p = next((p for p in _need_files() if p.name == fname), None)
    if not p:
        raise ApiError(404, "Unknown dictionary file.")
    with _open(p) as db:
        r = db.execute("SELECT a.data FROM entry_media m JOIN assets a ON a.digest=m.digest "
                       "WHERE m.entry_id=? AND m.filename=?", (eid, name)).fetchone()
    if not r:
        raise ApiError(404, "No recording.")
    return bytes(r[0])


def analyse(forms):
    """Many written forms at once -> {form: [lemma summaries, best first]} (for word lists).

    A summary is {key, headword, gloss_en, gloss_fa, cls_en, article, ids, sound}. Forms the
    dictionary does not know are missing from the result."""
    forms = [f for f in dict.fromkeys(normalize(f) for f in forms) if f]
    out = {}
    if not forms:
        return out
    seen = {}
    for p in _need_files():
        with _open(p) as db:
            found = _find(db, [f for f in forms if f not in out])
            for f, hits in found.items():
                lst = []
                for key, hs in _grouped(hits, f).items():
                    if key not in seen:
                        lem = _lemma(db, p.name, key, hs, first_only=True)
                        seen[key] = lem and {k: lem[k] for k in ("key", "headword", "gloss_en", "gloss_fa", "cls_en",
                                                                 "article", "ids", "sound", "pron", "_fl", "_n")}
                    if seen[key]:
                        lst.append(seen[key])
                if lst:
                    out[f] = [_public(l) for l in _rank(lst, f)]
    return out
