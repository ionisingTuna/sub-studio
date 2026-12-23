// Subtitle editor in the Cut Audio tab: waveform, drag start / end, edit text, split, merge, delete, undo.
// Every change calls edSnap() first (undo) and then markDirty(second): `second` = the second lines must be
// written too. When times or the number of subtitles change, pairing Subtitle 2 again by time could move its lines.
// Edits stay in memory (state.dirty) until "Save SRT" writes <name>.edited.srt next to the original.
// Uses helpers from app.js: $, $$, api, toast, state, player, fmt, cleanText, renderList, keep, loadSubs,
// updateCount, updatePreview, markPlaying.
'use strict';
const ed = { id: null, view: [0, 1], peaks: [], playhead: null, drag: null, reqId: 0, undo: [] };
const PAD_MS = 1500, MIN_MS = 100, UNDO_MAX = 60;
const edCue = () => state.cues.find(c => c.id === ed.id);
const edIdx = () => state.cues.findIndex(c => c.id === ed.id);

const edHas2 = () => state.cues.some(c => (c.text2 || '').trim());
const edEnd = () => (player.duration > 0 && isFinite(player.duration) ? Math.round(player.duration * 1000) : Infinity);

// ---- undo
// tag: repeated changes of one kind (typing in one box, nudging one edge) are one step
function edSnap(tag) {
  const last = ed.undo[ed.undo.length - 1];
  if (tag && last && last.tag === tag) return;
  ed.undo.push({ tag, cues: state.cues.map(c => ({ ...c })), selected: [...state.selected], id: ed.id, fv: typeof fv !== 'undefined' ? fv.id : null,
    dirty: !!state.dirty, dirty2: !!state.dirty2 });
  if (ed.undo.length > UNDO_MAX) ed.undo.shift();
  edUndoBtn();
}
function edReset() { ed.undo = []; edUndoBtn(); }
function edUndoBtn() { $('#edUndo').disabled = $('#undoEdit').disabled = !ed.undo.length; }
function edUndo() {
  const s = ed.undo.pop();
  if (!s) return;
  state.cues.splice(0, state.cues.length, ...s.cues);          // same array: the Words tab keeps its chosen words
  state.selected = new Set(s.selected);
  if (typeof fv !== 'undefined') fv.id = s.fv;
  const open = ed.id !== null && (state.cues.some(c => c.id === s.id) ? s.id : state.cues.some(c => c.id === ed.id) ? ed.id : null);
  const rest = ed.undo;
  if (s.dirty) { markDirty(); state.dirty2 = s.dirty2; } else { clearDirty(); if (typeof sessTouch === 'function') sessTouch(); }
  ed.undo = rest; if (typeof vocab !== 'undefined') vocab.stale = true;
  renderList();
  if (open !== false && open !== null) openEditor(open); else closeEditor();
  updatePreview(); edUndoBtn();
}

function markDirty(second) {
  state.dirty = true;
  if (typeof vocab !== 'undefined') vocab.stale = true;
  if (second) state.dirty2 = true;
  ['dirty', 'saveSrt', 'revertSrt', 'undoEdit'].forEach(id => $('#' + id).classList.remove('hidden'));
  if (typeof sessTouch === 'function') sessTouch();
}
function clearDirty() {
  state.dirty = false; state.dirty2 = false;
  ['dirty', 'saveSrt', 'revertSrt', 'undoEdit'].forEach(id => $('#' + id).classList.add('hidden'));
  edReset();
}
function updateRow(c) {
  const r = state.rows[c.id];
  if (!r) return;
  rowTime($('.time', r), c);
  $('.txt', r).innerHTML = typeof dictHtml === 'function' ? dictHtml(cleanText(c.text)) : esc(cleanText(c.text));
  setTxt2(r, cleanText(c.text2 || ''));
  r._text = (c.index + ' ' + cleanText(c.text) + ' ' + cleanText(c.text2 || '')).toLowerCase();
  if (typeof fv !== 'undefined' && fv.id === c.id) fvRefresh();       // One by one shows the same subtitle
}
// Numbers follow the order after a split / merge / delete, as they will in the saved file.
const renumber = () => state.cues.forEach((c, i) => { c.index = i + 1; });

