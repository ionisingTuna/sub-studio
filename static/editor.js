// Subtitle editor in the Cut Audio tab: waveform, drag start / end, edit text, split, merge, delete.
// Edits stay in memory (state.dirty) until "Save SRT" writes <name>.edited.srt next to the original.
// Uses helpers from app.js: $, $$, api, toast, state, player, fmt, cleanText, renderList, keep, loadSubs,
// updateCount, updatePreview, markPlaying.
'use strict';
const ed = { id: null, view: [0, 1], peaks: [], playhead: null, drag: null, reqId: 0 };
const PAD_MS = 1500, MIN_MS = 100;
const edCue = () => state.cues.find(c => c.id === ed.id);
const edIdx = () => state.cues.findIndex(c => c.id === ed.id);

function markDirty(second) {
  state.dirty = true;
  if (second) state.dirty2 = true;
  ['dirty', 'saveSrt', 'revertSrt'].forEach(id => $('#' + id).classList.remove('hidden'));
  if (typeof sessTouch === 'function') sessTouch();
}
function clearDirty() {
  state.dirty = false; state.dirty2 = false;
  ['dirty', 'saveSrt', 'revertSrt'].forEach(id => $('#' + id).classList.add('hidden'));
}
function updateRow(c) {
  const r = state.rows[c.id];
  if (!r) return;
  $('.time', r).textContent = `${fmt(c.start)} → ${fmt(c.end)}  ·  ${((c.end - c.start) / 1000).toFixed(1)}s`;
  $('.txt', r).innerHTML = typeof dictHtml === 'function' ? dictHtml(cleanText(c.text)) : esc(cleanText(c.text));
  setTxt2(r, cleanText(c.text2 || ''));
  r._text = (c.index + ' ' + cleanText(c.text) + ' ' + cleanText(c.text2 || '')).toLowerCase();
}

async function openEditor(id) {
  if (!state.audioOk) return toast('Choose the audio file first — the editor needs it for the waveform.', 'warn');
  ed.id = id; ed.playhead = null;
  const c = edCue(); if (!c) return;
  $$('.row.editing').forEach(r => r.classList.remove('editing'));
  $('#editor').classList.remove('hidden');
  if (state.rows[id]) { state.rows[id].classList.add('editing'); state.rows[id].scrollIntoView({ block: 'nearest' }); }
  $('#edTitle').textContent = '#' + c.index;
  $('#edText').value = c.text; $('#edText2').value = c.text2 || '';
  ed.view = [Math.max(0, c.start - PAD_MS), c.end + PAD_MS];
  ed.peaks = []; edDraw();
  const req = ++ed.reqId, canvas = $('#edWave');
  try {
    const d = await api('/api/peaks', { start: ed.view[0], end: ed.view[1], buckets: Math.max(200, Math.round(canvas.clientWidth / 2)) });
    if (req === ed.reqId) { ed.peaks = d.peaks; edDraw(); }
  } catch (e) { toast(e.message); }
}
function closeEditor() {
  ed.id = null; $('#editor').classList.add('hidden');
  $$('.row.editing').forEach(r => r.classList.remove('editing'));
}

