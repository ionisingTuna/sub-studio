const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
// state.loaded = the file fields as they were when the list was loaded (what is really on screen)
const FILE_FIELDS = ['audioPath', 'srtPath', 'srt2Path', 'shift2'];
const state = { loaded: {}, loadSeq: 0, cues: [], selected: new Set(), rows: {}, last: null, audioOk: false, playing: null, stopAt: 0 };

// ---------------------------------------------------------------- helpers
function toast(msg, kind = 'error') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 4000);
}
const APP_GONE = 'Sub Studio is not running any more. Start it again, then reload this page.';
// State of a background job. When the app stops answering, the job counts as failed (so buttons work again).
async function jobState(job) {
  for (let n = 0; n < 4; n++) {
    try {
      const r = await fetch('/api/job?id=' + job, { headers: { 'X-Token': TOKEN } });
      if (r.ok) return await r.json();
      break;
    } catch (e) { await new Promise(go => setTimeout(go, 700)); }
  }
  return { finished: true, done: 0, total: 0, errors: [APP_GONE], files: [], lines: [], log: [], output: '', html: '', stage: 'Failed', cancelled: false };
}
async function api(url, body) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': TOKEN }, body: JSON.stringify(body || {}) }); }
  catch (e) { throw new Error(APP_GONE); }
  if (r.status === 403) throw new Error('The app was restarted. Reload this page (F5).');
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}
const pad = (n, l = 2) => String(n).padStart(l, '0');
function fmt(ms) {
  const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}
const nowText = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };      // local time
const cleanText = (t) => t.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const num = (id) => Math.max(0, parseInt($('#' + id).value) || 0);

// ---------------------------------------------------------------- persistence
const keep = (el) => ssPut(el.id, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value);      // store.js
$$('[data-persist]').forEach(el => {
  const v = ssGet(el.id, null);
  if (v !== null) { if (el.type === 'checkbox') el.checked = v === '1'; else el.value = v; }
  el.addEventListener('change', () => keep(el));
});

