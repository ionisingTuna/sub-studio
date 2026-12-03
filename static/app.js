const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const state = { cues: [], selected: new Set(), rows: {}, last: null, audioOk: false, playing: null, stopAt: 0 };

// ---------------------------------------------------------------- helpers
function toast(msg, kind = 'error') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 4000);
}
async function api(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': TOKEN }, body: JSON.stringify(body || {}) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}
const pad = (n, l = 2) => String(n).padStart(l, '0');
function fmt(ms) {
  const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}
const cleanText = (t) => t.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const num = (id) => Math.max(0, parseInt($('#' + id).value) || 0);

// ---------------------------------------------------------------- persistence
$$('[data-persist]').forEach(el => {
  const k = 'ss:' + el.id;
  try {
    const v = localStorage.getItem(k);
    if (v !== null) { if (el.type === 'checkbox') el.checked = v === '1'; else el.value = v; }
  } catch (e) {}
  el.addEventListener('change', () => {
    try { localStorage.setItem(k, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value); } catch (e) {}
  });
});

// ---------------------------------------------------------------- tabs / browse
$$('.tab').forEach(b => b.onclick = () => {
  $$('.tab').forEach(x => x.classList.toggle('active', x === b));
  $$('.tabpane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
});
$$('[data-browse]').forEach(b => b.onclick = async () => {
  const t = $('#' + b.dataset.target);
  try {
    const d = await api('/api/browse', { kind: b.dataset.browse, initial: t.value });
    if (d.path) { t.value = d.path; t.dispatchEvent(new Event('change')); }
  } catch (e) { toast(e.message); }
});

// ---------------------------------------------------------------- tab 1: subtitles list
async function loadSubs() {
  const srt = $('#srtPath').value.trim();
  if (!srt) return;
  try {
    const d = await api('/api/load', { srt_path: srt, audio_path: $('#audioPath').value.trim() });
    state.cues = d.cues; state.audioOk = d.audio_ok;
    state.selected = new Set(d.cues.map(c => c.id)); state.last = null;
    const p = $('#player');
    p.pause(); state.playing = null;
    if (d.audio_ok) p.src = '/audio?t=' + TOKEN + '&v=' + Date.now(); else p.removeAttribute('src');
    renderList(); updatePreview();
    if (!d.ffmpeg) toast('ffmpeg was not found - audio clips cannot be created until it is installed.', 'warn');
  } catch (e) { toast(e.message); }
}
['srtPath', 'audioPath'].forEach(id => $('#' + id).addEventListener('change', loadSubs));

function renderList() {
  const list = $('#list');
  list.innerHTML = ''; state.rows = {};
  const frag = document.createDocumentFragment();
  for (const c of state.cues) {
    const row = document.createElement('div');
    row.className = 'row on';
    const clean = cleanText(c.text);
    row.innerHTML = '<div class="pick" title="Select / deselect (Shift+click for a range)"><input type="checkbox" checked><span class="num"></span></div><div class="body"><div class="time"></div><div class="txt" dir="auto"></div></div><div class="acts"><button class="mini copy" title="Copy this text">Copy</button><button class="play" title="Play this part">&#9654;</button></div>';
    $('.num', row).textContent = '#' + c.index;
    $('.time', row).textContent = `${fmt(c.start)} \u2192 ${fmt(c.end)}  \u00b7  ${((c.end - c.start) / 1000).toFixed(1)}s`;
    $('.txt', row).textContent = clean;
    $('.pick', row).onclick = (e) => toggle(c.id, e.shiftKey);
    $('.copy', row).onclick = () => copyText(clean);
    $('.play', row).onclick = () => play(c);
    row._text = (c.index + ' ' + clean).toLowerCase();
    state.rows[c.id] = row; frag.appendChild(row);
  }
  list.appendChild(frag);
  applyFilter(); updateCount();
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch (e) { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  toast('Copied to clipboard.', 'ok');
}
function visibleIds() { return state.cues.filter(c => !state.rows[c.id].hidden).map(c => c.id); }
function setSel(id, on) {
  on ? state.selected.add(id) : state.selected.delete(id);
  const r = state.rows[id]; r.classList.toggle('on', on); $('input', r).checked = on;
}
function toggle(id, range) {
  const will = !state.selected.has(id);
  const vis = visibleIds(), a = vis.indexOf(state.last), b = vis.indexOf(id);
  if (range && a > -1 && b > -1) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) setSel(vis[i], will); }
  else setSel(id, will);
  state.last = id; updateCount(); updatePreview();
}
function updateCount() { $('#count').textContent = `${state.selected.size} / ${state.cues.length} selected`; }
function applyFilter() {
  const q = $('#search').value.trim().toLowerCase();
  for (const c of state.cues) state.rows[c.id].hidden = q && !state.rows[c.id]._text.includes(q);
}
$('#search').addEventListener('input', applyFilter);
$('#selAll').onclick = () => { visibleIds().forEach(id => setSel(id, true)); updateCount(); updatePreview(); };
$('#selNone').onclick = () => { visibleIds().forEach(id => setSel(id, false)); updateCount(); updatePreview(); };
$('#selInv').onclick = () => { visibleIds().forEach(id => setSel(id, !state.selected.has(id))); updateCount(); updatePreview(); };

// ---------------------------------------------------------------- audio preview
const player = $('#player');
function markPlaying() {
  for (const id in state.rows) $('.play', state.rows[id]).innerHTML = (state.playing == id && !player.paused) ? '&#10073;&#10073;' : '&#9654;';
}
function play(c) {
  if (!state.audioOk) return toast('Choose an audio file first.', 'warn');
  if (state.playing === c.id && !player.paused) { player.pause(); return; }
  const start = Math.max(0, c.start - num('preMs')) / 1000;
  state.playing = c.id; state.stopAt = (c.end + num('postMs')) / 1000;
  const go = () => { player.currentTime = start; player.play().catch(() => toast('This audio format cannot be previewed in the browser.', 'warn')); };
  player.readyState >= 1 ? go() : (player.addEventListener('loadedmetadata', go, { once: true }), player.load());
}
player.addEventListener('timeupdate', () => { if (state.playing !== null && player.currentTime >= state.stopAt) player.pause(); });
['pause', 'play', 'ended'].forEach(ev => player.addEventListener(ev, markPlaying));

// ---------------------------------------------------------------- file name template
function nameBody() {
  return {
    template: $('#template').value, pad: $('#pad').value, text_len: $('#textLen').value,
    audio_path: $('#audioPath').value, srt_path: $('#srtPath').value,
    save_audio: $('#saveAudio').checked, save_text: $('#saveText').checked,
    audio_format: $('#fmt').value, text_format: $('#textFmt').value,
  };
}
const updatePreview = debounce(async () => {
  const first = state.cues.find(c => state.selected.has(c.id)) || state.cues[0];
  const seq = first ? [...state.selected].filter(i => i < first.id).length + 1 : 1;
  try {
    const d = await api('/api/preview_name', { ...nameBody(), cue: first || null, seq });
    $('#preview').innerHTML = '';
    d.files.forEach(f => { const div = document.createElement('div'); div.textContent = f; $('#preview').appendChild(div); });
  } catch (e) {}
}, 150);
['template', 'pad', 'textLen', 'fmt', 'textFmt', 'saveAudio', 'saveText', 'audioPath', 'srtPath'].forEach(id => {
  $('#' + id).addEventListener('input', updatePreview); $('#' + id).addEventListener('change', updatePreview);
});
$$('.chip').forEach(ch => ch.onclick = () => {
  const t = $('#template'), s = t.selectionStart ?? t.value.length, e = t.selectionEnd ?? s;
  t.value = t.value.slice(0, s) + ch.dataset.token + t.value.slice(e);
  t.focus(); t.setSelectionRange(s + ch.dataset.token.length, s + ch.dataset.token.length);
  t.dispatchEvent(new Event('input')); t.dispatchEvent(new Event('change'));
});
$$('[data-preset]').forEach(b => b.onclick = () => {
  const t = $('#template'); t.value = b.dataset.preset;
  t.dispatchEvent(new Event('input')); t.dispatchEvent(new Event('change'));
});
updatePreview();

// ---------------------------------------------------------------- export
$('#exportBtn').onclick = async () => {
  const ids = state.cues.filter(c => state.selected.has(c.id)).map(c => c.id);
  if (!state.cues.length) return toast('Load a subtitle file first.');
  if (!ids.length) return toast('Select at least one subtitle.');
  const btn = $('#exportBtn'); btn.disabled = true;
  try {
    const { job } = await api('/api/export', {
      ...nameBody(), ids, out_dir: $('#outDir').value, pre_ms: num('preMs'), post_ms: num('postMs'),
      overwrite: $('#overwrite').value,
    });
    $('#progress').classList.remove('hidden'); $('#openFolder').classList.add('hidden'); $('#errors').innerHTML = '';
    const poll = async () => {
      const r = await fetch('/api/job?id=' + job, { headers: { 'X-Token': TOKEN } });
      const j = await r.json();
      const pct = j.total ? Math.round(j.done / j.total * 100) : 0;
      $('#barFill').style.width = pct + '%';
      $('#progText').textContent = j.finished
        ? `Done: ${j.files.length} exported${j.errors.length ? `, ${j.errors.length} failed` : ''}`
        : `Exporting ${j.done} / ${j.total}\u2026`;
      $('#errors').innerHTML = '';
      j.errors.slice(0, 20).forEach(m => { const li = document.createElement('li'); li.textContent = m; $('#errors').appendChild(li); });
      if (j.finished) { btn.disabled = false; $('#openFolder').classList.remove('hidden'); }
      else setTimeout(poll, 300);
    };
    poll();
  } catch (e) { btn.disabled = false; toast(e.message); }
};
$('#openFolder').onclick = () => api('/api/open_folder', { path: $('#outDir').value }).catch(e => toast(e.message));

// ---------------------------------------------------------------- tab 2: SRT -> text
function textOptions() {
  return {
    layout: $('#tLayout').value, sep: $('#tSep').value, join: $('#tJoin').value,
    html: $('#tHtml').checked, ass: $('#tAss').checked, brackets: $('#tBrackets').checked,
    music: $('#tMusic').checked, dash: $('#tDash').checked, dedupe: $('#tDedupe').checked,
  };
}
const convert = debounce(async () => {
  $('#sepWrap').classList.toggle('hidden', $('#tLayout').value !== 'custom');
  const srt = $('#tSrt').value.trim();
  if (!srt) return;
  try {
    const d = await api('/api/text', { srt_path: srt, options: textOptions() });
    $('#tOut').value = d.text;
    const words = (d.text.match(/\S+/g) || []).length;
    $('#tStats').textContent = `${d.count} subtitles \u00b7 ${words} words \u00b7 ${d.text.length} characters`;
  } catch (e) { toast(e.message); }
}, 200);
['tSrt', 'tLayout', 'tSep', 'tJoin', 'tHtml', 'tAss', 'tBrackets', 'tMusic', 'tDash', 'tDedupe'].forEach(id => {
  $('#' + id).addEventListener('input', convert); $('#' + id).addEventListener('change', convert);
});
$('#tCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#tOut').value); toast('Copied to clipboard.', 'ok'); }
  catch (e) { $('#tOut').select(); document.execCommand('copy'); toast('Copied to clipboard.', 'ok'); }
};
$('#tDownload').onclick = () => {
  const text = $('#tOut').value;
  if (!text) return toast('Nothing to download yet.', 'warn');
  const base = ($('#tSrt').value.split(/[\\/]/).pop() || 'subtitles').replace(/\.[^.]+$/, '');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = base + '.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ---------------------------------------------------------------- tab 3: Anki deck
const anki = { tpl: null, items: [], rows: [], cur: 0, side: 'front', theme: 'light', scanned: [], output: '', html: '', excluded: new Set(), last: null };
const esc = (t) => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const PLAY_SVG = '<a class="replay-button soundLink" href="#" onclick="parent.postMessage(\'sa-play\',\'*\');return false;"><svg class="playImage" viewBox="0 0 64 64" version="1.1"><circle cx="32" cy="32" r="29"></circle><path d="M56.502,32.301l-37.502,20.101l0.329,-40.804l37.173,20.703Z"></path></svg></a>';
const clipPlayer = new Audio();

function segInit(segId, inputId, onChange) {
  const seg = $('#' + segId), input = inputId ? $('#' + inputId) : null;
  const set = (v) => $$('button', seg).forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (input) set(input.value);
  $$('button', seg).forEach(b => b.onclick = () => {
    set(b.dataset.v);
    if (input) { input.value = b.dataset.v; input.dispatchEvent(new Event('change')); }
    if (onChange) onChange(b.dataset.v);
  });
  return set;
}
function renderTpl(tpl, f) {
  let s = tpl;
  for (let i = 0; i < 3; i++) s = s.replace(/\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (m, k, n, body) => (!!f[n] === (k === '#')) ? body : '');
  return s.replace(/\{\{(\w+)\}\}/g, (m, n) => f[n] ?? '');
}
const joinLines = (t) => t.split('\n').map(l => l.trim()).filter(Boolean)
  .reduce((a, l) => (a.length && !/^[-–—]/.test(l)) ? (a[a.length - 1] += ' ' + l, a) : (a.push(l), a), []).join('\n');
const stemOf = (p) => (p.split(/[\\/]/).pop() || '').replace(/\.[^.]+$/, '');
function ankiItems() {
  if ($('#aSource').value === 'folder') {
    const skip = $('#aSkipNoText').checked;
    const folderName = $('#aFolder').value.split(/[\\/]/).filter(Boolean).pop() || '';
    return anki.scanned.filter(it => it.sentence || !skip).map((it, i) => ({
      number: i + 1, text: joinLines(cleanText(it.sentence)) || stemOf(it.name), missing: !it.sentence,
      file: it.name, source: `${folderName} · ${stemOf(it.name)}`, clip: it.name,
    }));
  }
  const audioStem = stemOf($('#audioPath').value);
  return state.cues.map(c => ({
    number: c.index, text: joinLines(cleanText(c.text)), file: fmt(c.start).slice(0, 8),
    source: `${audioStem} · ${fmt(c.start).slice(0, 8)}`, cue: c,
  }));
}
const isOn = (it) => it.cue ? state.selected.has(it.cue.id) : !anki.excluded.has(it.clip);
function setOn(it, v) {
  if (it.cue) setSel(it.cue.id, v);
  else if (v) anki.excluded.delete(it.clip);
  else anki.excluded.add(it.clip);
  const row = anki.rows[anki.items.indexOf(it)];
  if (row) { row.classList.toggle('off', !v); $('input', row).checked = v; }
}
function ankiSelChanged() {
  const on = anki.items.filter(isOn).length;
  $('#aCount').textContent = `${on} / ${anki.items.length} selected`;
  updateCount(); updatePreview(); updateAnkiFile();
}
// Fixed text -> HTML (same rules as the server: [label](url) and bare URLs)
function linkify(text) {
  if (!text.trim()) return '';
  const links = [];
  const keep = (label, url) => { links.push(`<a href="${esc(url)}" target="_blank" rel="noopener">${label}</a>`); return `\x00${links.length - 1}\x00`; };
  let s = esc(text.trim()).replace(/&quot;/g, '"');
  s = s.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g, (m, l, u) => keep(l, u.replace(/&amp;/g, '&')));
  s = s.replace(/\b((?:https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)\]'"])/g, (m, u) => keep(u, (u.includes('://') ? u : 'https://' + u).replace(/&amp;/g, '&')));
  return s.replace(/\x00(\d+)\x00/g, (m, i) => links[+i]).replace(/\n/g, '<br>');
}
function renderAnkiPreview() {
  if (!anki.tpl) return;
  const it = anki.items[anki.cur];
  const footer = linkify($('#aFooter').value);
  const f = {
    Deck: esc($('#aDeckName').value.trim() || 'My Listening Deck'),
    Sentence: it ? esc(it.text).replace(/\n/g, '<br>') : 'Load subtitles or a clips folder to see your cards here.',
    Audio: PLAY_SVG, Translation: '', Number: it ? String(it.number) : '1',
    Source: it ? esc(it.source) : 'source · 00:00:00', TextOnFront: $('#aTextFront').checked ? '1' : '',
    Footer: footer, FooterOnFront: footer && $('#aFooterFront').checked ? '1' : '',
  };
  const front = renderTpl(anki.tpl.front, f);
  const html = anki.side === 'front' ? front : renderTpl(anki.tpl.back, { ...f, FrontSide: front });
  const cls = 'card card1' + (anki.theme === 'dark' ? ' nightMode night_mode' : '');
  $('#aPreview').srcdoc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>html,body{margin:0}${anki.tpl.css}</style></head><body class="${cls}">${html}</body></html>`;
}
function renderAnkiList() {
  anki.items = ankiItems(); anki.rows = [];
  if (anki.cur >= anki.items.length) anki.cur = 0;
  const list = $('#aList'); list.innerHTML = '';
  if (!anki.items.length) {
    list.innerHTML = $('#aSource').value === 'folder'
      ? '<div class="empty">Choose a folder with audio or video clips (mp3, m4a, mp4, webm, wav&hellip;)<br>and text files with the same name (.txt, .srt, .vtt, .ass, .lrc).</div>'
      : '<div class="empty">Load audio + subtitles in the <b>Cut Audio</b> tab.</div>';
  }
  const frag = document.createDocumentFragment();
  anki.items.forEach((it, i) => {
    const row = document.createElement('div');
    const on = isOn(it);
    row.className = 'arow' + (i === anki.cur ? ' cur' : '') + (on ? '' : ' off');
    row.innerHTML = '<input type="checkbox" title="Include this card (Shift+click for a range)"><span class="num"></span><span class="txt" dir="auto"></span><span class="file"></span>';
    $('input', row).checked = on;
    $('.num', row).textContent = '#' + it.number;
    $('.txt', row).textContent = it.missing ? 'No text file — the file name will be used' : it.text;
    if (it.missing) $('.txt', row).classList.add('missing');
    $('.file', row).textContent = it.file; $('.file', row).title = it.file;
    row.onclick = (e) => {
      if (e.target.matches('input') || e.target.closest('.num')) {        // checkbox column: include / exclude
        const v = !isOn(it);
        if (e.shiftKey && anki.last != null) { for (let k = Math.min(anki.last, i); k <= Math.max(anki.last, i); k++) setOn(anki.items[k], v); }
        else setOn(it, v);
        anki.last = i; ankiSelChanged(); return;
      }
      anki.cur = i; $$('.arow', list).forEach((r, j) => r.classList.toggle('cur', j === i)); renderAnkiPreview(); ankiPlay();
    };
    anki.rows.push(row); frag.appendChild(row);
  });
  list.appendChild(frag);
  ankiSelChanged(); renderAnkiPreview();
}
function ankiPlay() {
  const it = anki.items[anki.cur];
  if (!it) return;
  if (it.cue) { clipPlayer.pause(); if (state.playing === it.cue.id && !player.paused) player.pause(); play(it.cue); }
  else if (it.clip) {
    player.pause();
    clipPlayer.src = `/clip?t=${TOKEN}&f=${encodeURIComponent(it.clip)}`;
    clipPlayer.play().catch(() => toast('This audio format cannot be previewed in the browser.', 'warn'));
  }
}
window.addEventListener('message', (e) => { if (e.data === 'sa-play') ankiPlay(); });

const scanFolder = debounce(async () => {
  const folder = $('#aFolder').value.trim();
  anki.scanned = []; anki.excluded.clear(); anki.last = null;
  if (folder && $('#aSource').value === 'folder') {
    try {
      anki.scanned = (await api('/api/anki/scan', { folder })).items;
      if (!$('#aDeckName').value.trim()) setField('aDeckName', folder.split(/[\\/]/).filter(Boolean).pop() || '');
    }
    catch (e) { toast(e.message); }
  }
  renderAnkiList();
}, 150);
function updateAnkiFile() {
  const name = ($('#aDeckName').value.trim() || 'deck').replace(/::/g, ' - ').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim();
  const outs = [$('#aMakeApkg').checked && '.apkg', $('#aMakeHtml').checked && '.html'].filter(Boolean);
  $('#aFileName').innerHTML = '';
  (outs.length ? outs.map(e => (name || 'deck') + e) : ['Choose at least one output']).forEach(t => {
    const d = document.createElement('div'); d.textContent = t; $('#aFileName').appendChild(d);
  });
  const app = $('#aSource').value === 'app';
  $('#aSrcApp').classList.toggle('hidden', !app); $('#aSrcFolder').classList.toggle('hidden', app);
  $('#aAppInfo').textContent = state.cues.length ? `${state.selected.size} of ${state.cues.length} subtitles selected (tick / untick them in the list).` : 'Nothing loaded yet.';
}
function newDeckId() { $('#aDeckId').value = String(Date.now()); $('#aDeckId').dispatchEvent(new Event('change')); }

segInit('aSourceSeg', 'aSource', () => { anki.cur = 0; scanFolder(); });
segInit('aOrderSeg', 'aOrder');
segInit('aSideSeg', null, (v) => { anki.side = v; renderAnkiPreview(); });
const setThemeSeg = segInit('aThemeSeg', null, (v) => { anki.theme = v; renderAnkiPreview(); });
if (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) { anki.theme = 'dark'; setThemeSeg('dark'); }
$('#aNewId').onclick = newDeckId;
if (!/^\d+$/.test($('#aDeckId').value.trim())) newDeckId();
if (!$('#aOutDir').value.trim() && $('#outDir').value.trim()) $('#aOutDir').value = $('#outDir').value;
['aDeckName', 'aTextFront', 'aFooter', 'aFooterFront', 'aMakeApkg', 'aMakeHtml'].forEach(id => ['input', 'change'].forEach(ev => $('#' + id).addEventListener(ev, () => { renderAnkiPreview(); updateAnkiFile(); })));
['aFolder', 'aSkipNoText'].forEach(id => $('#' + id).addEventListener('change', scanFolder));
$$('.tab').forEach(b => b.addEventListener('click', () => { if (b.dataset.tab === 'anki') renderAnkiList(); }));
// ---- saved decks: pick an existing deck (name + ID + its settings) or start a new one
function setField(id, v) {
  const el = $('#' + id);
  if (v === undefined || v === null) return;
  if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
  el.dispatchEvent(new Event('change'));
}
function fillDeckPick(decks) {
  anki.decks = decks;
  const sel = $('#aDeckPick'), id = $('#aDeckId').value.trim();
  sel.innerHTML = '<option value="">+ New deck</option>';
  decks.forEach(d => {
    const o = document.createElement('option');
    o.value = d.id; o.textContent = `${d.name}  ·  ${d.id}${d.cards ? `  ·  ${d.cards} cards` : ''}`;
    o.title = d.last_used ? 'Last built ' + d.last_used : '';
    sel.appendChild(o);
  });
  sel.value = decks.some(d => String(d.id) === id) ? id : '';
  $('#aForget').disabled = !sel.value;
}
const loadDecks = (body) => api('/api/anki/decks', body || {}).then(d => fillDeckPick(d.decks)).catch(e => toast(e.message));
$('#aDeckPick').onchange = () => {
  const d = (anki.decks || []).find(x => String(x.id) === $('#aDeckPick').value);
  $('#aForget').disabled = !d;
  if (!d) { setField('aDeckName', ''); newDeckId(); $('#aDeckName').focus(); return; }
  setField('aDeckName', d.name); setField('aDeckId', String(d.id));
  setField('aTags', d.tags); setField('aTextFront', d.text_on_front);
  setField('aFooter', d.footer); setField('aFooterFront', d.footer_on_front);
  if (d.make_apkg != null) setField('aMakeApkg', d.make_apkg);
  if (d.make_html != null) setField('aMakeHtml', d.make_html);
  if (d.order) { setField('aOrder', d.order); $$('#aOrderSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === d.order)); }
  renderAnkiPreview(); updateAnkiFile();
};
$('#aForget').onclick = () => {
  const id = $('#aDeckPick').value;
  if (id && confirm('Remove this deck from the saved list? (No files are deleted.)')) loadDecks({ forget: id });
};
// typing a different ID detaches from the saved deck
$('#aDeckId').addEventListener('input', () => fillDeckPick(anki.decks || []));
loadDecks();

const ankiBulk = (fn) => { anki.items.forEach(it => setOn(it, fn(it))); ankiSelChanged(); };
$('#aSelAll').onclick = () => ankiBulk(() => true);
$('#aSelNone').onclick = () => ankiBulk(() => false);
$('#aSelInv').onclick = () => ankiBulk(it => !isOn(it));
$('#toAnki').onclick = () => {
  $('#aSource').value = 'app'; $('#aSource').dispatchEvent(new Event('change'));
  $$('#aSourceSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === 'app'));
  $('.tab[data-tab="anki"]').click();
};
api('/api/anki/template').then(t => { anki.tpl = t; scanFolder(); }).catch(() => {});

$('#aBuild').onclick = async () => {
  const source = $('#aSource').value;
  const body = {
    source, deck_name: $('#aDeckName').value.trim(), deck_id: $('#aDeckId').value.trim(),
    order: $('#aOrder').value, tags: $('#aTags').value, text_on_front: $('#aTextFront').checked,
    out_dir: $('#aOutDir').value, skip_no_text: $('#aSkipNoText').checked,
    footer: $('#aFooter').value, footer_on_front: $('#aFooterFront').checked,
    make_apkg: $('#aMakeApkg').checked, make_html: $('#aMakeHtml').checked,
  };
  if (source === 'app') Object.assign(body, {
    ids: state.cues.filter(c => state.selected.has(c.id)).map(c => c.id),
    srt_path: $('#srtPath').value, audio_path: $('#audioPath').value, pre_ms: num('preMs'), post_ms: num('postMs'),
  });
  else { body.folder = $('#aFolder').value; body.files = anki.items.filter(isOn).map(it => it.clip); }
  const btn = $('#aBuild'); btn.disabled = true;
  try {
    const { job } = await api('/api/anki/export', body);
    $('#aProgress').classList.remove('hidden'); $('#aErrors').innerHTML = '';
    ['aOpenFile', 'aOpenHtml', 'aOpenDir'].forEach(id => $('#' + id).classList.add('hidden'));
    const poll = async () => {
      const j = await (await fetch('/api/job?id=' + job, { headers: { 'X-Token': TOKEN } })).json();
      $('#aBarFill').style.width = (j.total ? Math.round(j.done / j.total * 100) : 0) + '%';
      $('#aProgText').textContent = j.finished
        ? ((j.output || j.html) ? `Done: ${j.files.length} cards → ${[j.output, j.html].filter(Boolean).map(p => p.split(/[\\/]/).pop()).join(' + ')}` : 'Failed') + (j.errors.length ? ` · ${j.errors.length} problem(s)` : '')
        : (j.done < j.total - 1 ? `Preparing clips ${j.done} / ${j.total - 1}…` : 'Packing deck…');
      $('#aErrors').innerHTML = '';
      j.errors.slice(0, 20).forEach(m => { const li = document.createElement('li'); li.textContent = m; $('#aErrors').appendChild(li); });
      if (!j.finished) return setTimeout(poll, 300);
      btn.disabled = false;
      if (j.output || j.html) {
        $('#aBarFill').style.width = '100%'; anki.output = j.output; anki.html = j.html;
        $('#aOpenFile').classList.toggle('hidden', !j.output); $('#aOpenHtml').classList.toggle('hidden', !j.html);
        $('#aOpenDir').classList.remove('hidden');
        toast('Deck created.', 'ok');
        loadDecks();
      }
    };
    poll();
  } catch (e) { btn.disabled = false; toast(e.message); }
};
$('#aOpenFile').onclick = () => api('/api/open_folder', { path: anki.output }).catch(e => toast(e.message));
$('#aOpenHtml').onclick = () => api('/api/open_folder', { path: anki.html }).catch(e => toast(e.message));
$('#aOpenDir').onclick = () => api('/api/open_folder', { path: $('#aOutDir').value }).catch(e => toast(e.message));

// restore state from remembered paths
loadSubs().then(() => renderAnkiList()); convert();
