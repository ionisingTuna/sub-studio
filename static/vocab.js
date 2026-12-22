// Words tab: word frequency, known words, i+1 sentences, word cards (focus word highlighted on the card).
// Uses helpers from app.js: $, $$, api, toast, segInit, esc, state, cleanText, setSel, updateCount, updatePreview.
'use strict';
const vocab = { known: new Set(), focus: {}, chosen: new Set(), iplusOff: new Set(), cues: null, view: 'words',
  freq: new Map(), tokens: {}, total: 0 };
const WORD_RE = /[\p{L}\p{M}‌]+(?:['’\-][\p{L}\p{M}‌]+)*/gu;
const vTokens = (text) => (cleanText(text).match(WORD_RE) || []).map(w => w.toLocaleLowerCase());
const vLang = () => $('#vLang').value.trim() || 'default';

async function vLoadKnown(change) {
  try {
    const d = await api('/api/vocab/known', { lang: vLang(), ...(change || {}) });
    vocab.known = new Set(d.words);
    $('#vLangs').innerHTML = d.langs.map(l => `<option value="${esc(l)}">`).join('');
  } catch (e) { toast(e.message); }
  vRender();
}
function vAnalyze() {
  if (vocab.cues === state.cues && !vocab.stale) return;
  if (vocab.cues !== state.cues) { vocab.focus = {}; vocab.iplusOff.clear(); }     // other subtitles, not just edited ones
  vocab.cues = state.cues; vocab.stale = false;
  vocab.freq = new Map(); vocab.tokens = {}; vocab.total = 0;
  for (const c of state.cues) {
    const t = vTokens(c.text); vocab.tokens[c.id] = t; vocab.total += t.length;
    t.forEach(w => vocab.freq.set(w, (vocab.freq.get(w) || 0) + 1));
  }
}
const vUnknown = (c) => [...new Set(vocab.tokens[c.id] || [])].filter(w => !vocab.known.has(w));
function vMarked(text, word) {     // escaped sentence with `word` highlighted
  return esc(cleanText(text)).replace(WORD_RE, (m) => m.toLocaleLowerCase() === word ? `<mark>${m}</mark>` : m);
}
function vBestCue(word, used) {
  let best = null, score = null;
  for (const c of state.cues) {
    if (used.has(c.id) || !(vocab.tokens[c.id] || []).includes(word)) continue;
    const s = [vUnknown(c).length, cleanText(c.text).length];
    if (!score || s[0] < score[0] || (s[0] === score[0] && s[1] < score[1])) { best = c; score = s; }
  }
  return best;
}
async function vToggleKnown(w) {
  const on = vocab.known.has(w);
  on ? vocab.known.delete(w) : vocab.known.add(w);
  vRender();
  try { await api('/api/vocab/known', { lang: vLang(), [on ? 'remove' : 'add']: [w] }); } catch (e) { toast(e.message); }
}
function vStats() {
  const uniq = vocab.freq.size;
  if (!uniq) { $('#vStats').innerHTML = ''; return; }
  let knownTok = 0, knownUniq = 0;
  vocab.freq.forEach((n, w) => { if (vocab.known.has(w)) { knownTok += n; knownUniq++; } });
  const cover = Math.round(knownTok / Math.max(1, vocab.total) * 100);
  const iplus = state.cues.filter(c => vUnknown(c).length === 1).length;
  $('#vStats').innerHTML = `<div class="vstat"><b>${uniq}</b><span>different words</span></div>
    <div class="vstat"><b>${knownUniq}</b><span>known</span></div>
    <div class="vstat"><b>${cover}%</b><span>of the text you know</span></div>
    <div class="vstat"><b>${iplus}</b><span>i+1 sentences</span></div>
    <div class="vbar"><div style="width:${cover}%"></div></div>`;
}
function vRender() {
  if (!$('#tab-vocab').classList.contains('active')) return;
  vAnalyze(); vStats();
  const list = $('#vList'); list.innerHTML = '';
  if (!state.cues.length) { list.innerHTML = '<div class="empty">The words come from the subtitles in <b>Cut Audio</b>. Load some first.<br><button class="btn" onclick="$(\'.tab[data-tab=cut]\').click()">Go to Cut Audio</button></div>'; $('#vCount').textContent = ''; return; }
  const q = $('#vSearch').value.trim().toLocaleLowerCase(), hide = $('#vHideKnown').checked;
  const frag = document.createDocumentFragment();
  if (vocab.view === 'words') {
    const words = [...vocab.freq.entries()].filter(([w]) => (!hide || !vocab.known.has(w)) && (!q || w.includes(q)))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    words.slice(0, 1500).forEach(([w, n]) => {
      const r = document.createElement('div');
      r.className = 'vrow' + (vocab.known.has(w) ? ' known' : '') + (vocab.chosen.has(w) ? ' focus' : '');
      r.innerHTML = '<span class="vw" dir="auto"></span><span class="vn"></span><button class="btn sm k"></button><button class="btn sm f"></button><div class="vex" dir="auto"></div>';
      $('.vw', r).textContent = w; if (dictOn()) $('.vw', r).classList.add('dw'); $('.vn', r).textContent = '×' + n;
      const k = $('.k', r); k.textContent = vocab.known.has(w) ? 'Known ✓' : 'I know it'; k.onclick = () => vToggleKnown(w);
      const f = $('.f', r); f.textContent = vocab.chosen.has(w) ? 'Card ✓' : '+ Card'; f.classList.toggle('on', vocab.chosen.has(w));
      f.title = 'Make a card for this word (its best sentence, word highlighted)';
      f.onclick = () => { vocab.chosen.has(w) ? vocab.chosen.delete(w) : vocab.chosen.add(w); vRender(); };
      const ex = state.cues.find(c => (vocab.tokens[c.id] || []).includes(w));
      if (ex) $('.vex', r).innerHTML = dictWrapHtml(vMarked(ex.text, w));
      frag.appendChild(r);
    });
    $('#vCount').textContent = `${words.length} words · ${vocab.chosen.size} chosen for cards`;
    $('#vMake').textContent = `Make ${vocab.chosen.size || ''} word cards →`;
  } else {
    const rows = state.cues.map(c => [c, vUnknown(c)]).filter(([c, u]) => u.length === 1 && (!q || cleanText(c.text).toLocaleLowerCase().includes(q)));
    rows.forEach(([c, u]) => {
      const r = document.createElement('div'), on = !vocab.iplusOff.has(c.id);
      r.className = 'vsent' + (on ? ' on' : '');
      r.innerHTML = '<input type="checkbox" tabindex="-1"><span class="vt" dir="auto"></span><span class="vn"></span>';
      $('input', r).checked = on; $('.vt', r).innerHTML = dictWrapHtml(vMarked(c.text, u[0])); $('.vn', r).textContent = '#' + c.index;
      r.onclick = () => { on ? vocab.iplusOff.add(c.id) : vocab.iplusOff.delete(c.id); vRender(); };
      frag.appendChild(r);
    });
    const n = rows.filter(([c]) => !vocab.iplusOff.has(c.id)).length;
    $('#vCount').textContent = `${rows.length} sentences with one new word · ${n} selected`;
    $('#vMake').textContent = `Make ${n} cards →`;
    if (!rows.length) frag.appendChild(Object.assign(document.createElement('div'), { className: 'empty',
      innerHTML: 'No sentence has exactly one unknown word.<br>Mark more words as known in the <b>Words</b> view.' }));
  }
  list.appendChild(frag);
}
async function vMakeCards() {
  if (state.dirty && !(await ensureSaved())) return;
  vAnalyze();
  const focus = {};
  if (vocab.view === 'words') {
    const used = new Set();
    for (const w of vocab.chosen) { const c = vBestCue(w, used); if (c) { focus[c.id] = w; used.add(c.id); } }
    if (!Object.keys(focus).length) return toast('Choose words with “+ Card” first.');
  } else {
    state.cues.forEach(c => { const u = vUnknown(c); if (u.length === 1 && !vocab.iplusOff.has(c.id)) focus[c.id] = u[0]; });
    if (!Object.keys(focus).length) return toast('No i+1 sentences selected.');
  }
  vocab.focus = focus;
  state.cues.forEach(c => setSel(c.id, c.id in focus));
  updateCount(); updatePreview();
  toast(`${Object.keys(focus).length} cards selected — the new word is highlighted on each card.`, 'ok');
  $('#toAnki').click();
}

segInit('vViewSeg', null, (v) => { vocab.view = v; vRender(); });
['vSearch', 'vHideKnown'].forEach(id => $('#' + id).addEventListener('input', vRender));
$('#vHideKnown').addEventListener('change', vRender);
$('#vLang').addEventListener('change', () => vLoadKnown());
$('#vMake').onclick = vMakeCards;
$('#vMarkTop').onclick = () => {
  vAnalyze();
  const n = Math.max(1, parseInt($('#vTopN').value) || 50);
  const top = [...vocab.freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(x => x[0]);
  if (!top.length) return toast('Load subtitles first.');
  vLoadKnown({ add: top }); toast(`${top.length} words marked as known.`, 'ok');
};
$('#vAddPaste').onclick = () => {
  const w = vTokens($('#vPaste').value);
  if (!w.length) return toast('Paste some words first.');
  $('#vPaste').value = ''; vLoadKnown({ add: w }); toast(`${new Set(w).size} words added.`, 'ok');
};
$('#vForgetAll').onclick = () => {
  if (!confirm(`Clear the known-word list “${vLang()}”?`)) return;
  vLoadKnown({ remove: [...vocab.known] });
};
$$('.tab').forEach(b => b.addEventListener('click', () => { if (b.dataset.tab === 'vocab') vRender(); }));
vLoadKnown();
