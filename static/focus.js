// "One by one" view in Cut Audio: the current subtitle large, with Previous / Next, Play and Select.
// The list stays below and follows along. Uses app.js (state, play, toggle, cleanText, fmt, visibleIds)
// and dict.js (dictHtml: words stay clickable for the dictionary).
'use strict';
const fv = { id: null };
const fvOpenNow = () => !$('#focusView').classList.contains('hidden');
const fvCue = () => state.cues.find(c => c.id === fv.id);

function fvOpen(id) {
  if (!state.cues.length) return toast('Choose an SRT file first.', 'warn');
  const vis = visibleIds();
  if (id === undefined || id === null) id = vis.includes(fv.id) ? fv.id : (vis.includes(state.playing) ? state.playing : vis[0]);
  if (id === undefined) return toast('No subtitle matches the filter.', 'warn');
  $('#focusView').classList.remove('hidden');
  $('#fvOpen').classList.add('on');
  fvGo(id, false);
}
function fvClose() {
  $('#focusView').classList.add('hidden');
  $('#fvOpen').classList.remove('on');
  $$('#list .row.cur').forEach(r => r.classList.remove('cur'));
}
function fvGo(id, autoplay = true) {
  fv.id = id;
  fvRefresh();
  const row = state.rows[id];
  if (row) row.scrollIntoView({ block: 'nearest' });
  if (autoplay && $('#fvAuto').checked && state.audioOk) {
    const c = fvCue();
    if (c) { if (state.playing === c.id) player.pause(); play(c); }
  }
}
function fvMove(d) {
  const vis = visibleIds(), i = vis.indexOf(fv.id);
  const j = i < 0 ? 0 : i + d;
  if (j < 0 || j >= vis.length) return;
  fvGo(vis[j]);
}
// Redraw after the list, the filter or the text changed.
function fvRefresh() {
  if (!fvOpenNow()) return;
  let c = fvCue();
  const vis = visibleIds();
  if (!c || !vis.includes(c.id)) {
    if (!vis.length) return fvClose();
    const after = vis.find(id => id > (fv.id === null ? -1 : fv.id));
    fv.id = after === undefined ? vis[vis.length - 1] : after;
    c = fvCue();
  }
  $$('#list .row.cur').forEach(r => r.classList.remove('cur'));
  if (state.rows[c.id]) state.rows[c.id].classList.add('cur');
  $('#fvNum').textContent = '#' + c.index;
  $('#fvTime').textContent = `${fmt(c.start)} → ${fmt(c.end)} · ${((c.end - c.start) / 1000).toFixed(1)}s`;
  const i = vis.indexOf(c.id);
  $('#fvPos').textContent = `${i + 1} / ${vis.length}`;
  const t = cleanText(c.text);
  $('#fvText').innerHTML = typeof dictHtml === 'function' ? dictHtml(t) : esc(t);
  const t2 = c.text2 ? cleanText(c.text2) : '';
  $('#fvText2').textContent = t2;
  $('#fvText2').hidden = !t2;
  $('#fvPrev').disabled = i <= 0;
  $('#fvNext').disabled = i >= vis.length - 1;
  fvSync();
}
// Selection and play state only.
function fvSync() {
  if (!fvOpenNow() || fv.id === null) return;
  const on = state.selected.has(fv.id);
  $('#fvSel').checked = on;
  $('#focusView').classList.toggle('on', on);
  $('#fvPlay').innerHTML = state.playing === fv.id && !player.paused ? '&#10073;&#10073; Pause' : '&#9654; Play';
}

$('#fvOpen').onclick = () => (fvOpenNow() ? fvClose() : fvOpen());
$('#fvClose').onclick = fvClose;
$('#fvPrev').onclick = () => fvMove(-1);
$('#fvNext').onclick = () => fvMove(1);
$('#fvPlay').onclick = () => { const c = fvCue(); if (c) play(c); };
$('#fvSel').onchange = () => { if (fv.id !== null) toggle(fv.id, false); };
$('#list').addEventListener('dblclick', e => {
  if (e.target.closest('.acts, .pick, .dw')) return;
  const row = e.target.closest('.row');
  if (!row) return;
  const id = Object.keys(state.rows).find(k => state.rows[k] === row);
  if (id === undefined) return;
  const sel = window.getSelection();
  if (sel) sel.collapse(null);
  fvOpen(+id);
});
document.addEventListener('keydown', e => {
  if (!fvOpenNow() || !$('#tab-cut').classList.contains('active') || e.ctrlKey || e.altKey || e.metaKey) return;
  const t = e.target instanceof Element ? e.target : null;
  if (t && t.closest('input:not([type=checkbox]), textarea, select, [contenteditable]')) return;
  if ($$('.overlay').some(o => !o.hidden)) return;
  if (typeof ed !== 'undefined' && ed.id !== null) return;        // the subtitle editor has its own keys
  if (e.key === 'ArrowRight') { e.preventDefault(); fvMove(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); fvMove(-1); }
  else if (e.key === ' ') { e.preventDefault(); $('#fvPlay').click(); }
  else if (e.key === 'Enter') { e.preventDefault(); toggle(fv.id, false); }
  else if (e.key === 'Escape') fvClose();
});
