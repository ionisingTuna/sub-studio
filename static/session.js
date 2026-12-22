// Study session: save everything of Cut Audio / Words / Anki Deck to one JSON file and open it again later.
// A session holds the file paths and settings (every [data-persist] field of those tabs), the ticked
// subtitles, unsaved edits (both lines), the current subtitle and the Words tab's chosen words.
// With "Save changes automatically" a session that has a file is re-saved a moment after each change.
// One session = one material: another audio / first subtitle, or files from Transcribe, start a new unsaved session
// (sessNew / sessDetach), so an existing session file is never overwritten with something else.
// sessRender() shows what is loaded and where it is written: in the card and in the .sessbar of each tab.
// Uses app.js / editor.js / focus.js / vocab.js: $, $$, api, toast, keep, state, loadSubs, renderList,
// setSel, updateCount, updatePreview, markDirty, clearDirty, closeEditor, fv, fvOpen, fvClose, vocab, vAnalyze, vRender.
'use strict';
const sess = { path: '', loading: false, timer: null, savedAt: '', changed: false, saving: false, srtNew: false, gen: 0, busy: Promise.resolve() };
const SESS_TABS = ['#tab-cut', '#tab-vocab', '#tab-anki'];
const sessStore = { get: ssGet, set: ssPut };    // store.js
const sessFields = () => SESS_TABS.flatMap(t => $$(t + ' [data-persist], ' + t + ' #ntName'))
  .filter(el => el.id && el.id !== 'sessAuto');

