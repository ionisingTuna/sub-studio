// Shadowing in the "One by one" view: repeat the subtitle with a pause to say it, slower speed, record your voice,
// compare (original, then you), both waveforms on one time scale, and Hands-free: listen, speak, hear yourself, next.
// Loaded after focus.js, which calls shStop / shSync / shKey; app.js calls fvRate() and fires `clipend` when a clip
// played to its end (not when it was paused). Recordings stay in memory only (gone after a reload), one per subtitle.
'use strict';
const sh = { wait: null, cmp: false, auto: null, rec: null, asking: false, recs: new Map(), mine: new Audio(), stream: null, orig: new Map() };
const REC_MAX = 60000, TICK = 50, PEAK_MS = 10, RATE = 24000;
const shActive = () => fvOpenNow() && ed.id === null && $('#tab-cut').classList.contains('active');
const shKeyOf = (c) => $('#audioPath').value.trim() + '|' + c.start;      // ids change when the SRT is saved, times do not
const shMine = () => { const c = fvCue(); return c ? sh.recs.get(shKeyOf(c)) : undefined; };      // {url, peaks, ms}
const fvRate = () => (shActive() ? parseFloat($('#shSpeed').value) || 1 : 1);
// Something other than the original clip is going on: the pause between two repeats, your recording, Hands-free
const shBusy = () => sh.wait !== null || !sh.mine.paused || !!sh.auto;

function shHush() {                     // what is heard or waits now; a comparison or Hands-free goes on
  clearTimeout(sh.wait); sh.wait = null;
  if (!sh.mine.paused) sh.mine.pause();
}
function shStop() {                     // everything except a recording you started yourself (shRecStop)
  const auto = sh.auto;
  shHush(); sh.cmp = false; sh.auto = null;
  if (auto) { if (sh.rec) shRecStop(); else shMicOff(); }
}
function shLater(fn, ms) {
  clearTimeout(sh.wait);
  sh.wait = setTimeout(() => { sh.wait = null; const c = fvCue(); if (c && shActive() && !sh.rec) fn(c); fvSync(); }, Math.max(200, ms));
  fvSync();
}
const shClipMs = (c) => c.end - c.start + num('preMs') + num('postMs');
function shGap(c) {
  const v = $('#shPause').value;
  return v !== 'say' ? +v * 1000 : (shClipMs(c) / fvRate()) * 1.2 + 400;      // time to say the same sentence
}
function shPlayOrig(c, at = 0) {        // from the start, also when it is playing already (no pause event then)
  if (state.playing === c.id && !player.paused) {
    state.stopAt = (c.end + num('postMs')) / 1000; player.currentTime = Math.max(0, c.start - num('preMs')) / 1000 + at;
  } else { play(c); if (at) { state.from += at; if (player.readyState >= 1) player.currentTime = state.from; } }
}
document.addEventListener('clipend', e => {
  const c = fvCue();
  if (!c || e.detail !== c.id || !shActive() || sh.rec) return;
  if (sh.auto) shRecStart(true);
  else if (sh.cmp) shLater(shPlayMine, 300);
  else if ($('#shRepeat').checked) shLater(x => play(x), shGap(c));
});
// Paused by hand: the comparison and Hands-free end there. Any new playback ends a waiting repeat and your recording.
player.addEventListener('pause', () => { if (state.stopAt !== Infinity && !player.ended && player.paused) { shStop(); fvSync(); } });
player.addEventListener('play', () => { if (state.playing === fv.id) shHush(); else shStop(); fvSync(); });

function shPlayMine(at = 0) {
  const m = shMine();
  if (!m) return;
  player.pause();
  if (sh.mine.src !== m.url) sh.mine.src = m.url;
  sh.mine.currentTime = typeof at === 'number' ? at : 0;
  sh.mine.play().catch(e => { if (e.name !== 'AbortError') { shStop(); fvSync(); toast('The recording cannot be played.', 'warn'); } });
}
sh.mine.addEventListener('ended', () => {
  if (sh.auto) shAutoNext();
  else if (sh.cmp && $('#shRepeat').checked) shLater(shCompare, 700);
  else { sh.cmp = false; fvSync(); }
});
['play', 'pause'].forEach(ev => sh.mine.addEventListener(ev, () => fvSync()));

function shCompare() {
  const c = fvCue();
  if (!c || !shMine() || !state.audioOk) return;
  shRecStop(); shStop();
  sh.cmp = true;
  shPlayOrig(c);
}