// ---- drawing
const msToX = (ms, w) => (ms - ed.view[0]) / (ed.view[1] - ed.view[0]) * w;
const xToMs = (x, w) => Math.round(ed.view[0] + x / w * (ed.view[1] - ed.view[0]));
function edDraw() {
  const cv = $('#edWave'), c = edCue();
  if (!c || $('#editor').classList.contains('hidden')) return;
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  const css = getComputedStyle(document.body), accent = css.getPropertyValue('--accent').trim() || '#5b5bf0';
  const muted = css.getPropertyValue('--muted').trim() || '#888', line = css.getPropertyValue('--line').trim() || '#ddd';
  // neighbours
  const i = edIdx();
  [state.cues[i - 1], state.cues[i + 1]].forEach(n => {
    if (!n) return;
    g.fillStyle = line; g.globalAlpha = 0.5;
    g.fillRect(msToX(n.start, w), 0, msToX(n.end, w) - msToX(n.start, w), h); g.globalAlpha = 1;
  });
  // selection
  const xs = msToX(c.start, w), xe = msToX(c.end, w);
  g.fillStyle = accent; g.globalAlpha = 0.13; g.fillRect(xs, 0, xe - xs, h); g.globalAlpha = 1;
  // waveform
  const n = ed.peaks.length, mid = h / 2;
  for (let k = 0; k < n; k++) {
    const x = k / n * w, ms = xToMs(x, w), v = Math.max(0.02, ed.peaks[k]) * (h / 2 - 6);
    g.fillStyle = ms >= c.start && ms <= c.end ? accent : muted;
    g.globalAlpha = ms >= c.start && ms <= c.end ? 0.95 : 0.45;
    g.fillRect(x, mid - v, Math.max(1, w / n - 0.6), v * 2);
  }
  g.globalAlpha = 1;
  if (!n) { g.fillStyle = muted; g.font = '12px system-ui'; g.fillText('Loading waveform…', 10, 18); }
  // handles
  [[xs, 'start'], [xe, 'end']].forEach(([x]) => {
    g.fillStyle = accent; g.fillRect(x - 1.5, 0, 3, h);
    g.beginPath(); g.roundRect ? g.roundRect(x - 5, mid - 14, 10, 28, 4) : g.rect(x - 5, mid - 14, 10, 28); g.fill();
  });
  // playhead marker + live position
  if (ed.playhead !== null) { g.fillStyle = '#f59e0b'; g.fillRect(msToX(ed.playhead, w) - 1, 0, 2, h); }
  if (!player.paused) { const p = player.currentTime * 1000; if (p >= ed.view[0] && p <= ed.view[1]) { g.fillStyle = '#ef4444'; g.fillRect(msToX(p, w) - 1, 0, 2, h); } }
  $('#edTimes').textContent = `${fmt(c.start)} → ${fmt(c.end)} · ${((c.end - c.start) / 1000).toFixed(2)} s`;
}
(function loop() { if (ed.id !== null && !player.paused) edDraw(); requestAnimationFrame(loop); })();
window.addEventListener('resize', () => edDraw());

function playRange(s, e) {
  state.playing = ed.id; state.stopAt = e / 1000;
  const go = () => { player.currentTime = Math.max(0, s) / 1000; player.play().catch(() => toast('This audio cannot be previewed in the browser.', 'warn')); };
  player.readyState >= 1 ? go() : (player.addEventListener('loadedmetadata', go, { once: true }), player.load());
}

// ---- mouse: drag the edges, click to play from a point
const cv = $('#edWave');
cv.addEventListener('mousedown', (e) => {
  const c = edCue(); if (!c) return;
  const r = cv.getBoundingClientRect(), x = e.clientX - r.left, w = r.width;
  const ds = Math.abs(x - msToX(c.start, w)), de = Math.abs(x - msToX(c.end, w));
  if (Math.min(ds, de) <= 8) { ed.drag = ds <= de ? 'start' : 'end'; e.preventDefault(); return; }
  ed.playhead = xToMs(x, w); edDraw();
  playRange(ed.playhead, ed.playhead < c.end ? c.end : ed.view[1]);
});
window.addEventListener('mousemove', (e) => {
  const r = cv.getBoundingClientRect(), x = Math.min(Math.max(0, e.clientX - r.left), r.width);
  if (!ed.drag) { if (ed.id !== null && e.target === cv) { const c = edCue(); cv.style.cursor = c && Math.min(Math.abs(x - msToX(c.start, r.width)), Math.abs(x - msToX(c.end, r.width))) <= 8 ? 'ew-resize' : 'crosshair'; } return; }
  const c = edCue(), ms = xToMs(x, r.width);
  if (ed.drag === 'start') c.start = Math.max(0, Math.min(ms, c.end - MIN_MS)); else c.end = Math.max(ms, c.start + MIN_MS);
  updateRow(c); markDirty(); edDraw();
});
window.addEventListener('mouseup', () => {
  if (!ed.drag) return;
  const c = edCue(), which = ed.drag; ed.drag = null;
  if (which === 'start') playRange(c.start, Math.min(c.end, c.start + 1500)); else playRange(Math.max(c.start, c.end - 1500), c.end);
});

