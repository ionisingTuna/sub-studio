// Study session: save everything of Cut Audio / Words / Anki Deck to one JSON file and open it again later.
// A session holds the file paths and settings (every [data-persist] field of those tabs), the ticked
// subtitles, unsaved edits (both lines), the current subtitle and the Words tab's chosen words.
// With "Save changes automatically" a session that has a file is re-saved a moment after each change.
// Uses app.js / editor.js / focus.js / vocab.js: $, $$, api, toast, keep, state, loadSubs, renderList,
// setSel, updateCount, updatePreview, markDirty, clearDirty, closeEditor, fv, fvOpen, fvClose, vocab, vAnalyze, vRender.
'use strict';
const sess = { path: '', loading: false, timer: null, savedAt: '' };
const SESS_TABS = ['#tab-cut', '#tab-vocab', '#tab-anki'];
const sessStore = {
  get: (k, d) => { try { const v = localStorage.getItem('ss:' + k); return v === null ? d : v; } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem('ss:' + k, v); } catch (e) {} },
};
const sessFields = () => SESS_TABS.flatMap(t => $$(t + ' [data-persist], ' + t + ' #ntName'))
  .filter(el => el.id && el.id !== 'sessAuto');

function sessData() {
  const fields = {};
  sessFields().forEach(el => { fields[el.id] = el.type === 'checkbox' ? el.checked : el.value; });
  return {
    saved: new Date().toISOString(), fields,
    selected: state.cues.filter(c => state.selected.has(c.id)).map(c => c.id),
    cues: state.dirty ? state.cues.map(c => ({ id: c.id, index: c.index, start: c.start, end: c.end, text: c.text, text2: c.text2 || '' })) : null,
    dirty2: !!state.dirty2,
    current: typeof fv !== 'undefined' ? fv.id : null,
    one_by_one: typeof fvOpenNow === 'function' && fvOpenNow(),
    search: $('#search').value,
    focus: typeof vocab !== 'undefined' ? vocab.focus : {},
    chosen: typeof vocab !== 'undefined' ? [...vocab.chosen] : [],
  };
}

// ---- names, recent list
const sessBase = (p) => (p || '').split(/[\\/]/).pop();
function sessShowName() {
  const el = $('#sessName');
  el.textContent = sess.path ? sessBase(sess.path).replace(/\.session\.json$/i, '') + (sess.savedAt ? ' · saved ' + sess.savedAt : '') : 'not saved';
  el.title = sess.path || 'Everything you load, tick, edit and set here can be saved to one file and opened again later';
  el.classList.toggle('on', !!sess.path);
}
const sessRecent = () => { try { return JSON.parse(sessStore.get('sessRecent', '[]')) || []; } catch (e) { return []; } };
function sessAddRecent(path) {
  const list = [{ path, when: new Date().toISOString().slice(0, 16).replace('T', ' ') }, ...sessRecent().filter(x => x.path !== path)].slice(0, 12);
  sessStore.set('sessRecent', JSON.stringify(list)); sessFillRecent();
}
function sessFillRecent() {
  const sel = $('#sessRecent'), list = sessRecent();
  sel.innerHTML = `<option value="">${list.length ? 'Recent sessions…' : 'No recent sessions yet'}</option>`;
  list.forEach(it => {
    const o = document.createElement('option');
    o.value = it.path; o.textContent = `${sessBase(it.path).replace(/\.session\.json$/i, '')}  ·  ${it.when}`; o.title = it.path;
    sel.appendChild(o);
  });
  sel.disabled = !list.length;
}

// ---- save
async function sessWrite(path, quiet) {
  const d = await api('/api/session/save', { path, data: sessData() });
  sess.path = d.path; sessStore.set('sessPath', d.path);
  sess.savedAt = new Date().toTimeString().slice(0, 5);
  sessShowName(); sessAddRecent(d.path);
  if (!quiet) toast('Session saved: ' + d.path, 'ok');
}
async function sessSaveAs() {
  const audio = $('#audioPath').value.trim(), srt = $('#srtPath').value.trim();
  const stem = (sessBase(audio || srt) || 'study').replace(/\.[^.]+$/, '');
  try {
    const d = await api('/api/browse', { kind: 'session_save', initial: sess.path || audio || srt, name: stem + '.session.json' });
    if (!d.path) return;
    let p = d.path;
    if (!/\.json$/i.test(p)) p += '.session.json';
    await sessWrite(p);
  } catch (e) { toast(e.message); }
}
async function sessSave() {
  if (!sess.path) return sessSaveAs();
  try { await sessWrite(sess.path); } catch (e) { toast(e.message); }
}
// Called after every change (selection, edits, current subtitle, settings)
function sessTouch() {
  if (sess.loading || !sess.path || !$('#sessAuto').checked) return;
  clearTimeout(sess.timer);
  sess.timer = setTimeout(() => sessWrite(sess.path, true).catch(e => { toast('Session not saved: ' + e.message); }), 1500);
}