// ---- Hands-free: original -> you speak (ends by itself when you are silent) -> your voice; N times, then the next subtitle
async function shAutoStart() {
  if (sh.auto) { player.pause(); shStop(); return fvSync(); }
  const c = fvCue();
  if (!c || sh.asking) return;
  if (!state.audioOk) return toast('Choose an audio file first.', 'warn');
  if (fv.editing && !fvEditSave()) return;
  shRecStop(); shStop(); player.pause();
  const id = c.id;
  if (!(await shMicOn())) return;
  if (!shActive() || fv.id !== id || sh.rec) { if (!sh.rec) shMicOff(); return; }      // moved on while the browser asked
  sh.auto = { round: 1 };
  shPlayOrig(fvCue());
}
function shAutoNext() {
  if (sh.auto.round < +$('#shTimes').value) { sh.auto.round++; return shLater(x => shPlayOrig(x), 500); }
  const vis = visibleIds(), next = vis[vis.indexOf(fv.id) + 1];
  if (next === undefined) { shStop(); fvSync(); return toast('That was the last subtitle.', 'ok'); }
  shLater(() => {
    const run = sh.auto; sh.auto = null;                                   // fvGo ends everything of the old subtitle
    fvGo(next, false);
    if (fv.id !== next) { shMicOff(); return; }
    sh.auto = Object.assign(run, { round: 1 });
    shPlayOrig(fvCue());
  }, 700);
}

// ---- microphone and recording
async function shMicOn() {
  if (sh.stream && sh.stream.active) return true;
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('This browser cannot record. Use Chrome, Edge or Firefox.', 'warn'); return false; }
  sh.asking = true;
  try { sh.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); return true; }
  catch (e) {
    toast(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it with the icon next to the address of this page.'
      : e.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not be opened: ' + e.message, 'warn');
    return false;
  } finally { sh.asking = false; }
}
function shMicOff() { if (sh.stream) sh.stream.getTracks().forEach(t => t.stop()); sh.stream = null; }
function shRecStop() { if (sh.rec && sh.rec.state !== 'inactive') sh.rec.stop(); }

async function shRecord() {
  if (sh.rec) return shRecStop();                                          // in Hands-free: "I am done", it goes on
  const c = fvCue();
  if (!c || sh.asking) return;
  shStop(); player.pause();
  const id = c.id;
  if (!(await shMicOn())) return;
  if (!shActive() || fv.id !== id) return shMicOff();                      // moved on while the browser asked
  shRecStart(false);
}
// Silence that ends a Hands-free recording: longer than the longest pause inside the original sentence.
function shQuiet(c) {
  const o = shOrig(c); let run = 0, most = 0;
  if (o.peaks && o.speech) for (let i = o.speech[0]; i <= o.speech[1]; i++) { run = o.peaks[i] > 0.1 ? 0 : run + 1; most = Math.max(most, run); }
  return Math.min(3000, Math.max(1000, most * (o.peaks ? o.ms / o.peaks.length : 0) / fvRate() + 500));
}
function shRecStart(auto) {
  const c = fvCue(), key = shKeyOf(c), run = sh.auto, limit = shClipMs(c) / fvRate() * 1.6 + 2500, quiet = auto ? shQuiet(c) : 0;
  let rec, ctx, an;
  try {
    rec = new MediaRecorder(sh.stream);
    ctx = new (window.AudioContext || window.webkitAudioContext)(); an = ctx.createAnalyser(); an.fftSize = 2048;
    ctx.createMediaStreamSource(sh.stream).connect(an); ctx.resume();
  } catch (e) { if (ctx) ctx.close(); shStop(); shMicOff(); fvSync(); return toast('This browser cannot record: ' + e.message, 'warn'); }
  const chunks = [], from = Date.now(), buf = new Float32Array(an.fftSize), live = [];
  let floor = 1, loud = 0, last = 0, tick = null;
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = async () => {
    clearInterval(tick); ctx.close(); sh.rec = null; sh.live = null;
    if (!sh.auto) shMicOff();
    fvSync();
    const take = await shTake(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
    if (take) {
      const old = sh.recs.get(key);
      if (old) { if (sh.mine.src === old.url) { sh.mine.pause(); sh.mine.removeAttribute('src'); } URL.revokeObjectURL(old.url); }
      sh.recs.set(key, take);
    } else toast('Nothing was heard. Check that the right microphone is on, then record again.', 'warn');
    if (run && sh.auto === run) { if (take) shPlayMine(); else shStop(); }
    fvSync();
  };
  sh.rec = rec; sh.live = live; rec.start();
  const show = () => {
    const ms = Date.now() - from, s = Math.floor(ms / 1000);
    an.getFloatTimeDomainData(buf);
    let top = 0; for (const v of buf) top = Math.max(top, Math.abs(v));
    while (live.length * PEAK_MS < ms) live.push(top);                    // timers are late in a busy browser: keep the time scale
    if (ms > 150) floor = Math.min(floor, Math.max(top, 0.002));
    if (top > Math.max(0.02, floor * 4)) { loud++; last = ms; }
    $('#shRecTxt').textContent = `Stop ${Math.floor(s / 60)}:${pad(s % 60)}`;
    shDraw();
    const spoke = loud >= 3;
    if (ms > REC_MAX || (auto && (spoke ? ms - last > quiet || ms > limit + 4000 : ms > limit + 1500))) shRecStop();
  };
  tick = setInterval(show, TICK);
  fvSync(); show();
}

// Your voice without the silence around it, at a normal volume, as WAV. null = nothing was heard.
async function shTake(blob) {
  if (!blob.size) return null;
  let x;
  try { x = (await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer())).getChannelData(0); }
  catch (e) { return { url: URL.createObjectURL(blob), peaks: null, ms: 0 }; }          // still playable
  const p = shPeaks(x, RATE * PEAK_MS / 1000), top = p.reduce((a, b) => Math.max(a, b), 0);
  if (top < 0.01) return null;
  const [a, b] = shSpeech(p, top), step = RATE * PEAK_MS / 1000;
  const cut = x.subarray(Math.max(0, a - 8) * step, Math.min(x.length, (b + 12) * step)), gain = Math.min(8, 0.9 / top);
  const wav = new DataView(new ArrayBuffer(44 + cut.length * 2)), str = (o, s) => [...s].forEach((ch, i) => wav.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); wav.setUint32(4, 36 + cut.length * 2, true); str(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, RATE, true); wav.setUint32(28, RATE * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); str(36, 'data'); wav.setUint32(40, cut.length * 2, true);
  for (let i = 0; i < cut.length; i++) wav.setInt16(44 + i * 2, Math.max(-1, Math.min(1, cut[i] * gain)) * 32767, true);
  return { url: URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })), peaks: shPeaks(cut, step).map(v => v / top), ms: cut.length / RATE * 1000 };
}
function shPeaks(x, step) {
  const out = [];
  for (let i = 0; i < x.length; i += step) { let m = 0; for (let k = i; k < Math.min(i + step, x.length); k++) m = Math.max(m, Math.abs(x[k])); out.push(m); }
  return out;
}
// First and last peak that belong to speech; a single click is not speech.
function shSpeech(p, top) {
  const on = (i) => p[i] > top * 0.1, run = (i, d) => on(i) && [1, 2, 3, 4].filter(k => on(i + d * k)).length >= 2;
  let a = 0, b = p.length - 1;
  while (a < p.length && !run(a, 1)) a++;
  while (b > a && !run(b, -1)) b--;
  return a < b ? [a, b] : [0, p.length - 1];
}