// Without audio the text can still be edited; the waveform and Play are hidden.
function openEditor(id, focus) {
  shRecStop(); shStop();
  if (ed.id !== null && !player.paused && state.playing === ed.id && id !== ed.id) player.pause();
  ed.id = id; ed.playhead = null; ed.drag = null;
  const c = edCue(); if (!c) return closeEditor();
  const box = $('#editor'), view = fvOpenNow();                 // inside One by one while that is open, else above the list
  if (view && box.parentElement !== $('#fvSlot')) $('#fvSlot').append(box);
  if (!view && box.parentElement === $('#fvSlot')) $('#focusView').before(box);
  $$('.row.editing').forEach(r => r.classList.remove('editing'));
  $('#editor').classList.remove('hidden'); $('#editor').classList.toggle('noaudio', !state.audioOk);
  if (state.rows[id]) { state.rows[id].classList.add('editing'); state.rows[id].scrollIntoView({ block: 'nearest' }); }
  $('#edTitle').textContent = '#' + c.index;
  $('#edText').value = c.text; $('#edText2').value = c.text2 || '';
  $('#edPrev').disabled = !edNear(-1); $('#edNext').disabled = !edNear(1); $('#edMerge').disabled = edIdx() === state.cues.length - 1;
  if (view) { fv.id = id; fvRefresh(); }
  edView(); edUndoBtn();
  if (focus) { const t = $('#edText'); t.focus({ preventScroll: true }); t.setSelectionRange(t.value.length, t.value.length); }
}
// Load the waveform around the subtitle.
async function edView() {
  const c = edCue(); if (!c) return;
  ed.view = [Math.max(0, c.start - PAD_MS), Math.max(c.end + PAD_MS, c.start + MIN_MS)];
  ed.peaks = []; edDraw();
  if (!state.audioOk) return;
  const req = ++ed.reqId, canvas = $('#edWave');
  try {
    const d = await api('/api/peaks', { start: ed.view[0], end: ed.view[1], buckets: Math.max(200, Math.round(canvas.clientWidth / 2)) });
    if (req === ed.reqId) { ed.peaks = d.peaks; edDraw(); }
  } catch (e) { toast(e.message); }
}
// After an edge was moved: show the part around it again when it left the picture or sits at its border.
function edFollow() {
  const c = edCue(); if (!c) return;
  const near = (ed.view[1] - ed.view[0]) * 0.04;
  if ((c.start < ed.view[0] + near && ed.view[0] > 0) || c.end > ed.view[1] - near) edView();
}
function closeEditor() {
  if (ed.id !== null && !player.paused && state.playing === ed.id) player.pause();
  ed.id = null; ed.drag = null; $('#editor').classList.add('hidden');
  $$('.row.editing').forEach(r => r.classList.remove('editing'));
  fvRefresh();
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
  if (!n && state.audioOk) { g.fillStyle = muted; g.font = '12px system-ui'; g.fillText('Loading waveform…', 10, 18); }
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
  if (!state.audioOk) return;
  state.playing = ed.id; state.stopAt = e / 1000;
  playFrom(Math.max(0, s) / 1000);
}
const edPreview = (k, c) => (k === 'start' ? playRange(c.start, Math.min(c.end, c.start + 1500)) : playRange(Math.max(c.start, c.end - 1500), c.end));

// ---- mouse: drag the edges, click to play from a point
const cv = $('#edWave');
cv.addEventListener('mousedown', (e) => {
  const c = edCue(); if (!c || e.button !== 0) return;
  const r = cv.getBoundingClientRect(), x = e.clientX - r.left, w = r.width;
  const ds = Math.abs(x - msToX(c.start, w)), de = Math.abs(x - msToX(c.end, w));
  if (Math.min(ds, de) <= 8) {
    const which = ds < de || (ds === de && x < msToX(c.start, w)) ? 'start' : 'end';
    ed.drag = { which, off: x - msToX(c[which], w), moved: false };       // off: the edge does not jump to the pointer
    e.preventDefault(); return;
  }
  ed.playhead = xToMs(x, w); edDraw();
  playRange(ed.playhead, ed.playhead < c.end ? c.end : ed.view[1]);
});
window.addEventListener('mousemove', (e) => {
  const r = cv.getBoundingClientRect(), x = Math.min(Math.max(0, e.clientX - r.left), r.width);
  if (!ed.drag) { if (ed.id !== null && e.target === cv) { const c = edCue(); cv.style.cursor = c && Math.min(Math.abs(x - msToX(c.start, r.width)), Math.abs(x - msToX(c.end, r.width))) <= 8 ? 'ew-resize' : 'crosshair'; } return; }
  const c = edCue(), d = ed.drag; if (!c) { ed.drag = null; return; }
  let ms = xToMs(x - d.off, r.width);
  const i = edIdx(), snap = 6 / r.width * (ed.view[1] - ed.view[0]);      // sticks to the edges of the neighbours
  [state.cues[i - 1] && state.cues[i - 1].end, state.cues[i + 1] && state.cues[i + 1].start].forEach(t => { if (t !== undefined && Math.abs(ms - t) <= snap) ms = t; });
  edEdge(c, d.which, ms, () => { if (!d.moved) { d.moved = true; edSnap(); } });
});
window.addEventListener('mouseup', () => {
  if (!ed.drag) return;
  const c = edCue(), d = ed.drag; ed.drag = null;
  if (!c) return;
  if (d.moved) edFollow();
  edPreview(d.which, c);
});
// Move one edge (kept inside the audio, never shorter than MIN_MS). before() runs only when something changes.
function edEdge(c, which, ms, before) {
  ms = which === 'start' ? Math.max(0, Math.min(ms, c.end - MIN_MS)) : Math.max(Math.min(ms, Math.max(edEnd(), c.end)), c.start + MIN_MS);
  if (ms === c[which]) return;
  before(); c[which] = ms;
  updateRow(c); markDirty(edHas2()); edDraw();
}