// ---- buttons
$$('[data-n]').forEach(b => b.onclick = () => {
  const c = edCue(); if (!c) return;
  const [k, d] = b.dataset.n.split(':');
  if (k === 'start') c.start = Math.max(0, Math.min(c.start + +d, c.end - MIN_MS)); else c.end = Math.max(c.start + MIN_MS, c.end + +d);
  updateRow(c); markDirty(); edDraw();
  k === 'start' ? playRange(c.start, Math.min(c.end, c.start + 1500)) : playRange(Math.max(c.start, c.end - 1500), c.end);
});
$('#edPlay').onclick = () => { const c = edCue(); if (c) playRange(c.start, c.end); };
$('#edClose').onclick = closeEditor;
$('#edText').addEventListener('input', () => { const c = edCue(); if (!c) return; c.text = $('#edText').value; updateRow(c); markDirty(); });
$('#edText2').addEventListener('input', () => { const c = edCue(); if (!c) return; c.text2 = $('#edText2').value; updateRow(c); markDirty(true); });
function edMove(d) { const i = edIdx() + d; if (i >= 0 && i < state.cues.length) { openEditor(state.cues[i].id); } }
$('#edPrev').onclick = () => edMove(-1);
$('#edNext').onclick = () => edMove(1);
const newId = () => state.cues.reduce((m, c) => Math.max(m, c.id), -1) + 1;
$('#edSplit').onclick = () => {
  const c = edCue(), ta = $('#edText'), pos = ta.selectionStart;
  const a = c.text.slice(0, pos).trim(), b = c.text.slice(pos).trim();
  if (!a || !b) return toast('Put the text cursor where the subtitle should be split.', 'warn');
  let t = ed.playhead;
  if (t === null || t <= c.start + MIN_MS || t >= c.end - MIN_MS) t = Math.round(c.start + (c.end - c.start) * (a.length / (a.length + b.length)));
  const n = { id: newId(), index: c.index, start: t, end: c.end, text: b, text2: '' };
  c.end = t; c.text = a;
  state.cues.splice(edIdx() + 1, 0, n);
  if (state.selected.has(c.id)) state.selected.add(n.id);
  markDirty(); renderList(); openEditor(c.id);
};
$('#edMerge').onclick = () => {
  const i = edIdx(), c = state.cues[i], n = state.cues[i + 1];
  if (!n) return toast('This is the last subtitle.', 'warn');
  c.end = Math.max(c.end, n.end); c.text = c.text.trim() + '\n' + n.text.trim();
  c.text2 = [c.text2, n.text2].filter(Boolean).join('\n');
  state.cues.splice(i + 1, 1); state.selected.delete(n.id);
  markDirty(); renderList(); openEditor(c.id);
};
$('#edDelete').onclick = () => {
  const i = edIdx(); if (i < 0) return;
  const [c] = state.cues.splice(i, 1); state.selected.delete(c.id);
  markDirty(); renderList(); updateCount();
  const next = state.cues[Math.min(i, state.cues.length - 1)];
  next ? openEditor(next.id) : closeEditor();
};
document.addEventListener('keydown', (e) => {
  if (ed.id === null) return;
  if (e.key === 'Escape') closeEditor();
  else if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); edMove(1); }
  else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); edMove(-1); }
  else if (e.ctrlKey && e.key === ' ') { e.preventDefault(); $('#edPlay').click(); }
});

// ---- save / revert
async function saveSrt() {
  const d = await api('/api/save_srt', { srt_path: $('#srtPath').value.trim(),
    srt2_path: $('#srt2Path').value.trim(), save_text2: !!state.dirty2,
    cues: state.cues.map(c => ({ start: c.start, end: c.end, text: c.text, text2: c.text2 || '' })) });
  const keepSel = new Set(state.cues.filter(c => state.selected.has(c.id)).map(c => c.start));
  clearDirty(); closeEditor();
  $('#srtPath').value = d.path; keep($('#srtPath'));
  if (d.path2) { $('#srt2Path').value = d.path2; $('#shift2').value = 0; keep($('#srt2Path')); keep($('#shift2')); }
  await loadSubs();
  state.cues.forEach(c => setSel(c.id, keepSel.has(c.start))); updateCount(); updatePreview();
  toast(`Saved ${d.count} subtitles to ${d.path.split(/[\\/]/).pop()}` + (d.path2 ? ` and the second lines to ${d.path2.split(/[\\/]/).pop()}` : ''), 'ok');
  return d.path;
}
async function ensureSaved() {          // called before export / Anki / drill
  if (!state.dirty) return true;
  try { await saveSrt(); return true; } catch (e) { toast(e.message); return false; }
}
$('#saveSrt').onclick = () => saveSrt().catch(e => toast(e.message));
$('#revertSrt').onclick = () => { if (confirm('Drop all unsaved edits?')) { clearDirty(); closeEditor(); loadSubs(); } };
window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('themechange', () => { if (ed.id !== null) edDraw(); });     // the waveform uses the theme colours