// ---- both waveforms: the original at the chosen speed, your voice below it from the same start of speech
function shOrig(c) {                    // peaks of the original clip, fetched once
  const from = Math.max(0, c.start - num('preMs')), to = c.end + num('postMs'), key = `${state.loaded.audioPath}|${from}|${to}`;
  if (!sh.orig.has(key)) {
    const o = { peaks: null, ms: to - from }; sh.orig.set(key, o);
    if (sh.orig.size > 200) sh.orig.delete(sh.orig.keys().next().value);
    api('/api/peaks', { start: from, end: to, buckets: Math.max(50, Math.min(2000, Math.round((to - from) / PEAK_MS))) })
      .then(d => { o.peaks = d.peaks; o.speech = shSpeech(d.peaks, 1); shDraw(); }).catch(() => { o.none = true; });      // no ffmpeg: only your voice
  }
  return sh.orig.get(key);
}
function shScale() {                    // px <-> ms of both lanes
  const c = fvCue(), o = c && state.audioOk && shActive() ? shOrig(c) : null, m = shMine(), rate = fvRate();
  const bucket = o && o.peaks ? o.ms / o.peaks.length : PEAK_MS;
  const lead = o && o.speech ? Math.max(0, o.speech[0] * bucket / rate - 80) : 0;
  const mine = sh.live ? sh.live.length * PEAK_MS : m ? m.ms : 0;
  return { o, m, rate, lead: sh.live ? 0 : lead, bucket, total: Math.max(500, o ? o.ms / rate : 0, mine + (sh.live ? 0 : lead)) };
}
function shLane(cv, peaks, stepMs, off, total, color, head) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight, g = cv.getContext('2d');
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.fillStyle = color;
  const at = (x) => peaks.slice(Math.max(0, Math.floor((x / w * total - off) / stepMs)), Math.max(0, Math.ceil(((x + 3) / w * total - off) / stepMs)));
  for (let x = 0; peaks && x < w; x += 3) {
    const seg = at(x); if (!seg.length) continue;
    const v = Math.max(1, Math.min(1, Math.max(...seg)) * (h / 2 - 2));
    g.globalAlpha = head === null || x / w * total <= head ? 0.95 : 0.45; g.fillRect(x, h / 2 - v, 2, v * 2);
  }
  g.globalAlpha = 1;
  if (head !== null) g.fillRect(head / total * w, 0, 1.5, h);
}
function shDraw() {
  const box = $('#shWaves'), c = fvCue();
  const on = !!c && !fv.editing && (!!sh.rec || !!sh.auto || !!shMine());
  box.hidden = !on;
  if (!on || !shActive()) return;
  const s = shScale(), css = getComputedStyle(document.body), v = (n) => css.getPropertyValue(n).trim(), secs = (ms) => (ms / 1000).toFixed(1) + ' s';
  const playing = state.playing === c.id && !player.paused, start = Math.max(0, c.start - num('preMs'));
  shLane($('#shWaveO'), s.o && s.o.peaks, s.bucket / s.rate, 0, s.total, v('--muted'), playing ? (player.currentTime * 1000 - start) / s.rate : null);
  shLane($('#shWaveM'), sh.live ? sh.live.map(x => x * 3) : s.m && s.m.peaks, PEAK_MS, s.lead, s.total, v(sh.live ? '--danger' : '--accent'), sh.mine.paused ? null : sh.mine.currentTime * 1000 + s.lead);
  $('#shMsO').textContent = s.o && s.o.speech ? secs((s.o.speech[1] - s.o.speech[0]) * s.bucket / s.rate) : '';
  $('#shMsM').textContent = sh.live ? '' : s.m && s.m.ms ? secs(Math.max(0, s.m.ms - 200)) : '';
  if ((playing || !sh.mine.paused) && !sh.raf) sh.raf = requestAnimationFrame(() => { sh.raf = 0; shDraw(); });
}
$('#shWaveO').onclick = (e) => {
  const c = fvCue(), s = shScale(); if (!c || !state.audioOk) return;
  shStop(); shPlayOrig(c, Math.min(s.total * e.offsetX / e.target.clientWidth * s.rate, shClipMs(c) - 100) / 1000);
};
$('#shWaveM').onclick = (e) => {
  const s = shScale(); if (!s.m || sh.rec) return;
  shStop(); shPlayMine(Math.max(0, Math.min(s.m.ms - 50, s.total * e.offsetX / e.target.clientWidth - s.lead)) / 1000);
};
window.addEventListener('resize', shDraw);
document.addEventListener('themechange', shDraw);