// ---- buttons
$$('[data-n]').forEach(b => b.onclick = () => {
  const c = edCue(); if (!c) return;
  const [k, d] = b.dataset.n.split(':');
  edEdge(c, k, c[k] + +d, () => edSnap(`nudge:${k}:${c.id}`));
  edFollow(); edPreview(k, c);
});
$('#edPlay').onclick = () => {
  const c = edCue(); if (!c) return;
  if (state.playing === c.id && !player.paused) player.pause(); else playRange(c.start, c.end);
};
['play', 'pause', 'ended'].forEach(ev => player.addEventListener(ev, () => {
  $('#edPlay').innerHTML = ed.id !== null && state.playing === ed.id && !player.paused ? '&#10073;&#10073; Pause' : '&#9654; Play'; edDraw();
}));
$('#edClose').onclick = closeEditor;
$('#edText').addEventListener('input', () => { const c = edCue(); if (!c) return; edSnap('text:' + c.id); c.text = $('#edText').value; updateRow(c); markDirty(); });
$('#edText2').addEventListener('input', () => { const c = edCue(); if (!c) return; edSnap('text2:' + c.id); c.text2 = $('#edText2').value; updateRow(c); markDirty(true); });
// Next / previous subtitle of the list as it is filtered
function edNear(d) {
  for (let i = edIdx() + d; i >= 0 && i < state.cues.length; i += d) if (!state.rows[state.cues[i].id].hidden) return state.cues[i];
  return null;
}
function edMove(d) { const c = ed.id !== null && edNear(d); if (c) openEditor(c.id); }
$('#edPrev').onclick = () => edMove(-1);
$('#edNext').onclick = () => edMove(1);
const newId = () => state.cues.reduce((m, c) => Math.max(m, c.id), -1) + 1;
$('#edSplit').onclick = () => {
  const c = edCue(), ta = $('#edText'), pos = ta.selectionStart;
  const a = c.text.slice(0, pos).trim(), b = c.text.slice(pos).trim();
  if (!a || !b) return toast('Put the text cursor where the subtitle should be split.', 'warn');
  let t = ed.playhead;
  if (c.end - c.start < 2 * MIN_MS) return toast('This subtitle is too short to split.', 'warn');
  if (t === null || t < c.start + MIN_MS || t > c.end - MIN_MS) t = c.start + (c.end - c.start) * (a.length / (a.length + b.length));
  t = Math.round(Math.max(c.start + MIN_MS, Math.min(t, c.end - MIN_MS)));
  edSnap();
  const n = { id: newId(), index: c.index, start: t, end: c.end, text: b, text2: c.text2 || '' };      // both halves keep the second line
  c.end = t; c.text = a;
  if (n.text2.trim()) toast('Both halves keep the second line. Shorten it in each one.', 'ok');
  state.cues.splice(edIdx() + 1, 0, n);
  if (state.selected.has(c.id)) state.selected.add(n.id);
  renumber(); markDirty(edHas2()); renderList(); openEditor(c.id);
};
$('#edMerge').onclick = () => {
  const i = edIdx(), c = state.cues[i], n = state.cues[i + 1];
  if (!n) return toast('This is the last subtitle.', 'warn');
  edSnap();
  const join = (a, b) => [a, b].map(t => (t || '').trim()).filter((t, k, all) => t && (k === 0 || t !== all[0])).join('\n');
  c.end = Math.max(c.end, n.end); c.text = [c.text.trim(), n.text.trim()].filter(Boolean).join('\n');
  c.text2 = join(c.text2, n.text2);                      // a long line shared by both is kept once
  if (state.selected.has(n.id)) state.selected.add(c.id);
  edForget(n, c); state.cues.splice(i + 1, 1);
  renumber(); markDirty(edHas2()); renderList(); openEditor(c.id);
};
$('#edDelete').onclick = () => {
  const i = edIdx(); if (i < 0) return;
  if (state.cues.length === 1) return toast('This is the only subtitle left.', 'warn');
  edSnap();
  const next = edNear(1) || edNear(-1), c = state.cues[i];
  edForget(c, next || state.cues[i + 1] || state.cues[i - 1]); state.cues.splice(i, 1);
  renumber(); markDirty(edHas2()); renderList(); updatePreview();
  next ? openEditor(next.id) : closeEditor();
  toast(`Subtitle deleted: “${cleanText(c.text).slice(0, 40)}”. Undo brings it back.`, 'ok');
};
// A subtitle goes away: nothing may point to it any more; One by one goes to `to`.
function edForget(c, to) {
  state.selected.delete(c.id);
  if (state.last === c.id) state.last = null;
  if (state.playing === c.id) { player.pause(); state.playing = null; }
  if (typeof fv !== 'undefined' && fv.id === c.id) fv.id = to.id;
}
$('#edUndo').onclick = $('#undoEdit').onclick = edUndo;
document.addEventListener('keydown', (e) => {
  if (!$('#tab-cut').classList.contains('active') || $$('.overlay').some(o => !o.hidden)) return;
  const typing = e.target instanceof Element && e.target.closest('input:not([type=checkbox]), textarea, select');
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyZ' && !typing && ed.undo.length) { e.preventDefault(); edUndo(); return; }
  if (ed.id === null) return;
  if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); closeEditor(); }
  else if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); edMove(1); }
  else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); edMove(-1); }
  else if (e.ctrlKey && e.key === ' ') { e.preventDefault(); $('#edPlay').click(); }
});

