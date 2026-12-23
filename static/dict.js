// Dictionary: click a word to see it in the Lexin dictionary (Norwegian; English + optional Persian).
// Switched on/off in Settings (#dictOn). Word card ported from sentence-lab (js/words.js).
// Uses helpers from app.js / vocab.js: $, $$, api, toast, esc, cleanText, renderList, vocab, vRender, vLang.
'use strict';
const D = { card: null, back: [], known: null, knownLang: null, audio: new Audio() };
const DWORD = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;
const dictOn = () => $('#dictOn').checked;
const dictFa = () => $('#dictFa').checked;

// Escaped text with every word clickable (plain escaped text when the dictionary is off).
function dictHtml(text) {
  text = String(text || '');
  if (!dictOn()) return esc(text);
  let out = '', pos = 0;
  for (const m of text.matchAll(DWORD)) { out += esc(text.slice(pos, m.index)) + `<span class="dw">${esc(m[0])}</span>`; pos = m.index + m[0].length; }
  return out + esc(text.slice(pos));
}
// Same for HTML that is already escaped (e.g. with <mark>): wrap words outside tags.
function dictWrapHtml(h) {
  if (!dictOn()) return h;
  return h.replace(/(<[^>]*>)|([^<]+)/g, (all, tag, txt) => tag || txt.replace(/&[a-z#0-9]+;/gi, '\u0000$&\u0000')
    .split('\u0000').map(p => p.startsWith('&') && p.endsWith(';') ? p : p.replace(DWORD, w => `<span class="dw">${w}</span>`)).join(''));
}

// ---------------------------------------------------------------- settings
const overlayOpen = (id) => { $('#' + id).hidden = false; document.body.classList.add('modal-open'); };
const overlayClose = (id) => { $('#' + id).hidden = true; if ($$('.overlay').every(o => o.hidden)) document.body.classList.remove('modal-open'); };
$$('.overlay').forEach(o => {
  o.addEventListener('click', e => { if (e.target === o || e.target.closest('[data-close]')) overlayClose(o.id); });
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = $$('.overlay').filter(o => !o.hidden).pop();
  if (open) { e.preventDefault(); overlayClose(open.id); }
});
$('#openSettings').onclick = () => { overlayOpen('settingsBox'); dictStatus(); };

async function dictStatus(fresh) {
  const el = $('#dictStatus');
  el.className = 'hint'; el.textContent = 'Looking for the dictionary…';
  try { dictShowStatus(fresh || await api('/api/dict/status')); }
  catch (e) { el.className = 'hint bad'; el.textContent = e.message; }
}
function dictShowStatus(s) {
  const el = $('#dictStatus');
  if (document.activeElement !== $('#dictFolder')) $('#dictFolder').value = s.configured ? s.folder : '';
  if (!s.ok) {
    el.className = 'hint bad';
    el.innerHTML = s.exists ? `No Norwegian dictionary in <code>${esc(s.folder)}</code>.`
      : `Not found. Choose the <b>Cache</b> folder of Anki Card Generator (looked in <code>${esc(s.guess)}</code>).`;
    return;
  }
  const words = s.files.reduce((n, f) => n + (f.words || 0), 0), fa = s.files.some(f => f.persian);
  el.className = 'hint ok';
  el.innerHTML = `✓ ${words.toLocaleString()} Norwegian words${fa ? ', with Persian' : ''} · <code>${esc(s.folder)}</code>`;
}
$('#dictFolder').addEventListener('change', async () => {
  try { dictShowStatus(await api('/api/dict/folder', { folder: $('#dictFolder').value })); toast('Dictionary folder saved.', 'ok'); }
  catch (e) { $('#dictStatus').className = 'hint bad'; $('#dictStatus').textContent = e.message; }
});
function dictRefresh() {
  document.body.classList.toggle('dict-on', dictOn());
  if (state.cues.length) renderList();
  if (typeof vRender === 'function') vRender();
}
$('#dictOn').addEventListener('change', dictRefresh);
function faSync() {
  $('#dictFaChip').classList.toggle('on', dictFa());
  $('#dictFaChip').setAttribute('aria-pressed', dictFa());
  if (D.card) drawWord();
}
$('#dictFa').addEventListener('change', faSync);
$('#dictFaChip').onclick = () => { $('#dictFa').checked = !dictFa(); keep($('#dictFa')); faSync(); };
document.body.classList.toggle('dict-on', dictOn());
faSync();

// ---------------------------------------------------------------- clicks on words
document.addEventListener('click', e => {
  const w = e.target.closest('.dw');
  if (!w || !dictOn()) return;
  e.preventDefault(); e.stopPropagation();
  openWord(w.textContent);
}, true);

// ---------------------------------------------------------------- the word card
const faLine = t => dictFa() && t ? `<div class="fa" dir="rtl" lang="fa">${esc(t)}</div>` : '';
const sndUrl = (f, e, n) => '/dict_sound?' + new URLSearchParams({ t: TOKEN, f, e, n });
function dictPlay(url, btn) {
  if (window.speechSynthesis) speechSynthesis.cancel();
  D.audio.pause(); D.audio.src = url;
  $$('#wcard .playing').forEach(b => b.classList.remove('playing'));
  if (btn) { btn.classList.add('playing'); D.audio.onended = D.audio.onerror = () => btn.classList.remove('playing'); }
  D.audio.play().catch(() => toast('Could not play the recording.'));
}

// Words without a Lexin recording (e.g. many adverbs like "enda") are read by the computer's voice.
// Uses a Norwegian voice when one is installed (Windows: Settings → Time & language → Speech → Add voices).
function nbVoice() {
  const vs = window.speechSynthesis ? speechSynthesis.getVoices() : [];
  return vs.find(v => /^(nb|no|nn)([-_]|$)/i.test(v.lang)) || vs.find(v => /norw|norsk|bokm/i.test(v.name)) || null;
}
if (window.speechSynthesis) speechSynthesis.getVoices();          // starts loading the list
function dictSpeak(text, btn) {
  if (!window.speechSynthesis) return toast('This browser cannot speak text.');
  D.audio.pause(); speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text), v = nbVoice();
  u.lang = v ? v.lang : 'nb-NO'; if (v) u.voice = v; u.rate = 0.9;
  if (!v && !D.voiceWarned) {
    D.voiceWarned = true;
    toast('No Norwegian voice is installed, so another voice reads it. Windows: Settings → Time & language → Speech → Add voices → Norwegian.', 'warn');
  }
  $$('#wcard .playing').forEach(b => b.classList.remove('playing'));
  if (btn) { btn.classList.add('playing'); u.onend = u.onerror = () => btn.classList.remove('playing'); }
  speechSynthesis.speak(u);
}
const ttsBtn = (w) => `<button class="say tts" data-act="tts" data-w="${esc(w)}" title="Play with the computer voice (no recording for this word)" aria-label="Play"></button>`;

async function dictKnown() {
  const lang = vLang();
  if (D.known && D.knownLang === lang) return D.known;
  try { D.known = new Set((await api('/api/vocab/known', { lang })).words); D.knownLang = lang; }
  catch (e) { D.known = new Set(); }
  return D.known;
}

async function openWord(word) {
  word = String(word || '').trim();
  if (!word) return;
  D.audio.pause();
  if (!$('#dictBox').hidden && D.card) D.back.push(D.card); else D.back = [];
  overlayOpen('dictBox');
  $('#dictTitle').textContent = word;
  $('#wcard').innerHTML = '<div class="wc-load"><span class="spin"></span></div>';
  try {
    const [data] = await Promise.all([api('/api/dict/word', { w: word }), dictKnown()]);
    D.card = { data, i: 0 };
  } catch (e) {
    D.card = null;
    $('#wcard').innerHTML = `<div class="empty sm"><h3>“${esc(word)}”</h3><p>${esc(e.message)}</p>
      ${/dictionary/i.test(e.message) ? '<button class="btn primary" data-act="settings">Open Settings</button>' : ''}</div>`;
    return;
  }
  drawWord();
}

const KINDS = [['forklaring', 'Meaning'], ['tilleggsforklaring', 'Also'], ['eksempel', 'Examples'], ['uttrykk', 'Expressions'],
  ['sammensetning', 'Compounds'], ['grammatikk', 'Grammar'], ['kommentar', 'Note']];
function wItems(m) {
  const by = {}; m.items.forEach(it => (by[it.kind] = by[it.kind] || []).push(it));
  const known = KINDS.map(k => k[0]), extra = Object.keys(by).filter(k => !known.includes(k));
  return [...KINDS, ...extra.map(k => [k, k])].filter(k => by[k[0]]).map(([k, label]) => {
    const list = by[k];
    if (k === 'forklaring' || k === 'tilleggsforklaring')
      return list.map(it => `<div class="wc-expl">${it.nb ? `<span lang="nb">${dictHtml(it.nb)}</span>` : ''}${it.en ? `<span class="muted"> — ${esc(it.en)}</span>` : ''}${faLine(it.fa)}</div>`).join('');
    return `<div class="wc-sec"><h5>${esc(label)}</h5><ul>${list.map(it => `<li>${it.nb ? `<b lang="nb">${dictHtml(it.nb)}</b>` : ''}${it.en ? ` <span class="muted">${esc(it.en)}</span>` : ''}${faLine(it.fa)}</li>`).join('')}</ul></div>`;
  }).join('');
}
function knownBtns(form) {
  const k = D.known && D.known.has(form), c = vocab.chosen.has(form);
  return `<div class="wc-status"><button class="btn sm ${k ? 'on' : ''}" data-act="known" title="Words tab: count this word as known">${k ? 'Known ✓' : 'I know it'}</button>
    <button class="btn sm ${c ? 'on' : ''}" data-act="card" title="Words tab: make a card for this word">${c ? 'Card ✓' : '+ Card'}</button></div>`;
}
const copyBtn = (w) => `<button class="wc-copy" data-act="copy" data-w="${esc(w)}" title="Copy “${esc(w)}”" aria-label="Copy the word"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`;
// All meanings of a headword in a few words, so that none of them is hidden behind a button
function lemGloss(l) {
  const t = [...new Set(l.meanings.map(m => m.gloss_en || (dictFa() ? m.gloss_fa : '')).filter(Boolean))].join(' / ');
  return t.length > 70 ? t.slice(0, 68).trim() + '…' : t;
}
function drawWord() {
  const el = $('#wcard'); if (!D.card) return;
  const { data, i } = D.card, L = data.lemmas[i], form = data.key;
  const back = D.back.length ? `<button class="btn sm ghost wc-back" data-act="back">← ${esc(D.back[D.back.length - 1].data.word)}</button>` : '';
  $('#dictTitle').textContent = data.word;
  if (!L) {
    const c = data.compound;
    el.innerHTML = `${back}<div class="wc-top"><div class="wc-head">${ttsBtn(data.word)}<div><div class="wc-word">${esc(data.word)}${copyBtn(data.word)}</div><div class="wc-sub">${c ? 'compound word' : data.name ? 'name' : 'not in the dictionary'}</div></div></div>${knownBtns(form)}</div>
      ${c ? `<div class="wc-comp">${c.parts.map((p, j) => `${j ? `<span class="wc-plus">${c.link ? `+ <i>${esc(c.link)}</i> +` : '+'}</span>` : ''}<button class="wc-part" data-act="word" data-w="${esc(p.headword)}"><b>${esc(p.headword)}</b><small>${esc(p.gloss_en)}</small>${faLine(p.gloss_fa)}</button>`).join('')}</div>
        <p class="muted">Norwegian writes compounds as one word. This one is not in the dictionary by itself, but its parts are: click a part to see it${c.link ? `; the <b>${esc(c.link)}</b> only links them` : ''}. The meaning usually follows from the last part.</p>`
      : data.name ? `<p>“${esc(data.word)}” looks like a name (written with a capital letter). Names are not in the dictionary.</p>`
      : `<p>“${esc(data.word)}” is not in your dictionary.</p><p class="muted">Look it up in Anki Card Generator and it shows up here too. The dictionary is Norwegian only.</p>`}`;
    return;
  }
  const lbl = L.form_label;
  el.innerHTML = `${back}<div class="wc-top"><div class="wc-head">${L.sound ? `<button class="say" data-act="say" title="Play the recording" aria-label="Play"></button>` : ttsBtn(data.lemmas.length > 1 || lbl ? data.word : L.headword)}
      <div><div class="wc-word">${L.article ? `<span class="wc-art">${esc(L.article)}</span> ` : ''}${esc(L.headword)}${copyBtn(L.headword)}</div><div class="wc-sub">${[L.pron, L.cls_en].filter(Boolean).map(esc).join(' · ')}</div></div></div>${knownBtns(form)}</div>
    ${lbl ? `<div class="wc-form"><b>${esc(data.word)}</b> is the <b>${esc(lbl.label_en || 'a')}</b> form of <b>${esc(L.headword)}</b> <span class="muted">(${esc(lbl.label)})</span></div>`
      : data.key !== L.key ? `<div class="wc-form"><b>${esc(data.word)}</b> → <b>${esc(L.headword)}</b></div>` : ''}
    ${data.lemmas.length > 1 ? `<div class="wc-alt"><span class="muted">“${esc(data.word)}” can be:</span>${data.lemmas.map((l, j) => `<button class="chip ${j === i ? 'on' : ''}" data-act="pick" data-i="${j}">${esc(l.headword)} <small>${esc(l.cls_en)}${lemGloss(l) ? ' · ' + esc(lemGloss(l)) : ''}</small></button>`).join('')}</div>` : ''}
    <ol class="wc-means">${L.meanings.map(m => `<li><div class="wc-gloss">${esc(m.gloss_en || '–')}${m.cls_en && m.cls_en !== L.cls_en ? ` <span class="chip">${esc(m.cls_en)}</span>` : ''}</div>${faLine(m.gloss_fa)}${wItems(m)}</li>`).join('')}</ol>
    ${L.tables.length ? `<details class="wc-forms"><summary>Word forms</summary>${L.tables.map((t, j) => { const m = L.meanings.find(x => x.table === j) || L.meanings[0]; return `<div class="wc-table" data-f="${esc(L.file)}" data-e="${esc(m.id)}">${t}</div>`; }).join('')}</details>` : ''}`;
}

$('#wcard').addEventListener('click', async e => {
  const say = e.target.closest('.wd-say');
  if (say) { const t = say.closest('.wc-table'); return dictPlay(sndUrl(t.dataset.f, t.dataset.e, say.dataset.snd), say); }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, d = D.card && D.card.data;
  if (act === 'settings') { overlayClose('dictBox'); overlayOpen('settingsBox'); dictStatus(); }
  else if (act === 'back') { D.card = D.back.pop(); drawWord(); }
  else if (act === 'pick') { D.card.i = +b.dataset.i; drawWord(); }
  else if (act === 'word') { openWord(b.dataset.w); }
  else if (act === 'copy') { copyText(b.dataset.w); }
  else if (act === 'tts') { dictSpeak(b.dataset.w, b); }
  else if (act === 'say') { const s = d.lemmas[D.card.i].sound; dictPlay(sndUrl(s.f, s.e, s.n), b); }
  else if (act === 'card') {
    vocab.chosen.has(d.key) ? vocab.chosen.delete(d.key) : vocab.chosen.add(d.key);
    drawWord(); vRender();
  } else if (act === 'known') {
    const on = D.known.has(d.key);
    on ? D.known.delete(d.key) : D.known.add(d.key);
    if (D.knownLang === vLang()) { on ? vocab.known.delete(d.key) : vocab.known.add(d.key); }
    drawWord(); vRender();
    try { await api('/api/vocab/known', { lang: vLang(), [on ? 'remove' : 'add']: [d.key] }); } catch (err) { toast(err.message); }
  }
});