// ---- buttons, called by fvSync
function shSync() {
  const have = !!shMine(), rec = !!sh.rec, auto = sh.auto;
  $('#shRec').classList.toggle('rec', rec);
  if (!rec) $('#shRecTxt').textContent = have ? 'Record again' : 'Record';
  $('#shMine').disabled = !have || rec;
  $('#shCmp').disabled = !have || rec || !state.audioOk;
  $('#shMine').classList.toggle('on', !sh.mine.paused && !sh.cmp);
  $('#shCmp').classList.toggle('on', sh.cmp);
  $('#shAuto').classList.toggle('on', !!auto);
  $('#shAutoTxt').textContent = auto ? 'Stop' : 'Hands-free';
  $('#shAuto').disabled = !state.audioOk;
  $('#shPauseBox').hidden = !$('#shRepeat').checked;
  $('#focusView').classList.toggle('blind', $('#shBlind').checked);
  const n = +$('#shTimes').value, step = rec ? 'Your turn: speak now' : !auto ? '' : !sh.mine.paused ? 'Your voice' : !player.paused ? 'Listen' : '\u00a0';
  $('#shStep').textContent = step + (auto && step.trim() && n > 1 ? ` · ${auto.round} of ${n}` : '');
  $('#shStep').classList.toggle('rec', rec);
  shDraw();
}
function shKey(e) {                     // L S V M C as in the HTML deck
  const id = { KeyL: 'shRepeat', KeyV: 'shRec', KeyM: 'shMine', KeyC: 'shCmp', KeyA: 'shAuto', KeyH: 'shBlind' }[e.code];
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
$('#shAuto').onclick = shAutoStart;
$('#shMine').onclick = () => { const on = !sh.mine.paused; shStop(); if (!on) shPlayMine(); };
$('#shCmp').onclick = () => { if (sh.cmp) { shStop(); player.pause(); fvSync(); } else shCompare(); };
$('#shSpeed').addEventListener('change', () => { player.playbackRate = fvRate(); fvSync(); });
$('#shRepeat').addEventListener('change', () => { if (!$('#shRepeat').checked && sh.wait !== null && !sh.auto) shStop(); fvSync(); });
['#shBlind', '#shTimes'].forEach(s => $(s).addEventListener('change', () => fvSync()));
$$('.tab').forEach(b => b.addEventListener('click', () => {         // no sound from a hidden tab
  if (b.dataset.tab === 'cut' || !fvOpenNow()) return;
  const go = shBusy() || sh.cmp || $('#shRepeat').checked;
  shRecStop(); shStop();
  if (go && state.playing === fv.id) player.pause();
  fvSync();
}));