// ---- save / revert
// The file is read again after saving, so ids change: ticks, chosen words, the open subtitle move along by position
// (the server writes the cues in time order without empty ones).
async function saveSrt() {
  const kept = state.cues.filter(c => c.text.trim() && c.end > c.start).sort((a, b) => a.start - b.start);
  const left = state.cues.length - kept.length, was = { ed: ed.id, fv: typeof fv !== 'undefined' ? fv.id : null };
  const words = typeof vocab !== 'undefined' ? { focus: { ...vocab.focus }, off: new Set(vocab.iplusOff) } : null;
  const ticked = new Set(state.selected);
  const d = await api('/api/save_srt', { srt_path: $('#srtPath').value.trim(),
    srt2_path: $('#srt2Path').value.trim(), save_text2: !!state.dirty2,
    cues: state.cues.map(c => ({ start: c.start, end: c.end, text: c.text, text2: c.text2 || '' })) });
  clearDirty(); closeEditor();
  $('#srtPath').value = d.path; keep($('#srtPath'));
  if (d.path2) { $('#srt2Path').value = d.path2; $('#shift2').value = 0; keep($('#srt2Path')); keep($('#shift2')); }
  await loadSubs();
  if (state.cues.length === kept.length) {
    const now = new Map(kept.map((c, i) => [c.id, state.cues[i].id]));
    kept.forEach(c => setSel(now.get(c.id), ticked.has(c.id)));
    if (words) {
      vAnalyze();
      vocab.focus = Object.fromEntries(Object.entries(words.focus).filter(([id]) => now.has(+id)).map(([id, w]) => [now.get(+id), w]));
      vocab.iplusOff = new Set([...words.off].filter(id => now.has(id)).map(id => now.get(id)));
      vRender();
    }
    if (now.has(was.fv)) { fv.id = now.get(was.fv); fvRefresh(); }
    if (now.has(was.ed)) openEditor(now.get(was.ed));
  }
  updateCount(); updatePreview();
  toast(`Saved ${d.count} subtitles to ${d.path.split(/[\\/]/).pop()}` + (left ? ` (${left} empty left out)` : '') + (d.path2 ? ` and the second lines to ${d.path2.split(/[\\/]/).pop()}` : ''), 'ok');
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