function sessData(override) {
  const fields = {};
  sessFields().forEach(el => { fields[el.id] = el.type === 'checkbox' ? el.checked : el.value; });
  Object.assign(fields, override);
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
const sessTitle = (p) => sessBase(p).replace(/(\.session)?\.json$/i, '');
const sessAuto = () => $('#sessAuto').checked;
const sessHasFiles = () => !!(state.loaded.audioPath || state.loaded.srtPath || state.cues.length);
// The subtitle file could not be read: the list is empty, so saving would wipe the ticks in the session file.
const sessBroken = () => !!$('#srtPath').value.trim() && !state.cues.length;
function sessSetPath(p) {              // '' = not saved yet. This tab remembers it for a reload, the store for the next start.
  sess.path = p; sess.gen++;
  if (!p) sess.savedAt = '';
  try { sessionStorage.setItem('ss:sessPath', p); } catch (e) {}
  sessStore.set('sessPath', p);
}
function sessStatus() {
  if (!sessHasFiles()) return ['Nothing loaded', ''];
  if (!sess.path) return ['Not saved yet', 'warn'];
  if (sessBroken()) return ['Subtitle file not found, not saving', 'warn'];
  if (sess.saving) return ['Saving…', ''];
  if (sess.changed) return sessAuto() ? ['Saving…', ''] : ['Unsaved changes', 'warn'];
  return ['Saved' + (sess.savedAt ? ' ' + sess.savedAt : ''), 'ok'];
}
function sessLast() {                  // what "Continue" opens after a fresh start
  const p = sessStore.get('sessPath', '');
  if (p) return { path: p, name: sessTitle(p) };
  try { const f = JSON.parse(sessStore.get('lastFiles', 'null')); if (f && (f.srtPath || f.audioPath)) return { files: f, name: sessBase(f.audioPath || f.srtPath) }; } catch (e) {}
  return null;
}
function sessRender() {
  const [text, kind] = sessStatus(), has = sessHasFiles(), last = !has && !sess.path ? sessLast() : null;
  const mk = (tag, cls, txt, title) => { const x = document.createElement(tag); x.className = cls; x.textContent = txt; if (title) x.title = title; return x; };
  const el = $('#sessName');
  el.textContent = sess.path ? sessTitle(sess.path) : has ? 'not saved yet' : 'nothing loaded';
  el.title = sess.path; el.classList.toggle('on', !!sess.path);
  const w = $('#sessWhere');
  w.textContent = sess.path ? (sessAuto() ? 'Writing to ' : 'Save writes to ') + sess.path : has ? 'New session. Save asks where to write it.' : 'Nothing is loaded and nothing is being written.';
  $$('.sessbar').forEach(bar => {
    const cut = !!bar.closest('#tab-cut');
    bar.innerHTML = '';
    bar.append(mk('b', 'sb-name', sess.path ? sessTitle(sess.path) : has ? 'New session' : 'Nothing loaded', sess.path || ''));
    if (has) bar.append(mk('span', 'sb-state ' + kind, text, sess.path));
    const l = state.loaded;
    if (has) {
      const f = mk('span', 'sb-files', '');
      [['Audio', l.audioPath], ['Subtitle 1', l.srtPath], ['Subtitle 2', l.srt2Path]].forEach(([k, v]) => {
        if (!v && k === 'Subtitle 2') return;
        const x = mk('span', 'sb-file', '', v || ''); x.append(mk('i', '', k), mk('bdi', '', v ? sessBase(v) : 'not loaded')); f.append(x);
      });
      bar.append(f);
    }
    if (has && !sessBroken() && (!sess.path || (sess.changed && !sessAuto()))) { const b = mk('button', 'btn sm', 'Save'); b.onclick = sessSave; bar.append(b); }
    if (has && cut) {
      const n = mk('button', 'btn sm quiet', 'New', 'Start empty with other files (nothing is deleted)'), o = mk('button', 'btn sm quiet', 'Open…', 'Open a saved session');
      n.onclick = () => sessNew(true); o.onclick = sessOpen; bar.append(n, o);
    }
    if (last) { const b = mk('button', 'btn sm', 'Continue: ' + last.name, last.path || last.files.srtPath); b.onclick = () => sessContinue(last); bar.append(b); }
  });
  if (typeof uiSync === 'function') uiSync();
}
const sessRecent = () => { try { return JSON.parse(sessStore.get('sessRecent', '[]')) || []; } catch (e) { return []; } };
function sessAddRecent(path) {
  const list = [{ path, when: nowText() }, ...sessRecent().filter(x => x.path !== path)].slice(0, 12);
  sessStore.set('sessRecent', JSON.stringify(list)); sessFillRecent();
}
function sessFillRecent() {
  const sel = $('#sessRecent'), list = sessRecent();
  sel.innerHTML = `<option value="">${list.length ? 'Recent sessions…' : 'No recent sessions yet'}</option>`;
  list.forEach(it => {
    const o = document.createElement('option');
    o.value = it.path; o.textContent = `${sessTitle(it.path)}  ·  ${it.when}`; o.title = it.path;
    sel.appendChild(o);
  });
  sel.disabled = !list.length;
}

// ---- save
async function sessWrite(path, quiet, override) {
  if (sessBroken()) throw new Error('The subtitle file is not loaded, so the session was not written. Check Subtitle 1 in Files.');
  const gen = sess.gen, data = sessData(override);       // taken now, even if the write has to wait
  clearTimeout(sess.timer); sess.timer = null;
  sess.changed = false; sess.saving = true; sessRender();
  const job = sess.busy.catch(() => {}).then(() => api('/api/session/save', { path, data }));
  sess.busy = job.catch(() => {});
  let d;
  try { d = await job; }
  catch (e) { if (gen === sess.gen) { sess.changed = true; sess.saving = false; sessRender(); } throw e; }
  sessAddRecent(d.path);
  if (gen !== sess.gen) return;                          // another session is open by now: do not go back to this one
  sess.saving = false;
  if (d.path !== sess.path) sessSetPath(d.path);
  sess.savedAt = new Date().toTimeString().slice(0, 5);
  sessRender();
  if (!quiet) toast('Session saved: ' + d.path, 'ok');
}
async function sessSaveAs() {
  if (!sessHasFiles()) return toast('Nothing is loaded yet. Choose an audio or subtitle file first.', 'warn');
  const gen = sess.gen;
  const audio = $('#audioPath').value.trim(), srt = $('#srtPath').value.trim();
  const stem = (sessBase(audio || srt) || 'study').replace(/\.[^.]+$/, '');
  try {
    const d = await api('/api/browse', { kind: 'session_save', initial: sess.path || audio || srt, name: stem + '.session.json' });
    if (!d.path || gen !== sess.gen) return;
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
  if (sess.loading) return;
  sess.changed = sessHasFiles();
  clearTimeout(sess.timer); sess.timer = null;
  if (sess.path && sessAuto() && !sessBroken())
    sess.timer = setTimeout(() => sessWrite(sess.path, true).catch(e => toast('Session not saved: ' + e.message)), 1500);
  sessRender();
}
// Before something else replaces the current work. Writes the last changes to its own session file, or asks.
// override = field values from before the change. false = the user wants to stay.
function sessLeave(ask, override) {
  if (typeof fvCommit === 'function') fvCommit();        // text still being typed in One by one
  if (sess.path && sessAuto()) {
    if (sess.changed && !sessBroken()) sessWrite(sess.path, true, override).catch(e => toast('Session not saved: ' + e.message));
    return true;
  }
  if (sess.path && sess.changed) return confirm(`The last changes are not saved in the session “${sessTitle(sess.path)}”.\n\nContinue without saving them?`);
  if (!sess.path && state.dirty) return confirm('Your subtitle edits are not saved.\n\nContinue and lose them?');
  if (!sess.path && ask && state.cues.length) return confirm('This work is not saved as a session.\n\nContinue without saving it?');
  return true;
}
// Another main file was chosen by hand: same screen, but no longer the old session.
function sessDetach() {
  const old = sess.path;
  clearTimeout(sess.timer); sess.timer = null; sess.changed = false; sess.saving = false;
  sessSetPath('');
  clearDirty(); closeEditor(); fvClose(); fv.id = null;
  vocab.focus = {}; vocab.chosen = new Set();
  if (old) toast(`New session, not saved yet. “${sessTitle(old)}” stays as it was.`, 'ok');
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
  if (!startup && !sessLeave(true)) return;
  let d;
  try { await sess.busy; d = (await api('/api/session/load', { path })); } catch (e) {
    if (/not found/i.test(e.message)) { sessStore.set('sessRecent', JSON.stringify(sessRecent().filter(x => x.path !== path))); sessFillRecent(); }
    if (startup) { sessSetPath(''); sessRender(); }
    return toast(e.message);
  }
  const s = d.data;
  clearTimeout(sess.timer); sess.timer = null; sess.loading = true; sess.gen++;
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
    else { state.loaded = fileFields(); state.audioOk = false; emptyList(); }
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
    sessSetPath(d.path); sess.changed = false; sess.saving = false; sess.srtNew = false;
    const dt = new Date(s.saved || '');
    sess.savedAt = isNaN(dt) ? '' : (dt.toDateString() === new Date().toDateString() ? '' : dt.toLocaleDateString() + ' ') + dt.toTimeString().slice(0, 5);
    sessAddRecent(d.path);
    if (startup) return;
    $('.tab[data-tab="cut"]').click();
    toast(`Session opened: ${state.selected.size} of ${state.cues.length} subtitles ticked` + (state.dirty ? ', with unsaved edits' : '') + '.', 'ok');
  } finally { sess.loading = false; sessRender(); }
}
async function sessOpen() {
  try {
    const d = await api('/api/browse', { kind: 'session', initial: sess.path || $('#audioPath').value.trim() });
    if (d.path) await sessOpenPath(d.path);
  } catch (e) { toast(e.message); }
}

// ---- new: start empty (no files are touched). false = the user wants to stay.
function sessNew(ask) {
  if (!sessLeave(ask)) return false;
  sess.loading = true;
  try {
    sessDetach(); sess.srtNew = false;
    state.loadSeq++;                   // drop a load that is still running
    ['audioPath', 'srtPath', 'srt2Path', 'refPath', 'ntName'].forEach(id => sessSetField(id, ''));
    sessSetField('shift2', '0'); sessStore.set('lastFiles', 'null');
    $('#search').value = ''; state.audioOk = false; state.loaded = {};
    const p = $('#player'); p.pause(); p.removeAttribute('src'); state.playing = null; state.waiting = false;
    emptyList();
    ['sub2Info', 'retimeInfo', 'ntStatus', 'dStatus'].forEach(id => { $('#' + id).textContent = ''; $('#' + id).className = 'hint2'; });
    $('#ntDone').classList.add('hidden'); $('#dOpen').classList.add('hidden'); $('#progress').classList.add('hidden');
    vRender(); updatePreview(); renderAnkiList();
  } finally { sess.loading = false; sessRender(); }
  return true;
}
async function sessContinue(last) {
  if (last.path) return sessOpenPath(last.path);
  FILE_FIELDS.forEach(id => sessSetField(id, last.files[id] || (id === 'shift2' ? '0' : '')));
  await loadSubs(); renderAnkiList();
}
// Audio or Subtitle 1 replaced by another file (Browse or typed). Runs before the fields' own listeners.
document.addEventListener('change', e => {
  const id = e.target.id;
  if (sess.loading || (id !== 'audioPath' && id !== 'srtPath')) return;
  const old = state.loaded[id] || '';
  if (!old) { if (!sess.path) sessSetPath(''); return; }        // first file of this session
  if (old === e.target.value.trim()) return;
  if (!sessLeave(false, { [id]: old })) { e.target.value = old; e.stopImmediatePropagation(); return; }
  sessDetach();
  if (id === 'srtPath') { sess.srtNew = true; return; }
  // New audio: the subtitles of the old one go too, unless Subtitle 1 was just chosen for it or the name is the same (mp4 -> mp3)
  if (!sess.srtNew && stemOf(old) !== stemOf(e.target.value)) {
    ['srtPath', 'srt2Path', 'refPath'].forEach(f => sessSetField(f, '')); sessSetField('shift2', '0');
    ['sub2Info', 'retimeInfo'].forEach(f => { $('#' + f).textContent = ''; });
  }
  sess.srtNew = false;
}, true);

$('#sessSave').onclick = sessSave;
$('#sessSaveAs').onclick = sessSaveAs;
$('#sessOpen').onclick = sessOpen;
$('#sessClear').onclick = () => sessNew(true);
$('#sessAuto').addEventListener('change', () => { if (sess.changed) sessTouch(); else sessRender(); });
$('#sessRecent').onchange = () => { const p = $('#sessRecent').value; $('#sessRecent').value = ''; sessOpenPath(p); };
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyS' || e.key.toLowerCase() === 's') && $('#tab-cut').classList.contains('active')) { e.preventDefault(); sessSave(); }
});
// settings of these tabs changed -> auto-save
SESS_TABS.forEach(t => $(t).addEventListener('change', e => { if (e.target.closest('[data-persist], #ntName') && e.target.id !== 'sessAuto') sessTouch(); }));
sessFillRecent(); sessRender();
// After a reload, continue the session that was open (ticks, edits and position come back too)
const sessReload = freshStart ? '' : (() => { try { return sessionStorage.getItem('ss:sessPath') || ''; } catch (e) { return ''; } })();
if (sessReload) { sess.loading = true; appReady.finally(() => { sess.loading = false; sessOpenPath(sessReload, true); }); }
else appReady.finally(() => { sess.changed = false; sessRender(); });