// ---------------------------------------------------------------- tabs / browse
$$('.tab').forEach(b => b.onclick = () => {
  $$('.tab').forEach(x => x.classList.toggle('active', x === b));
  $$('.tabpane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
});
// The native file window. Says so when it needs a moment (busy computer), so nobody clicks twice.
async function browse(what) {
  const slow = setTimeout(() => toast('Waiting for the file window…', 'info'), 1200);
  try { return await api('/api/browse', what); } finally { clearTimeout(slow); }
}
// Native file / folder dialog for a field. An empty field opens the folder used last for this kind of file.
async function pickPath(kind, id) {
  const t = $('#' + id);
  try {
    const d = await browse({ kind, initial: t.value.trim() || ssGet('dir-' + kind, '') });
    if (!d.path) return '';
    ssPut('dir-' + kind, kind === 'folder' ? d.path : d.path.replace(/[^\\/]*$/, ''));
    t.value = d.path; t.dispatchEvent(new Event('change', { bubbles: true }));
    return d.path;
  } catch (e) { toast(e.message); return ''; }
}
$$('[data-browse]').forEach(b => b.onclick = () => pickPath(b.dataset.browse, b.dataset.target));

// ---------------------------------------------------------------- tab 1: subtitles list
const fileFields = () => Object.fromEntries(FILE_FIELDS.map(id => [id, $('#' + id).value.trim()]));
function emptyList() {
  state.cues = []; state.selected = new Set(); state.has2 = false; state.only2 = false;
  renderList();
  if (typeof uiSync === 'function') uiSync();                     // the start screen, ui.js
}
async function loadSubs() {
  if (typeof shStop === 'function') { shRecStop(); shStop(); }
  const srt = $('#srtPath').value.trim(), seq = ++state.loadSeq;
  if (state.dirty) {
    if (!confirm('Discard your unsaved subtitle edits?')) {       // keep what is loaded, and show its files again
      FILE_FIELDS.forEach(id => { if (id in state.loaded) { $('#' + id).value = state.loaded[id]; keep($('#' + id)); } });
      return;
    }
    clearDirty(); closeEditor();
  }
  if (typeof edReset === 'function') edReset();                   // no undo across files
  const files = fileFields();
  if (!srt) { state.loaded = files; if (state.cues.length) emptyList(); else updateCount(); return; }
  try {
    const d = await api('/api/load', { srt_path: srt, audio_path: $('#audioPath').value.trim(),
      srt2_path: $('#srt2Path').value.trim(), shift2: (parseInt($('#shift2').value) || 0) });
    if (seq !== state.loadSeq) return;                            // something else was loaded meanwhile
    const info = $('#sub2Info');
    state.has2 = !!(d.second && !d.second.error); state.only2 = false;
    if (d.second && d.second.error) { info.textContent = d.second.error; info.className = 'hint2 warn'; }
    else if (d.second) {
      const miss = d.second.total - d.second.matched, empty = d.cues.filter(c => !(c.text2 || '').trim()).length;
      info.innerHTML = '';
      info.append(`Subtitle 2: ${d.second.matched} of ${d.second.total} lines paired by time` +
        (miss ? ` · ${miss} had no partner` : '') + (d.second.shared ? ` · ${d.second.shared} clips share a long line with a neighbour` : ''));
      if (empty) {
        const a = document.createElement('button'); a.className = 'link'; a.id = 'only2';
        a.textContent = `${empty} clips without a second line`; a.title = 'Show only these in the list (click again to show all)';
        a.onclick = () => { state.only2 = !state.only2; a.classList.toggle('on', state.only2); applyFilter(); if (typeof fvRefresh === 'function') fvRefresh(); };
        info.append(' · ', a);
      }
      info.className = 'hint2 ' + (d.second.matched / Math.max(1, d.second.total) > 0.8 ? 'ok' : 'warn');
    } else { info.textContent = ''; info.className = 'hint2'; }
    const same = state.loaded.srtPath === srt && state.cues.length === d.cues.length;     // e.g. only the shift changed: keep the ticks
    if (!same) state.selected = new Set(d.cues.map(c => c.id));
    state.cues = d.cues; state.audioOk = d.audio_ok; state.last = null; state.loaded = files;
    const p = $('#player');
    p.pause(); state.playing = null; state.waiting = false;
    if (d.audio_ok) p.src = '/audio?t=' + TOKEN + '&v=' + Date.now(); else p.removeAttribute('src');
    renderList(); updatePreview();
    if (typeof vRender === 'function') vRender();
    if (!d.ffmpeg) toast('ffmpeg was not found - audio clips cannot be created until it is installed.', 'warn');
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.loaded = files; emptyList();                            // never show the old list under the new file name
    toast(e.message);
  }
}
FILE_FIELDS.forEach(id => $('#' + id).addEventListener('change', loadSubs));
$('#swapSubs').onclick = () => {
  const a = $('#srtPath'), b = $('#srt2Path');
  if (!b.value.trim()) return toast('Choose a second subtitle first.');
  [a.value, b.value] = [b.value, a.value];
  $('#shift2').value = -(parseInt($('#shift2').value) || 0) || 0;
  [a, b, $('#shift2')].forEach(keep);
  loadSubs();
};
$('#clearSub2').onclick = () => { $('#srt2Path').value = ''; keep($('#srt2Path')); loadSubs(); };

function renderList() {
  const list = $('#list'), top = list.scrollTop;
  list.innerHTML = ''; state.rows = {};
  const frag = document.createDocumentFragment();
  for (const c of state.cues) {
    const row = document.createElement('div');
    row.className = 'row' + (state.selected.has(c.id) ? ' on' : '') + (typeof ed !== 'undefined' && ed.id === c.id ? ' editing' : '');
    const clean = cleanText(c.text);
    row.innerHTML = '<div class="pick" title="Select / deselect (Shift+click for a range)"><input type="checkbox" checked><span class="num"></span></div><div class="body"><div class="time"></div><div class="txt" dir="auto"></div><div class="txt2" dir="auto"></div></div><div class="acts"><button class="mini edit" title="Edit text and timing">Edit</button><button class="mini copy" title="Copy this text">Copy</button><button class="play" title="Play this part">&#9654;</button></div>';
    $('.num', row).textContent = '#' + c.index;
    rowTime($('.time', row), c);
    $('.txt', row).innerHTML = typeof dictHtml === 'function' ? dictHtml(clean) : esc(clean);
    const clean2 = c.text2 ? cleanText(c.text2) : '';
    setTxt2(row, clean2);
    $('.pick', row).onclick = (e) => toggle(c.id, e.shiftKey);
    $('.copy', row).onclick = () => copyText(cleanText(c.text));
    $('.edit', row).onclick = () => openEditor(c.id, true);
    $('input', row).checked = state.selected.has(c.id);
    $('.play', row).onclick = () => play(c);
    row._text = (c.index + ' ' + clean + ' ' + clean2).toLowerCase();
    state.rows[c.id] = row; frag.appendChild(row);
  }
  list.appendChild(frag);
  applyFilter(); updateCount(); list.scrollTop = top;
  if (typeof fvRefresh === 'function') fvRefresh();
}
// Short time in the list (1:04 · 3.7 s); the exact one is in the tooltip and in the editor.
function rowTime(el, c) {
  const s = Math.floor(c.start / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  el.textContent = `${h ? h + ':' + pad(m) : m}:${pad(s % 60)} · ${((c.end - c.start) / 1000).toFixed(1)} s`;
  el.title = `${fmt(c.start)} → ${fmt(c.end)}`;
}
// Second line under the subtitle; when Subtitle 2 is loaded, an empty pair is shown so it can be found and fixed.
function setTxt2(row, clean2) {
  const el = $('.txt2', row);
  el.textContent = clean2 || (state.has2 ? 'no second line' : '');
  el.classList.toggle('none', !clean2);
  el.hidden = !clean2 && !state.has2;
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
  if (typeof fvSync === 'function') fvSync();
}
function toggle(id, range) {
  const will = !state.selected.has(id);
  const vis = visibleIds(), a = vis.indexOf(state.last), b = vis.indexOf(id);
  if (range && a > -1 && b > -1) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) setSel(vis[i], will); }
  else setSel(id, will);
  state.last = id; updateCount(); updatePreview();
}
function updateCount() {
  $('#count').textContent = `${state.selected.size} / ${state.cues.length} selected`;
  if (typeof sessTouch === 'function') sessTouch();
}
function applyFilter() {
  const q = $('#search').value.trim().toLowerCase();
  for (const c of state.cues) state.rows[c.id].hidden = (q && !state.rows[c.id]._text.includes(q)) || (state.only2 && !!cleanText(c.text2 || ''));
}
$('#search').addEventListener('input', () => { applyFilter(); if (typeof fvRefresh === 'function') fvRefresh(); });
$('#selAll').onclick = () => { visibleIds().forEach(id => setSel(id, true)); updateCount(); updatePreview(); };
$('#selNone').onclick = () => { visibleIds().forEach(id => setSel(id, false)); updateCount(); updatePreview(); };
$('#selInv').onclick = () => { visibleIds().forEach(id => setSel(id, !state.selected.has(id))); updateCount(); updatePreview(); };

