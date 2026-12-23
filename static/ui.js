// Small things around the tabs: the start screen of Cut Audio (shown while the list is empty), path fields that
// show the file name instead of the drive, the list of keyboard shortcuts (?). Loaded last.
// sessRender() (session.js) calls uiSync() after every change of what is loaded.
'use strict';
const icon = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  files: '<path d="M4 7.5A1.5 1.5 0 0 1 5.5 6H9l2 2h7.5A1.5 1.5 0 0 1 20 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/>',
  voice: '<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>',
  text: '<path d="M4 6h16M4 11h16M4 16h9"/>',
  open: '<path d="M12 7v5l3.5 2"/><circle cx="12" cy="12" r="8.5"/>',
};

function startItem(ic, title, note, fn) {
  const b = document.createElement('button');
  b.className = 'st-item'; b.innerHTML = icon(ICONS[ic]) + '<span><b></b><small dir="auto"></small></span>';
  $('b', b).textContent = title; $('small', b).textContent = note; b.onclick = fn;
  return b;
}
async function startPick() {             // audio first, then its subtitles
  if (!$('#audioPath').value.trim() && !(await pickPath('audio', 'audioPath'))) return;
  await pickPath('srt', 'srtPath');
}
function startTranscribe() {             // to the Transcribe tab, with the audio file that is already chosen
  const audio = $('#audioPath').value.trim();
  if (audio) { $('#trSourceSeg button[data-v="file"]').click(); $('#trFile').value = audio; keep($('#trFile')); }
  $('.tab[data-tab="tr"]').click(); uiSync();
}
function renderStart() {
  if (state.cues.length) return;
  const list = $('#list'), audio = state.loaded.audioPath, missing = state.loaded.srtPath;
  const box = document.createElement('div'), items = document.createElement('div');
  box.className = 'start'; items.className = 'st-items';
  const h = document.createElement('h3'), p = document.createElement('p');
  h.textContent = missing ? 'These subtitles could not be opened' : audio ? 'Now add the subtitles' : 'What do you want to study?';
  p.textContent = missing ? baseName(missing) : audio ? 'For ' + baseName(audio) : 'Every subtitle becomes a short clip that you can listen to, repeat and put on a card.';
  p.dir = 'auto';
  if (audio || missing) items.append(startItem('text', 'Choose a subtitle file', 'SRT, VTT or ASS', () => pickPath('srt', 'srtPath')));
  else items.append(startItem('files', 'I have audio and subtitles', 'Choose the audio or video, then its subtitle file', startPick));
  items.append(startItem('voice', audio ? 'Make subtitles from the audio' : 'I have a link, or no subtitles', 'Whisper writes them, on your computer', startTranscribe));
  if (!audio && !missing) items.append(startItem('open', 'Open a saved session', 'Continue with files, ticks and edits', sessOpen));
  box.append(h, p, items);
  const last = sess.path || audio || missing ? null : sessLast(), recent = sessRecent().filter(x => !last || x.path !== last.path).slice(0, 5);
  if (!audio && !missing && (last || recent.length)) {
    const r = document.createElement('div'); r.className = 'st-recent'; r.innerHTML = '<h4>Recent</h4>';
    const add = (name, note, title, fn) => {
      const b = document.createElement('button'); b.className = 'st-row'; b.title = title || ''; b.innerHTML = '<bdi></bdi><span></span>';
      $('bdi', b).textContent = name; $('span', b).textContent = note; b.onclick = fn; r.append(b);
    };
    if (last) add(last.name, 'Continue', last.path, () => sessContinue(last));
    recent.forEach(x => add(sessTitle(x.path), x.when, x.path, () => sessOpenPath(x.path)));
    box.append(r);
  }
  list.replaceChildren(box);
}

const pathInputs = $$('.field').filter(f => $('[data-browse]', f)).map(f => $('input', f));
function pathTail(el) { el.title = el.value; if (document.activeElement !== el) el.scrollLeft = el.scrollWidth; }
pathInputs.forEach(el => { el.addEventListener('blur', () => pathTail(el)); el.addEventListener('change', () => setTimeout(pathTail, 0, el)); });
$$('.tab').forEach(b => b.addEventListener('click', () => pathInputs.forEach(pathTail)));         // hidden fields cannot scroll

function uiSync() {
  document.body.classList.toggle('nocues', !state.cues.length);
  document.body.classList.toggle('nofiles', !sessHasFiles());
  $('.sub2row').hidden = !$('#srt2Path').value.trim();
  const name = sess.path ? sessTitle(sess.path) : baseName(state.loaded.audioPath || state.loaded.srtPath || '');
  document.title = (name ? name + ' · ' : '') + 'Sub Studio';
  renderStart(); pathInputs.forEach(pathTail);
}

// ---- keyboard shortcuts
$('#openKeys').onclick = () => overlayOpen('keysBox');
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.altKey || e.metaKey || !['?', '؟'].includes(e.key)) return;
  if (e.target instanceof Element && e.target.closest('input:not([type=checkbox]), textarea, select')) return;
  if ($$('.overlay').some(o => !o.hidden)) return;
  e.preventDefault(); overlayOpen('keysBox');
});
$$('[data-goto]').forEach(b => b.addEventListener('click', () => $(`.tab[data-tab="${b.dataset.goto}"]`).click()));
addEventListener('resize', () => pathInputs.forEach(pathTail));
document.fonts.ready.then(() => pathInputs.forEach(pathTail));
uiSync();

// SRT -> Text starts with the subtitles that are open in Cut Audio, until another file is chosen there.
let textAuto = '';
$('.tab[data-tab="text"]').addEventListener('click', () => {
  const el = $('#tSrt'), now = state.loaded.srtPath, has = el.value.trim();
  if (now && now !== has && (!has || has === textAuto)) { textAuto = el.value = now; el.dispatchEvent(new Event('change', { bubbles: true })); }
  else if (has && !$('#tOut').value) convert();
});
// A click on the name of a field goes to the field (and screen readers read it).
$$('label:not([for])').forEach(l => {
  if (l.querySelector('input,select,textarea')) return;
  const n = l.nextElementSibling, c = n && (n.matches('input,select,textarea') ? n : n.matches('.field') ? $('input,select,textarea', n) : null);
  if (c && c.id) l.htmlFor = c.id;
});
