// Shadowing in the "One by one" view: repeat the subtitle with a pause to say it, slower speed, record your voice,
// compare (original, then you). Loaded after focus.js, which calls shStop / shSync / shKey; app.js calls fvRate()
// and fires `clipend` when a clip played to its end (not when it was paused).
// Recordings stay in memory only (gone after a reload), one per subtitle.
'use strict';
const sh = { wait: null, cmp: false, rec: null, asking: false, recs: new Map(), mine: new Audio(), tick: null };
const REC_MAX = 60000;
const shActive = () => fvOpenNow() && ed.id === null && $('#tab-cut').classList.contains('active');
const shKeyOf = (c) => $('#audioPath').value.trim() + '|' + c.start;      // ids change when the SRT is saved, times do not
const shMine = () => { const c = fvCue(); return c ? sh.recs.get(shKeyOf(c)) : undefined; };
const fvRate = () => (shActive() ? parseFloat($('#shSpeed').value) || 1 : 1);
// Something other than the original clip is going on: the pause between two repeats, or your recording
const shBusy = () => sh.wait !== null || !sh.mine.paused;

function shStop() {
  clearTimeout(sh.wait); sh.wait = null; sh.cmp = false;
  if (!sh.mine.paused) sh.mine.pause();
}
function shLater(fn, ms) {
  clearTimeout(sh.wait);
  sh.wait = setTimeout(() => { sh.wait = null; if (shActive() && !sh.rec) fn(); fvSync(); }, Math.max(200, ms));
  fvSync();
}
function shGap(c) {
  const v = $('#shPause').value;
  if (v !== 'say') return +v * 1000;
  return ((c.end - c.start + num('preMs') + num('postMs')) / fvRate()) * 1.2 + 400;      // time to say the same sentence
}
document.addEventListener('clipend', e => {
  const c = fvCue();
  if (!c || e.detail !== c.id || !shActive() || sh.rec) return;
  if (sh.cmp) shLater(shPlayMine, 300);
  else if ($('#shRepeat').checked) shLater(() => play(c), shGap(c));
});
// Paused by hand: the comparison ends there. Any new playback ends a waiting repeat and your recording.
player.addEventListener('pause', () => { if (state.stopAt !== Infinity && !player.ended) sh.cmp = false; });
player.addEventListener('play', () => { const cmp = sh.cmp && state.playing === fv.id; shStop(); sh.cmp = cmp; fvSync(); });

function shPlayMine() {
  const url = shMine();
  if (!url) return;
  player.pause();
  sh.mine.src = url;
  sh.mine.play().catch(e => { if (e.name !== 'AbortError') toast('The recording cannot be played.', 'warn'); });
}
sh.mine.addEventListener('ended', () => { if (sh.cmp && $('#shRepeat').checked) shLater(shCompare, 700); else { sh.cmp = false; fvSync(); } });
['play', 'pause'].forEach(ev => sh.mine.addEventListener(ev, () => fvSync()));

function shCompare() {
  const c = fvCue();
  if (!c || !shMine() || !state.audioOk) return;
  shRecStop(); shStop();
  sh.cmp = true;
  if (state.playing === c.id && !player.paused) {               // from the start again, without a pause event
    state.stopAt = (c.end + num('postMs')) / 1000; player.currentTime = Math.max(0, c.start - num('preMs')) / 1000;
  }
  else play(c);
}

// ---- record
const shRecStop = () => { if (sh.rec && sh.rec.state !== 'inactive') sh.rec.stop(); };
async function shRecord() {
  if (sh.rec) return shRecStop();
  const c = fvCue();
  if (!c || sh.asking) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) return toast('This browser cannot record. Use Chrome, Edge or Firefox.', 'warn');
  shStop(); player.pause();
  const key = shKeyOf(c), id = c.id;
  let stream;
  sh.asking = true;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) {
    return toast(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it with the icon next to the address of this page.'
      : e.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not be opened: ' + e.message, 'warn');
  } finally { sh.asking = false; }
  const off = () => stream.getTracks().forEach(t => t.stop());
  if (!shActive() || fv.id !== id) return off();                // moved on while the browser asked
  let rec;
  try { rec = new MediaRecorder(stream); } catch (e) { off(); return toast('This browser cannot record: ' + e.message, 'warn'); }
  const chunks = [], from = Date.now();
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    off(); clearInterval(sh.tick); sh.rec = null;
    if (chunks.length) {
      if (sh.recs.has(key)) URL.revokeObjectURL(sh.recs.get(key));
      sh.recs.set(key, URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'audio/webm' })));
    }
    fvSync();
  };
  sh.rec = rec; rec.start();
  const show = () => {
    const s = Math.floor((Date.now() - from) / 1000);
    $('#shRecTxt').textContent = `Stop ${Math.floor(s / 60)}:${pad(s % 60)}`;
    if (Date.now() - from > REC_MAX) shRecStop();
  };
  sh.tick = setInterval(show, 250);
  fvSync(); show();
}

// ---- buttons, called by fvSync
function shSync() {
  const have = !!shMine(), rec = !!sh.rec;
  $('#shRec').classList.toggle('rec', rec);
  if (!rec) $('#shRecTxt').textContent = have ? 'Record again' : 'Record';
  $('#shMine').disabled = !have || rec;
  $('#shCmp').disabled = !have || rec || !state.audioOk;
  $('#shMine').classList.toggle('on', !sh.mine.paused);
  $('#shCmp').classList.toggle('on', sh.cmp);
}
function shKey(e) {                     // the same letters as in the HTML deck
  const id = { KeyL: 'shRepeat', KeyV: 'shRec', KeyM: 'shMine', KeyC: 'shCmp' }[e.code];
  if (e.repeat || e.shiftKey) return false;
  if (e.code === 'KeyS') {
    const s = $('#shSpeed');
    s.selectedIndex = (s.selectedIndex + 1) % s.options.length;
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (!id) return false;
  $('#' + id).click();
  return true;
}
$('#shRec').onclick = shRecord;
$('#shMine').onclick = () => { const on = !sh.mine.paused; shStop(); if (!on) shPlayMine(); };
$('#shCmp').onclick = () => { if (sh.cmp) { shStop(); player.pause(); fvSync(); } else shCompare(); };
$('#shSpeed').addEventListener('change', () => { player.playbackRate = fvRate(); });
$('#shRepeat').addEventListener('change', () => { if (!$('#shRepeat').checked && sh.wait !== null) { shStop(); fvSync(); } });
$$('.tab').forEach(b => b.addEventListener('click', () => {         // no sound from a hidden tab
  if (b.dataset.tab === 'cut' || !fvOpenNow()) return;
  shRecStop(); if (shBusy() || sh.cmp || $('#shRepeat').checked) { shStop(); if (state.playing === fv.id) player.pause(); }
  fvSync();
}));