// ---------------------------------------------------------------- audio preview
const player = $('#player');
function markPlaying() {
  for (const id in state.rows) $('.play', state.rows[id]).innerHTML = (state.playing == id && !player.paused) ? '&#10073;&#10073;' : '&#9654;';
  if (typeof fvSync === 'function') fvSync();
}
function play(c) {
  if (!state.audioOk) return toast('Choose an audio file first.', 'warn');
  if (state.playing === c.id && !player.paused) { player.pause(); return; }
  const start = Math.max(0, c.start - num('preMs')) / 1000;
  state.playing = c.id; state.stopAt = (c.end + num('postMs')) / 1000;
  playFrom(start);
}
// Play from a second. Before the file is ready, only the last request counts.
function playFrom(sec) {
  state.from = sec;
  if (player.readyState >= 1) return playNow();
  if (!state.waiting) { state.waiting = true; player.load(); }
}
function playNow() {
  state.waiting = false;
  player.currentTime = state.from;
  player.playbackRate = typeof fvRate === 'function' ? fvRate() : 1;      // slower only in One by one
  player.play().catch(e => { if (e.name !== 'AbortError') toast('This audio format cannot be previewed in the browser.', 'warn'); });
}
player.addEventListener('loadedmetadata', () => { if (state.waiting) playNow(); });
// Stop at the end of the clip. 'timeupdate' comes only about 4 times a second, so the last bit gets its own timer.
function stopAtEnd() {
  clearTimeout(state.stopTimer);
  if (state.playing === null || player.paused || state.stopAt === Infinity) return;
  const left = (state.stopAt - player.currentTime) / (player.playbackRate || 1);
  if (left <= 0.004) { state.stopAt = Infinity; player.pause(); clipEnd(); }
  else if (left < 0.6) state.stopTimer = setTimeout(stopAtEnd, left * 1000);
}
const clipEnd = () => document.dispatchEvent(new CustomEvent('clipend', { detail: state.playing }));
player.addEventListener('ended', () => { if (state.playing !== null && state.stopAt !== Infinity) { state.stopAt = Infinity; clipEnd(); } });     // clip up to the end of the file
['timeupdate', 'playing', 'seeked', 'ratechange'].forEach(ev => player.addEventListener(ev, stopAtEnd));
['pause', 'play', 'ended'].forEach(ev => player.addEventListener(ev, markPlaying));