// ---- open
function sessSetField(id, v) {
  const el = document.getElementById(id);
  if (!el || v === undefined || v === null) return;
  if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
  if (el.hasAttribute('data-persist')) keep(el);
}
async function sessOpenPath(path, startup) {
  if (!path) return;
  if (state.dirty && !confirm('Discard your unsaved subtitle edits and open the session?')) return;
  let d;
  try { d = (await api('/api/session/load', { path })); } catch (e) {
    if (/not found/i.test(e.message)) { sessStore.set('sessRecent', JSON.stringify(sessRecent().filter(x => x.path !== path))); sessFillRecent(); }
    if (startup) { sessStore.set('sessPath', ''); return; }
    return toast(e.message);
  }
  const s = d.data;
  sess.loading = true;
  try {
    clearDirty(); closeEditor(); if (typeof fvClose === 'function') fvClose();
    Object.entries(s.fields || {}).forEach(([id, v]) => sessSetField(id, v));
    // segmented buttons follow their hidden inputs
    [['aSourceSeg', 'aSource'], ['aOrderSeg', 'aOrder']].forEach(([seg, inp]) =>
      $$('#' + seg + ' button').forEach(b => b.classList.toggle('on', b.dataset.v === $('#' + inp).value)));
    $('#search').value = s.search || '';
    ['retimeInfo', 'ntStatus'].forEach(id => { $('#' + id).textContent = ''; $('#' + id).className = 'hint2'; });
    $('#ntDone').classList.add('hidden');
    if ($('#srtPath').value.trim()) await loadSubs();
    else { state.cues = []; state.selected = new Set(); renderList(); }
    if (Array.isArray(s.cues) && s.cues.length) {          // unsaved edits from last time
      state.cues = s.cues; markDirty(!!s.dirty2); renderList();
    }
    const ids = new Set(state.cues.map(c => c.id));
    state.selected = new Set((s.selected || []).filter(id => ids.has(id)));
    state.cues.forEach(c => setSel(c.id, state.selected.has(c.id)));
    applyFilter(); updateCount(); updatePreview();
    if (typeof vocab !== 'undefined') {
      vAnalyze();
      vocab.focus = Object.fromEntries(Object.entries(s.focus || {}).filter(([k]) => ids.has(+k)));
      vocab.chosen = new Set(s.chosen || []);
      vRender();
    }
    if (typeof fillDeckPick === 'function') fillDeckPick(anki.decks || []);
    renderTagChips(); updateAnkiFile();
    if ($('#aSource').value === 'folder') scanFolder(); else renderAnkiList();
    if (s.current !== null && s.current !== undefined && ids.has(s.current)) {
      if (s.one_by_one) fvOpen(s.current);
      else if (state.rows[s.current]) { state.rows[s.current].scrollIntoView({ block: 'center' }); fv.id = s.current; }
    }
    sess.path = d.path; sessStore.set('sessPath', d.path);
    const dt = new Date(s.saved || '');
    sess.savedAt = isNaN(dt) ? '' : (dt.toDateString() === new Date().toDateString() ? '' : dt.toLocaleDateString() + ' ') + dt.toTimeString().slice(0, 5);
    sessShowName(); sessAddRecent(d.path);
    if (startup) return;
    $('.tab[data-tab="cut"]').click();
    toast(`Session opened: ${state.selected.size} of ${state.cues.length} subtitles ticked` + (state.dirty ? ', with unsaved edits' : '') + '.', 'ok');
  } finally { sess.loading = false; }
}
async function sessOpen() {
  try {
    const d = await api('/api/browse', { kind: 'session', initial: sess.path || $('#audioPath').value.trim() });
    if (d.path) await sessOpenPath(d.path);
  } catch (e) { toast(e.message); }
}

// ---- clear: start over (no files are touched)
function sessClear() {
  const msg = 'Start over?\n\nThis empties the audio, subtitle and timing fields, the list, the ticks' +
    (state.dirty ? ' and your UNSAVED EDITS' : '') + '. Your settings stay. No files are deleted' +
    (sess.path ? ', and the session file stays as it was saved.' : '.');
  if (!confirm(msg)) return;
  clearTimeout(sess.timer);
  sess.loading = true;
  try {
    clearDirty(); closeEditor(); if (typeof fvClose === 'function') fvClose();
    ['audioPath', 'srtPath', 'srt2Path', 'refPath', 'ntName'].forEach(id => sessSetField(id, ''));
    sessSetField('shift2', '0');
    $('#search').value = '';
    state.cues = []; state.selected = new Set(); state.audioOk = false; state.has2 = false; state.only2 = false;
    const p = $('#player'); p.pause(); p.removeAttribute('src'); state.playing = null;
    renderList();
    $('#list').innerHTML = '<div class="empty">Choose an SRT file to see its subtitles here.<br><small>Tip: Shift+click selects a range.</small></div>';
    ['sub2Info', 'retimeInfo', 'ntStatus'].forEach(id => { $('#' + id).textContent = ''; $('#' + id).className = 'hint2'; });
    $('#ntDone').classList.add('hidden'); $('#progress').classList.add('hidden');
    if (typeof vocab !== 'undefined') { vocab.focus = {}; vocab.chosen = new Set(); vRender(); }
    if (typeof fv !== 'undefined') fv.id = null;
    sess.path = ''; sess.savedAt = ''; sessStore.set('sessPath', '');
    sessShowName(); updatePreview(); renderAnkiList();
  } finally { sess.loading = false; }
}

$('#sessSave').onclick = sessSave;
$('#sessSaveAs').onclick = sessSaveAs;
$('#sessOpen').onclick = sessOpen;
$('#sessClear').onclick = sessClear;
$('#sessRecent').onchange = () => { const p = $('#sessRecent').value; $('#sessRecent').value = ''; sessOpenPath(p); };
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && $('#tab-cut').classList.contains('active')) { e.preventDefault(); sessSave(); }
});
// settings of these tabs changed -> auto-save
SESS_TABS.forEach(t => $(t).addEventListener('change', e => { if (e.target.closest('[data-persist], #ntName') && e.target.id !== 'sessAuto') sessTouch(); }));
sessShowName(); sessFillRecent();
// After a reload, continue the session that was open (ticks, edits and position come back too)
const sessLast = sessStore.get('sessPath', '');
if (sessLast) { sess.loading = true; appReady.finally(() => { sess.loading = false; sessOpenPath(sessLast, true); }); }
