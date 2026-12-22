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
function fvClose() {                    // the text box is dropped here; the user's own Close keeps it (fvLeave)
  fvEditEnd(); shRecStop(); shStop();
  $('#focusView').classList.add('hidden');
  $('#fvOpen').classList.remove('on');
  if (!player.paused) player.playbackRate = 1;                 // the slower speed is only for this view
  $$('#list .row.cur').forEach(r => r.classList.remove('cur'));
}
function fvGo(id, autoplay = true) {
  if (fv.editing && id !== fv.id && !fvEditSave()) return;      // an empty text: stay here
  shRecStop(); shStop();
  fv.id = id;
  if (typeof sessTouch === 'function') sessTouch();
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
  if (!c || (!vis.includes(c.id) && !fv.editing)) {            // while editing, a filter does not take the subtitle away
    if (!vis.length) return fvClose();
    const at = c ? state.cues.indexOf(c) : fv.at || 0;         // go on from the same place in the list
    shRecStop(); shStop();                                     // another subtitle: nothing of the old one goes on
    fv.id = vis.find(id => state.cues.findIndex(x => x.id === id) >= at) ?? vis[vis.length - 1];
    c = fvCue();
  }
  fv.at = state.cues.indexOf(c);
  $$('#list .row.cur').forEach(r => r.classList.remove('cur'));
  if (state.rows[c.id]) state.rows[c.id].classList.add('cur');
  $('#fvNum').textContent = '#' + c.index;
  $('#fvTime').textContent = `${fmt(c.start)} → ${fmt(c.end)} · ${((c.end - c.start) / 1000).toFixed(1)}s`;
  const i = vis.indexOf(c.id);
  $('#fvPos').textContent = `${i < 0 ? '–' : i + 1} / ${vis.length}`;
  const t = cleanText(c.text);
  $('#fvText').innerHTML = typeof dictHtml === 'function' ? dictHtml(t) : esc(t);
  const t2 = c.text2 ? cleanText(c.text2) : '';
  $('#fvText2').textContent = t2;
  $('#fvText2').hidden = !t2 || !!fv.editing;
  $('#fvText').hidden = !!fv.editing;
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
  $('#fvPlay').innerHTML = (state.playing === fv.id && !player.paused) || shBusy() ? '&#10073;&#10073; Pause' : '&#9654; Play';
  shSync();
}

// ---- edit the text (both lines) right here; kept like the editor's edits (Save SRT / session)
const fvEditing = () => !!fv.editing;
function fvEditStart() {
  const c = fvCue(); if (!c) return;
  closeEditor();                                               // one place to edit at a time
  fv.editing = true;
  $('#fvEditText').value = c.text; $('#fvEditText2').value = c.text2 || '';
  $('#fvEdit').classList.remove('hidden'); $('#fvText').hidden = true; $('#fvText2').hidden = true;
  $('#fvEditBtn').classList.add('on');
  if (sh.auto) { player.pause(); shStop(); }
  fvSync();
  $('#fvEditText').focus();
}
function fvEditEnd() {
  if (!fv.editing) return;
  fv.editing = false;
  $('#fvEdit').classList.add('hidden'); $('#fvText').hidden = false;
  $('#fvEditBtn').classList.remove('on');
  fvRefresh();
}
// true = done (saved or nothing to save)
function fvEditSave() {
  const c = fvCue(); if (!c || !fv.editing) { fvEditEnd(); return true; }
  const t = $('#fvEditText').value.replace(/\r\n/g, '\n').trim(), t2 = $('#fvEditText2').value.replace(/\r\n/g, '\n').trim();
  if (!t) { toast('The subtitle text cannot be empty (use Delete in the editor to remove a subtitle).', 'warn'); $('#fvEditText').focus(); return false; }
  const ch1 = t !== c.text.trim(), ch2 = t2 !== (c.text2 || '').trim();
  if (ch1 || ch2) edSnap();
  if (ch1) c.text = t;
  if (ch2) c.text2 = t2;
  if (ch1 || ch2) { updateRow(c); markDirty(ch2); toast('Edited — “Save SRT” writes it to a file (or save the session).', 'ok'); }
  fvEditEnd();
  return true;
}
// Something else begins (another file, session, the editor, saving): keep what was typed, except an empty text.
function fvCommit() { if (fv.editing && $('#fvEditText').value.trim()) fvEditSave(); else fvEditEnd(); }
const fvLeave = () => { if (!fv.editing || fvEditSave()) fvClose(); };
$('#fvEditBtn').onclick = () => (fvEditing() ? fvEditSave() : fvEditStart());
$('#fvEditSave').onclick = fvEditSave;
$('#fvEditCancel').onclick = fvEditEnd;
$('#fvEdit').addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); fvEditSave(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fvEditEnd(); }
});

$('#fvOpen').onclick = () => (fvOpenNow() ? fvLeave() : fvOpen());
$('#fvClose').onclick = fvLeave;
$('#fvPrev').onclick = () => fvMove(-1);
$('#fvNext').onclick = () => fvMove(1);
$('#fvPlay').onclick = () => {
  const c = fvCue(), busy = shBusy();
  shStop();                                 // also ends the pause between two repeats and a comparison
  if (busy) { player.pause(); fvSync(); } else if (c) play(c);
};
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
  if (e.defaultPrevented) return;            // Esc that just closed the editor or a popup
  if (!fvOpenNow() || !$('#tab-cut').classList.contains('active') || e.ctrlKey || e.altKey || e.metaKey) return;
  const t = e.target instanceof Element ? e.target : null;
  if (t && t.closest('input:not([type=checkbox]), textarea, select, [contenteditable]')) return;
  if ($$('.overlay').some(o => !o.hidden)) return;
  if (typeof ed !== 'undefined' && ed.id !== null) return;        // the subtitle editor has its own keys
  if (e.key === 'ArrowRight') { e.preventDefault(); fvMove(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); fvMove(-1); }
  else if (e.key === ' ') { e.preventDefault(); $('#fvPlay').click(); }
  else if (e.key === 'Enter') { e.preventDefault(); toggle(fv.id, false); }
  else if (e.code === 'KeyE') { e.preventDefault(); fvEditStart(); }
  else if (e.key === 'Escape') fvLeave();
  else if (shKey(e)) e.preventDefault();
});