// ---------------------------------------------------------------- file name template
function nameBody() {
  return {
    template: $('#template').value, pad: $('#pad').value, text_len: $('#textLen').value,
    audio_path: $('#audioPath').value, srt_path: $('#srtPath').value,
    srt2_path: $('#srt2Path').value.trim(), shift2: (parseInt($('#shift2').value) || 0),
    save_audio: $('#saveAudio').checked, save_text: $('#saveText').checked,
    audio_format: $('#fmt').value, text_format: $('#textFmt').value,
  };
}
const updatePreview = debounce(async () => {
  const first = state.cues.find(c => state.selected.has(c.id)) || state.cues[0];
  try {
    const d = await api('/api/preview_name', { ...nameBody(), cue: first || null, seq: 1 });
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
  if (!state.cues.length) return toast('Load a subtitle file first.');
  if (!state.selected.size) return toast('Select at least one subtitle.');
  if (!(await ensureSaved())) return;
  const ids = state.cues.filter(c => state.selected.has(c.id)).map(c => c.id);
  const btn = $('#exportBtn'); btn.disabled = true;
  try {
    const { job } = await api('/api/export', {
      ...nameBody(), ids, out_dir: $('#outDir').value, pre_ms: num('preMs'), post_ms: num('postMs'),
      overwrite: $('#overwrite').value,
    });
    $('#progress').classList.remove('hidden'); $('#openFolder').classList.add('hidden'); $('#errors').innerHTML = '';
    const poll = async () => {
      const j = await jobState(job);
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
    music: $('#tMusic').checked, dash: $('#tDash').checked, dedupe: $('#tDedupe').checked, times: $('#tTimes').checked,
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
['tSrt', 'tLayout', 'tSep', 'tJoin', 'tHtml', 'tAss', 'tBrackets', 'tMusic', 'tDash', 'tDedupe', 'tTimes'].forEach(id => {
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
const stripTags = (h) => { const d = document.createElement('div'); d.innerHTML = h.replace(/<br\s*\/?>/g, ' '); return d.textContent.replace(/\s+/g, ' ').trim(); };
// Word diff for dictation: typed vs expected -> spans like Anki (typeGood / typeBad / typeMissed)
function wordDiff(typed, expected) {
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const a = typed.split(/\s+/).filter(Boolean), b = expected.split(/\s+/).filter(Boolean);
  const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    L[i][j] = norm(a[i]) === norm(b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && norm(a[i]) === norm(b[j])) { out.push(['good', b[j]]); i++; j++; }
    else if (j < b.length && (i >= a.length || L[i][j + 1] >= L[i + 1][j])) { out.push(['missed', b[j]]); j++; }
    else { out.push(['bad', a[i]]); i++; }
  }
  return out;
}
const typeDiff = (typed, expected) => typed
  ? wordDiff(typed, expected).map(([k, w]) => `<span class="type${k[0].toUpperCase() + k.slice(1)}">${esc(w)}</span>`).join(' ')
  : `<span class="typeMissed">${esc(expected)}</span>`;
function renderTpl(tpl, f) {
  let s = tpl;
  for (let i = 0; i < 3; i++) s = s.replace(/\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (m, k, n, body) => (!!f[n] === (k === '#')) ? body : '');
  s = s.replace(/\{\{type:(\w+)\}\}/g, (m, n) => f.FrontSide !== undefined
    ? `<code id="typeans">${typeDiff(f._typed || '', stripTags(f[n] || ''))}</code>`
    : '<input id="typeans" type="text" placeholder="…" disabled>');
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
      trans: joinLines(cleanText(it.translation || '')),
      file: it.name, source: '', clip: it.name,
    }));
  }
  const audioStem = stemOf($('#audioPath').value);
  return state.cues.map(c => ({
    number: c.index, text: joinLines(cleanText(c.text)), trans: joinLines(cleanText(c.text2 || '')), file: fmt(c.start).slice(0, 8),
    focus: (typeof vocab !== 'undefined' && vocab.focus[c.id]) || '',
    source: fmt(c.start).slice(0, 8), cue: c,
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
// Tags: comma / Persian comma / ; separated (JS twin of anki.parse_tags / labels_html)
function parseTags(text) {
  const seen = new Set(), out = [];
  for (let t of String(text || '').split(/[,،;\n]+/)) {
    t = t.replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim();
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t.slice(0, 40)); }
  }
  return out;
}
const labelsHtml = (tags) => tags.map(t => `<span class="sa-tag">${esc(t)}</span>`).join('');
function renderTagChips() {
  const box = $('#aTagChips'); box.innerHTML = '';
  parseTags($('#aTags').value).forEach(t => { const s = document.createElement('span'); s.className = 'tagchip'; s.textContent = t; box.appendChild(s); });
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
// Persian / Arabic / Hebrew -> right-aligned block (JS twin of anki._rich / align.is_rtl)
const isRtl = (t) => { const r = (t.match(/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g) || []).length;
  return r > 0 && r >= (t.match(/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/g) || []).length; };
function richHtml(t, focus) {
  if (!t) return '';
  let h = esc(t).replace(/\n/g, '<br>');
  if (focus) h = h.replace(/[\p{L}\p{M}‌]+(?:['’\-][\p{L}\p{M}‌]+)*/gu,
    (m) => m.toLocaleLowerCase() === focus.toLocaleLowerCase() ? `<mark class="sa-focus">${m}</mark>` : m);
  return isRtl(t) ? `<div class="sa-rtl" dir="rtl">${h}</div>` : h;
}
function renderAnkiPreview() {
  if (!anki.tpl) return;
  const it = anki.items[anki.cur];
  const footer = linkify($('#aFooter').value);
  const f = {
    Deck: esc($('#aDeckName').value.trim() || 'My Listening Deck'),
    Sentence: it ? richHtml(it.text, it.focus) : 'Load subtitles or a clips folder to see your cards here.',
    Audio: PLAY_SVG, Translation: it ? richHtml(it.trans) : '', Number: it ? String(it.number) : '1',
    Source: it ? esc(it.source) : '', TextOnFront: $('#aTextFront').checked ? '1' : '',
    Labels: labelsHtml(parseTags($('#aTags').value)),
    Footer: footer, FooterOnFront: footer && $('#aFooterFront').checked ? '1' : '',
    Dictation: $('#aDictation').checked ? '1' : '', Focus: it && it.focus ? esc(it.focus) : '',
    _typed: it ? it.text.split(/\s+/).filter((w, k) => k % 4 !== 2).join(' ') : '',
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
      : '<div class="empty">Load audio and subtitles in <b>Cut Audio</b> first.<br><button class="btn" onclick="$(\'.tab[data-tab=cut]\').click()">Go to Cut Audio</button></div>';
  }
  const frag = document.createDocumentFragment();
  anki.items.forEach((it, i) => {
    const row = document.createElement('div');
    const on = isOn(it);
    row.className = 'arow' + (i === anki.cur ? ' cur' : '') + (on ? '' : ' off');
    row.innerHTML = '<span class="pick" title="Include / exclude this card (Shift+click for a range)"><input type="checkbox" tabindex="-1"><span class="num"></span></span><span class="txt" dir="auto"></span><span class="file"></span>';
    $('input', row).checked = on;
    $('.num', row).textContent = '#' + it.number;
    $('.txt', row).textContent = it.missing ? 'No text file — the file name will be used' : it.text;
    if (it.trans) { const t2 = document.createElement('span'); t2.className = 'txt2'; t2.dir = 'auto'; t2.textContent = it.trans; $('.txt', row).appendChild(t2); }
    if (it.missing) $('.txt', row).classList.add('missing');
    $('.file', row).textContent = it.file; $('.file', row).title = it.file;
    row.onclick = (e) => {
      if (e.target.closest('.pick')) {        // checkbox column: include / exclude
        e.preventDefault();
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
  const nf = typeof vocab !== 'undefined' ? Object.keys(vocab.focus).filter(id => state.selected.has(+id)).length : 0;
  $('#aAppInfo').textContent = state.cues.length ? `${state.selected.size} of ${state.cues.length} subtitles selected (tick / untick them in the list).` +
    (nf ? ` ${nf} have a highlighted word from the Words tab.` : '') : 'Nothing loaded yet.';
}
function newDeckId() { $('#aDeckId').value = String(Date.now()); $('#aDeckId').dispatchEvent(new Event('change')); }

segInit('aSourceSeg', 'aSource', () => { anki.cur = 0; scanFolder(); });
segInit('aOrderSeg', 'aOrder');
segInit('aSideSeg', null, (v) => { anki.side = v; renderAnkiPreview(); });
const setThemeSeg = segInit('aThemeSeg', null, (v) => { anki.theme = v; renderAnkiPreview(); });
document.addEventListener('themechange', (e) => { anki.theme = e.detail.dark ? 'dark' : 'light'; setThemeSeg(anki.theme); renderAnkiPreview(); });
if (document.documentElement.dataset.theme === 'dark') { anki.theme = 'dark'; setThemeSeg('dark'); }
$('#aNewId').onclick = newDeckId;
if (!/^\d+$/.test($('#aDeckId').value.trim())) newDeckId();
if (!$('#aOutDir').value.trim() && $('#outDir').value.trim()) $('#aOutDir').value = $('#outDir').value;
['aTags'].forEach(id => ['input', 'change'].forEach(ev => $('#' + id).addEventListener(ev, () => { renderTagChips(); renderAnkiPreview(); })));
renderTagChips();
['aDeckName', 'aTextFront', 'aDictation', 'aFooter', 'aFooterFront', 'aMakeApkg', 'aMakeHtml'].forEach(id => ['input', 'change'].forEach(ev => $('#' + id).addEventListener(ev, () => { renderAnkiPreview(); updateAnkiFile(); })));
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
  setField('aTags', d.tags); setField('aTextFront', d.text_on_front); setField('aDictation', d.dictation);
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
  if (source === 'app' && !(await ensureSaved())) return;
  const body = {
    source, deck_name: $('#aDeckName').value.trim(), deck_id: $('#aDeckId').value.trim(),
    order: $('#aOrder').value, tags: $('#aTags').value, text_on_front: $('#aTextFront').checked, dictation: $('#aDictation').checked,
    out_dir: $('#aOutDir').value, skip_no_text: $('#aSkipNoText').checked,
    footer: $('#aFooter').value, footer_on_front: $('#aFooterFront').checked,
    make_apkg: $('#aMakeApkg').checked, make_html: $('#aMakeHtml').checked,
  };
  if (source === 'app') Object.assign(body, {
    ids: state.cues.filter(c => state.selected.has(c.id)).map(c => c.id),
    srt_path: $('#srtPath').value, audio_path: $('#audioPath').value, pre_ms: num('preMs'), post_ms: num('postMs'),
    srt2_path: $('#srt2Path').value.trim(), shift2: (parseInt($('#shift2').value) || 0),
    focus: typeof vocab !== 'undefined' ? vocab.focus : {},
  });
  else { body.folder = $('#aFolder').value; body.files = anki.items.filter(isOn).map(it => it.clip); }
  const btn = $('#aBuild'); btn.disabled = true;
  try {
    const { job } = await api('/api/anki/export', body);
    $('#aProgress').classList.remove('hidden'); $('#aErrors').innerHTML = '';
    ['aOpenFile', 'aOpenHtml', 'aOpenDir'].forEach(id => $('#' + id).classList.add('hidden'));
    const poll = async () => {
      const j = await jobState(job);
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
const dirOf = (p) => p.replace(/[\\/][^\\/]*$/, '');
const openDeckDir = () => {
  const p = anki.output || anki.html ? dirOf(anki.output || anki.html) : $('#aOutDir').value.trim();
  if (!p) return toast('Choose an output folder first.', 'warn');
  api('/api/open_folder', { path: p }).catch(e => toast(e.message));
};
$('#aOpenDir').onclick = openDeckDir;
$('#aOutOpen').onclick = () => {
  const p = $('#aOutDir').value.trim();
  if (!p) return toast('Choose an output folder first.', 'warn');
  api('/api/open_folder', { path: p }).catch(e => toast(e.message));
};

// A reload continues with the same files. Opening the app anew starts empty; session.js offers "Continue".
const freshStart = (() => { try { const f = !sessionStorage.getItem('ss:open'); sessionStorage.setItem('ss:open', '1'); return f; } catch (e) { return false; } })();
if (freshStart) {
  const last = fileFields();
  if (last.audioPath || last.srtPath) ssPut('lastFiles', JSON.stringify(last));
  [...FILE_FIELDS, 'refPath'].forEach(id => { $('#' + id).value = id === 'shift2' ? '0' : ''; keep($('#' + id)); });
}
const appReady = loadSubs().then(() => renderAnkiList()); convert();

// ---------------------------------------------------------------- listening drill MP3
$('#dMake').onclick = async () => {
  if (!state.cues.length) return toast('Load a subtitle file first.');
  if (!state.selected.size) return toast('Select at least one subtitle.');
  if (!$('#outDir').value.trim()) return toast('Choose an output folder (Files).');
  if (!(await ensureSaved())) return;
  const btn = $('#dMake'); btn.disabled = true; $('#dOpen').classList.add('hidden');
  try {
    const { job } = await api('/api/drill', {
      ids: state.cues.filter(c => state.selected.has(c.id)).map(c => c.id),
      srt_path: $('#srtPath').value, audio_path: $('#audioPath').value, out_dir: $('#outDir').value,
      srt2_path: $('#srt2Path').value.trim(), shift2: (parseInt($('#shift2').value) || 0),
      pre_ms: num('preMs'), post_ms: num('postMs'), repeats: $('#dRepeats').value, gap: $('#dGap').value,
      slow: $('#dSlow').checked, order: $('#dRandom').checked ? 'random' : 'order',
    });
    const poll = async () => {
      const j = await jobState(job);
      $('#dStatus').className = 'hint2';
      if (!j.finished) { $('#dStatus').textContent = `Building ${j.done} / ${j.total}…`; return setTimeout(poll, 400); }
      btn.disabled = false;
      if (j.output) {
        const m = Math.floor(j.duration / 60), s = j.duration % 60;
        $('#dStatus').textContent = `Done: ${j.output.split(/[\\/]/).pop()} (${m}:${String(s).padStart(2, '0')})` + (j.errors.length ? ` · ${j.errors.length} skipped` : '');
        $('#dStatus').className = 'hint2 ok';
        const o = $('#dOpen'); o.classList.remove('hidden'); o.onclick = () => api('/api/open_folder', { path: j.output }).catch(e => toast(e.message));
      } else { $('#dStatus').textContent = j.errors.join(' · '); $('#dStatus').className = 'hint2 warn'; }
    };
    poll();
  } catch (e) { toast(e.message); btn.disabled = false; }
};

// ---------------------------------------------------------------- offline translation (NLLB) -> second subtitle
let trlLoaded = false, trlJob = null;
async function trlInit() {
  if (trlLoaded) return;
  $('#trlSrc').innerHTML = $('#trlTgt').innerHTML = '<option value="">Loading…</option>';
  try {
    const st = await api('/api/tr/status', {});
    const opts = st.nllb.langs.map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
    $('#trlSrc').innerHTML = opts; $('#trlTgt').innerHTML = opts;
    $('#trlSrc').value = ssGet('trlSrc', 'no'); $('#trlTgt').value = ssGet('trlTgt', 'fa');
    ['trlSrc', 'trlTgt'].forEach(id => $('#' + id).addEventListener('change', () => keep($('#' + id))));
    if (!st.nllb.cached) $('#trlStatus').textContent = 'The first translation downloads the model (~620 MB).';
    trlLoaded = true;
  } catch (e) { toast(e.message); }
}
$('#trlBox').addEventListener('toggle', () => { if ($('#trlBox').open) trlInit(); });
$('#trlGo').onclick = async () => {
  if (!$('#srtPath').value.trim()) return toast('Choose the first subtitle first.');
  if (!trlLoaded) return toast('The languages are still loading. Try again in a moment.', 'warn');
  if (!(await ensureSaved())) return;
  const forSrt = $('#srtPath').value.trim();
  const py = $('#trPython') ? $('#trPython').value : '';
  try {
    const { job } = await api('/api/tr/translate', { srt_path: $('#srtPath').value.trim(), src: $('#trlSrc').value, tgt: $('#trlTgt').value,
      python: py, device: $('#trDevice') && $('#trDevice').value === 'cuda' ? 'cuda' : 'cpu' });
    trlJob = job; $('#trlGo').disabled = true; $('#trlCancel').classList.remove('hidden');
    const poll = async () => {
      const j = await jobState(job);
      const last = j.lines && j.lines.length ? j.lines[j.lines.length - 1].t : '';
      $('#trlStatus').className = 'hint2';
      if (!j.finished) {
        $('#trlStatus').textContent = j.duration ? `${j.stage} ${j.pos} / ${j.duration}` + (last ? ` · ${last}` : '') : j.stage;
        return setTimeout(poll, 500);
      }
      $('#trlGo').disabled = false; $('#trlCancel').classList.add('hidden'); trlJob = null;
      if (j.srt) {
        $('#trlStatus').textContent = `Done: ${j.count} lines → ${j.srt.split(/[\\/]/).pop()}`; $('#trlStatus').className = 'hint2 ok';
        if ($('#srtPath').value.trim() !== forSrt) return toast('Translation ready: ' + j.srt + '. Another file is open now, so it was not added here.', 'ok');
        $('#srt2Path').value = j.srt; keep($('#srt2Path')); $('#shift2').value = 0; keep($('#shift2'));
        loadSubs();
      } else { $('#trlStatus').textContent = j.errors.join(' · '); $('#trlStatus').className = 'hint2 warn'; }
    };
    poll();
  } catch (e) { toast(e.message); }
};
$('#trlCancel').onclick = () => { if (trlJob) api('/api/tr/cancel', { job: trlJob }).catch(() => {}); };

// ---------------------------------------------------------------- export for Sentence Lab
$('#ntMake').onclick = async () => {
  if (!state.cues.length) return toast('Load a subtitle file first.');
  if (!state.selected.size) return toast('Select at least one subtitle.');
  const ntDir = $('#ntOutDir').value.trim() || $('#outDir').value.trim();
  if (!ntDir) return toast('Choose where to save the file (Save to, or the Output folder in Files).');
  const nm = $('#ntName').value.trim();
  if (!$('#ntLevel').value && /^(10|[1-9])$/.test(nm) && confirm(`“${nm}” is in the File name box, and no Level is chosen.\n\nUse ${nm} as the Level instead?`)) {
    $('#ntLevel').value = nm; keep($('#ntLevel')); $('#ntName').value = '';
  }
  if (!(await ensureSaved())) return;
  const btn = $('#ntMake'); btn.disabled = true; $('#ntDone').classList.add('hidden');
  try {
    const { job } = await api('/api/nt/export', {
      ids: state.cues.filter(c => state.selected.has(c.id)).map(c => c.id),
      srt_path: $('#srtPath').value, audio_path: $('#audioPath').value, out_dir: ntDir,
      srt2_path: $('#srt2Path').value.trim(), shift2: (parseInt($('#shift2').value) || 0),
      pre_ms: num('preMs'), post_ms: num('postMs'), audio: $('#ntAudio').checked,
      tags: $('#ntTags').value, level: $('#ntLevel').value, file_name: $('#ntName').value,
    });
    const poll = async () => {
      const j = await jobState(job);
      $('#ntStatus').className = 'hint2';
      if (!j.finished) { $('#ntStatus').textContent = `Preparing ${j.done} / ${j.total}…`; return setTimeout(poll, 400); }
      btn.disabled = false;
      if (j.output) {
        const lvl = $('#ntLevel').value;
        $('#ntStatus').textContent = `Done: ${j.count} sentences` + ($('#ntAudio').checked ? `, ${j.audio} clips` : '')
          + ` · ${lvl ? 'level ' + lvl : 'no level'}` + (j.errors.length ? ` · ${j.errors.length} problems` : '') + '. In Sentence Lab: Import → choose this file:';
        $('#ntStatus').className = 'hint2 ok';
        $('#ntPath').textContent = j.output; $('#ntPath').title = j.output; $('#ntDone').classList.remove('hidden');
        $('#ntOpen').onclick = () => api('/api/open_folder', { path: j.output, select: true }).catch(e => toast(e.message));
        $('#ntCopy').onclick = () => copyText(j.output);
      } else { $('#ntStatus').textContent = j.errors.join(' · '); $('#ntStatus').className = 'hint2 warn'; }
    };
    poll();
  } catch (e) { toast(e.message); btn.disabled = false; }
};

// ---------------------------------------------------------------- cut by the times of another SRT
$('#retimeGo').onclick = async () => {
  const ref = $('#refPath').value.trim(), srt = $('#srtPath').value.trim();
  if (!srt) return toast('Choose Subtitle 1 first (its text is used).');
  if (!ref) return toast('Choose the SRT whose times you want.');
  if (!(await ensureSaved())) return;
  try {
    const d = await api('/api/retime', { srt_path: srt, ref_path: ref, srt2_path: $('#srt2Path').value.trim(), shift2: (parseInt($('#shift2').value) || 0) });
    $('#srtPath').value = d.path; keep($('#srtPath'));
    if (d.path2) { $('#srt2Path').value = d.path2; $('#shift2').value = 0; keep($('#srt2Path')); keep($('#shift2')); }
    await loadSubs();
    $('#retimeInfo').textContent = `${d.count} of ${d.ref} time ranges got text` + (d.words ? ' (placed word by word)' : '') +
      ` → ${d.path.split(/[\\/]/).pop()}` + (d.path2 ? ` + ${d.path2.split(/[\\/]/).pop()}` : '');
    $('#retimeInfo').className = 'hint2 ' + (d.count / Math.max(1, d.ref) > 0.8 ? 'ok' : 'warn');
  } catch (e) { toast(e.message); }
};
