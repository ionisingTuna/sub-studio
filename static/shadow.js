// Shadowing in the "One by one" view: repeat the subtitle with a pause to say it, slower speed, record your voice,
// compare (original, then you), both waveforms on one time scale, and Hands-free: listen, speak, hear yourself, next.
// Loaded after focus.js, which calls shStop / shSync / shKey; app.js calls fvRate() and fires `clipend` when a clip
// played to its end (not when it was paused). Recordings stay in memory only (gone after a reload), one per subtitle.
'use strict';
const sh = { wait: null, cmp: false, auto: null, rec: null, asking: false, recs: new Map(), mine: new Audio(), mic: null, orig: new Map() };
const REC_MAX = 60000, PEAK_MS = 10, TAIL = 180, MIC_KEEP = 30000;
const shActive = () => fvOpenNow() && ed.id === null && $('#tab-cut').classList.contains('active');
const shKeyOf = (c) => $('#audioPath').value.trim() + '|' + c.start;      // ids change when the SRT is saved, times do not
const shMine = () => { const c = fvCue(); return c ? sh.recs.get(shKeyOf(c)) : undefined; };      // see shTake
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
  if (auto) { shRecStop(); shMicLater(); }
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
  if (sh.auto) shAutoChecked();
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
  shRecStop(); shStop(); player.pause();
  const id = c.id;
  if (!(await shMicOn())) return;
  if (!shActive() || fv.id !== id || sh.rec) { shMicLater(); return; }      // moved on while the browser asked
  sh.auto = { round: 1 };
  shPlayOrig(fvCue());
}
async function shAutoChecked() {        // "Check my words": wait for the answer and leave time to read it
  const run = sh.auto, m = shMine();
  if (!m || !m.check) return shAutoNext(500);
  if (m.check.wait) { fvSync(); await Promise.race([m.check.wait, new Promise(r => setTimeout(r, 20000))]); }
  if (sh.auto === run) shAutoNext(m.check.words ? 2500 : 500);
}
function shAutoNext(pause) {
  if (sh.auto.round < +$('#shTimes').value) { sh.auto.round++; return shLater(x => shPlayOrig(x), pause); }
  const vis = visibleIds(), next = vis[vis.indexOf(fv.id) + 1];
  if (next === undefined) { shStop(); fvSync(); return toast('That was the last subtitle.', 'ok'); }
  shLater(() => {
    const run = sh.auto; sh.auto = null;                                   // fvGo ends everything of the old subtitle
    fvGo(next, false);
    if (fv.id !== next) return shMicLater();
    sh.auto = Object.assign(run, { round: 1 });
    shPlayOrig(fvCue());
  }, pause + 200);
}

// ---- microphone and recording
// The samples come straight from the microphone (AudioWorklet), so a recording begins exactly when it says so. Opening
// a microphone takes up to a second and that part would be lost: "speak now" appears only when sound arrives, and the
// microphone stays open MIC_KEEP ms for the next take. No noise suppression / echo cancelling / auto level by the browser:
// they swallow the first sounds; shTake sets the level.
const MIC_NODE = `registerProcessor('sub-mic', class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(1024); this.n = 0; }
  process(inp) {
    const x = inp[0][0];
    if (x) for (let i = 0; i < x.length; i++) { this.b[this.n++] = x[i]; if (this.n === 1024) { this.port.postMessage(this.b.slice()); this.n = 0; } }
    return true;
  }
});`;
async function shMicOn() {
  clearTimeout(sh.micTimer);
  if (sh.mic && sh.mic.stream.active) return true;
  shMicOff();
  if (!navigator.mediaDevices || !window.AudioWorkletNode) { toast('This browser cannot record. Use Chrome, Edge or Firefox.', 'warn'); return false; }
  const mic = { stream: null, ctx: null, on: null };
  sh.asking = true; fvSync();
  try {
    mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    mic.ctx = new AudioContext();
    const url = URL.createObjectURL(new Blob([MIC_NODE], { type: 'text/javascript' }));
    try { await mic.ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    mic.node = new AudioWorkletNode(mic.ctx, 'sub-mic', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    const heard = new Promise(done => { mic.on = (x) => { if (x.some(v => v !== 0)) done(); }; });
    mic.node.port.onmessage = (e) => { if (mic.on) mic.on(e.data); };
    mic.ctx.createMediaStreamSource(mic.stream).connect(mic.node);
    mic.ctx.resume();
    await Promise.race([heard, new Promise(r => setTimeout(r, 1500))]);     // a muted microphone sends only zeros
    mic.on = null;
    mic.stream.getTracks().forEach(t => { t.onended = () => { if (sh.mic === mic) { shRecStop(); shMicOff(); } }; });      // unplugged
    sh.mic = mic;
    return true;
  } catch (e) {
    if (mic.stream) mic.stream.getTracks().forEach(t => t.stop());
    if (mic.ctx) mic.ctx.close();
    toast(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it with the icon next to the address of this page.'
      : e.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not be opened: ' + e.message, 'warn');
    return false;
  } finally { sh.asking = false; fvSync(); }
}
function shMicOff() {
  clearTimeout(sh.micTimer);
  const mic = sh.mic; sh.mic = null;
  if (mic) { mic.on = null; mic.stream.getTracks().forEach(t => t.stop()); mic.ctx.close(); }
}
function shMicLater() { clearTimeout(sh.micTimer); sh.micTimer = setTimeout(() => { if (!sh.rec && !sh.auto && !sh.asking) shMicOff(); }, MIC_KEEP); }
// tail: the user says "done"; sound still on its way from the microphone is kept
function shRecStop(tail) {
  const rec = sh.rec;
  if (!rec) return;
  if (tail !== true) rec.finish(); else if (!rec.end) rec.end = setTimeout(rec.finish, TAIL);
}

async function shRecord() {
  if (sh.rec) return shRecStop(true);                                      // in Hands-free: "I am done", it goes on
  const c = fvCue();
  if (!c || sh.asking) return;
  shStop(); player.pause();
  const id = c.id;
  if (!(await shMicOn())) return;
  if (!shActive() || fv.id !== id) return shMicLater();                    // moved on while the browser asked
  shRecStart(false);
}
// Silence that ends a recording by itself (Hands-free, or Auto-stop): 1 s, or longer than the longest pause inside the original sentence.
function shQuiet(c) {
  const o = shOrig(c); let run = 0, most = 0;
  if (o.peaks && o.speech) for (let i = o.speech[0]; i <= o.speech[1]; i++) { run = o.peaks[i] > 0.1 ? 0 : run + 1; most = Math.max(most, run); }
  return Math.min(3000, Math.max(1000, most * (o.peaks ? o.ms / o.peaks.length : 0) / fvRate() + 500));
}
function shRecStart(auto) {
  const mic = sh.mic;
  if (!mic) { shStop(); return fvSync(); }
  const c = fvCue(), key = shKeyOf(c), run = sh.auto, limit = shClipMs(c) / fvRate() * 1.6 + 2500;
  const rate = mic.ctx.sampleRate, step = Math.round(rate * PEAK_MS / 1000), chunks = [], live = [], rec = { end: null };
  let n = 0, top = 0, floor = 1, loud = 0, last = 0;
  clearTimeout(sh.micTimer);
  rec.finish = () => {
    if (sh.rec !== rec) return;
    clearTimeout(rec.end); mic.on = null; sh.rec = null; sh.live = null;
    if (!sh.auto) shMicLater();
    const x = new Float32Array(n); let at = 0;
    chunks.forEach(b => { x.set(b, at); at += b.length; });
    const take = shTake(x, rate, step);
    if (take) {
      const old = sh.recs.get(key);
      if (old) { if (sh.mine.src === old.url) { sh.mine.pause(); sh.mine.removeAttribute('src'); } URL.revokeObjectURL(old.url); }
      sh.recs.set(key, take);
      if ($('#shCheck').checked) shCheckTake(take, c);
    } else toast('Nothing was heard. Check that the right microphone is on, then record again.', 'warn');
    if (run && sh.auto === run) { if (take) shPlayMine(); else shStop(); }
    fvSync();
  };
  const show = () => { const s = Math.floor(n / rate); $('#shRecTxt').textContent = `Stop ${Math.floor(s / 60)}:${pad(s % 60)}`; shDraw(); };
  mic.on = (b) => {
    chunks.push(b);
    for (const v of b) {
      top = Math.max(top, Math.abs(v)); n++;
      if (n % step) continue;
      live.push(top); top = 0;
      if (live.length % 5) continue;                                       // every 50 ms: is that a voice?
      const ms = live.length * PEAK_MS, now = Math.max(...live.slice(-5));
      if (ms > 150) floor = Math.min(floor, Math.max(now, 0.002));
      if (now > Math.max(0.008, floor * 3)) { loud++; last = ms; }
    }
    show();
    const ms = n / rate * 1000;
    if (!auto && !player.paused) last = ms;                                // speaking along with the original: wait for its end
    const ends = auto || $('#shEnds').checked, still = ms - last > shQuiet(c);      // asked each time: the peaks of the original may still be on their way
    if (ms > REC_MAX || (ends && (loud >= 3 ? still : still && ms > limit + 1500)) || (auto && ms > limit + 4000)) shRecStop();
  };
  sh.rec = rec; sh.live = live;
  if ($('#shCheck').checked) shModels().then(ok => { if (ok) shUnclear(c); });      // the work begins while you speak
  fvSync(); show();
}

// Your voice without the silence around it, at a normal volume, as WAV. null = nothing was heard.
// {url, blob, peaks, ms (length), lead (ms before the voice), said (ms of voice), check}
function shTake(x, rate, step) {
  const mean = x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0;
  for (let i = 0; i < x.length; i++) x[i] -= mean;
  const p = shPeaks(x, step), top = p.reduce((a, b) => Math.max(a, b), 0);
  if (top < 0.004) return null;
  const [a, b] = shSpeech(p, top), a0 = Math.max(0, a - 25), b1 = Math.min(p.length, b + 26);      // soft first and last sounds stay
  const cut = x.subarray(a0 * step, Math.min(x.length, b1 * step)), gain = Math.min(30, 0.9 / top);
  const wav = new DataView(new ArrayBuffer(44 + cut.length * 2)), str = (o, s) => [...s].forEach((ch, i) => wav.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); wav.setUint32(4, 36 + cut.length * 2, true); str(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); str(36, 'data'); wav.setUint32(40, cut.length * 2, true);
  for (let i = 0; i < cut.length; i++) wav.setInt16(44 + i * 2, Math.max(-1, Math.min(1, cut[i] * gain)) * 32767, true);
  const blob = new Blob([wav], { type: 'audio/wav' });
  return { url: URL.createObjectURL(blob), blob, peaks: p.slice(a0, b1).map(v => v / top), ms: cut.length / rate * 1000, lead: (a - a0) * PEAK_MS, said: (b - a) * PEAK_MS };
}
function shPeaks(x, step) {
  const out = [];
  for (let i = 0; i < x.length; i += step) { let m = 0; for (let k = i; k < Math.min(i + step, x.length); k++) m = Math.max(m, Math.abs(x[k])); out.push(m); }
  return out;
}
// First and last peak that belong to speech; a single click is not speech.
function shSpeech(p, top) {
  const noise = [...p].sort((x, y) => x - y)[Math.floor(p.length / 10)] || 0, least = Math.min(top * 0.2, Math.max(top * 0.04, noise * 3));
  const on = (i) => p[i] > least, run = (i, d) => on(i) && [1, 2, 3, 4].filter(k => on(i + d * k)).length >= 2;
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
  const lead = o && o.speech && m ? o.speech[0] * bucket / rate - (m.lead || 0) : 0;      // both begin to speak at the same place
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
  const on = !!c && ed.id === null && (sh.asking || !!sh.rec || !!sh.auto || !!shMine());
  box.hidden = !on;
  if (!on || !shActive()) return;
  const s = shScale(), css = getComputedStyle(document.body), v = (n) => css.getPropertyValue(n).trim(), secs = (ms) => (ms / 1000).toFixed(1) + ' s';
  const playing = state.playing === c.id && !player.paused, start = Math.max(0, c.start - num('preMs'));
  shLane($('#shWaveO'), s.o && s.o.peaks, s.bucket / s.rate, 0, s.total, v('--muted'), playing ? (player.currentTime * 1000 - start) / s.rate : null);
  shLane($('#shWaveM'), sh.live ? sh.live.map(x => x * 3) : s.m && s.m.peaks, PEAK_MS, s.lead, s.total, v(sh.live ? '--danger' : '--accent'), sh.mine.paused ? null : sh.mine.currentTime * 1000 + s.lead);
  $('#shMsO').textContent = s.o && s.o.speech ? secs((s.o.speech[1] - s.o.speech[0]) * s.bucket / s.rate) : '';
  $('#shMsM').textContent = sh.live ? '' : s.m && s.m.ms ? secs(s.m.said) : '';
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

// ---- Check my words: Whisper writes down the recording; compared with the subtitle, right words are green, others red.
// It gets only the sound, never the sentence, or it would "hear" what it expects.
const shWhisper = () => ({ python: $('#trPython').value || '', device: $('#trDevice').value, model: $('#shModel').value || ssGet('shModel', '') });
async function shModels() {             // loads the model in the background and fills the list
  try {
    const d = await api('/api/speech/warm', shWhisper()), s = $('#shModel');
    if (s.options.length !== d.models.length) s.innerHTML = d.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    s.value = d.model;
    return true;
  } catch (e) { toast(e.message, 'warn'); $('#shCheck').checked = false; keep($('#shCheck')); fvSync(); return false; }
}
async function shPcm(blob) {            // 16 kHz 16-bit samples as base64
  const x = (await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer())).getChannelData(0);
  const b = new Uint8Array(Int16Array.from(x, v => Math.max(-1, Math.min(1, v)) * 32767).buffer);
  let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
// Whisper mishears some words even in the original. Those cannot be judged in your voice: shown grey, not red.
const shUnclearOf = new Map();
function shUnclear(c) {
  const key = shKeyOf(c) + '|' + c.end + '|' + c.text + '|' + $('#shModel').value;
  if (!shUnclearOf.has(key)) shUnclearOf.set(key, (async () => {
    if (!state.audioOk) return new Set();
    const want = cleanText(c.text);
    try {
      const d = await api('/api/speech/check', { ...shWhisper(), start: Math.max(0, c.start - num('preMs')), end: c.end + num('postMs'), digits: /\d/.test(want) });
      return new Set(shDiff(d.text, want).filter(x => x.w && x.t !== 'good').map(x => shNorm(x.w)));
    } catch (e) { shUnclearOf.delete(key); return new Set(); }
  })());
  return shUnclearOf.get(key);
}
// Ahead of time, when a subtitle is shown: the model and what Whisper hears in the original. Then only your voice is left.
function shAhead() {
  clearTimeout(sh.ahead);
  if (!$('#shCheck').checked || !state.audioOk) return;
  sh.ahead = setTimeout(async () => { if (shActive() && fvCue() && await shModels() && shActive() && fvCue()) shUnclear(fvCue()); }, 700);
}
function shCheckTake(take, c) {
  const want = cleanText(c.text), check = take.check = {};
  check.wait = (async () => {
    try {
      const unclear = await shUnclear(c);
      const d = await api('/api/speech/check', { ...shWhisper(), pcm: await shPcm(take.blob), start: c.start, digits: /\d/.test(want) });
      check.words = shDiff(d.text, want).map(x => (x.w && x.t !== 'good' && unclear.has(shNorm(x.w)) ? { ...x, t: 'unclear' } : x));
    } catch (e) { check.error = e.message; }
    check.wait = null; fvSync();
  })();
}
// The words of the subtitle in order, each with what was heard for it: [{t, w, h}]
// t = good | close (nearly right: "spisa" for "spiser") | wrong (h = '' when nothing was heard) | extra (only h)
const shNorm = (w) => w.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function shLike(a, b) {                 // 1 = the same letters, 0 = nothing in common (edit distance)
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length, 1);
}
function shDiff(heard, want) {
  const split = (t) => t.replace(/[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f]/g, ' $& ').split(/\s+/).filter(shNorm);      // no spaces between words there
  const join = (a, b) => {              // "student byen" and "studentbyen" are the same word
    const have = new Set(b.map(shNorm)), out = [];
    for (let i = 0; i < a.length; i++) {
      if (i + 1 < a.length && !have.has(shNorm(a[i])) && have.has(shNorm(a[i] + a[i + 1]))) out.push(a[i] + a[++i]); else out.push(a[i]);
    }
    return out;
  };
  let h = split(heard), w = split(want);
  h = join(h, w); w = join(w, h);
  // cheapest way to lay the heard words under the wanted ones; similar words go together, a word left alone costs GAP
  const GAP = 0.55, like = w.map(x => h.map(y => shLike(shNorm(x), shNorm(y)))), pair = (i, j) => (like[i][j] === 1 ? 0 : 0.3 + 0.8 * (1 - like[i][j]));
  const C = Array.from({ length: w.length + 1 }, () => new Array(h.length + 1).fill(0));
  for (let i = w.length; i >= 0; i--) for (let j = h.length; j >= 0; j--) {
    if (i === w.length || j === h.length) C[i][j] = (w.length - i + h.length - j) * GAP;
    else C[i][j] = Math.min(C[i + 1][j + 1] + pair(i, j), C[i + 1][j] + GAP, C[i][j + 1] + GAP);
  }
  const out = [], bare = (x) => x.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  for (let i = 0, j = 0; i < w.length || j < h.length;) {
    if (i < w.length && j < h.length && Math.abs(C[i][j] - C[i + 1][j + 1] - pair(i, j)) < 1e-9) {
      out.push({ t: like[i][j] === 1 ? 'good' : like[i][j] >= 0.5 ? 'close' : 'wrong', w: w[i++], h: bare(h[j++]) });
    } else if (j === h.length || (i < w.length && Math.abs(C[i][j] - C[i + 1][j] - GAP) < 1e-9)) out.push({ t: 'wrong', w: w[i++], h: '' });
    else out.push({ t: 'extra', h: bare(h[j++]) });
  }
  return out;
}
function shShowWords() {
  const box = $('#shWords'), m = shMine(), k = m && m.check;
  box.hidden = $('#shWordsLab').hidden = !k || !!sh.rec;
  if (box.hidden) return;
  $('#shScore').textContent = '';
  if (k.wait) { box.innerHTML = '<small class="sh-note"><span class="spin"></span> Checking your words…</small>'; return; }
  if (k.error) { box.innerHTML = `<small class="sh-note">Not checked: ${esc(k.error)}</small>`; return; }
  const n = (t) => k.words.filter(x => x.t === t).length, good = n('good'), all = good + n('close') + n('wrong');
  const says = { good: 'Right', close: 'Nearly right', wrong: 'Wrong', unclear: 'Not judged', extra: 'Not in the subtitle' };
  const word = (x) => `<span class="sh-w ${x.t}" title="${says[x.t]}${x.h && x.t !== 'good' ? '. Heard: ' + esc(x.h) : x.t === 'wrong' ? ': not heard' : ''}">`
    + `<b>${x.w ? esc(x.w) : '+'}</b>${x.t === 'good' ? '' : `<small>${x.h ? esc(x.h) : '–'}</small>`}</span>`;
  const notes = [];
  if (n('unclear')) notes.push('Grey is not judged: Whisper misses it in the original too.');
  if (all && good === all && !n('extra')) notes.unshift('All words right');
  $('#shScore').textContent = all ? `${good} of ${all}` : '';
  box.innerHTML = `<div class="sh-want" dir="auto">${k.words.map(word).join('')}</div>${notes.length ? `<small class="sh-note">${notes.join(' · ')}</small>` : ''}`;
}
$('#shCheck').addEventListener('change', async () => {
  fvSync();
  if (!$('#shCheck').checked || !(await shModels())) return;
  const m = shMine(); if (m && !m.check) shCheckTake(m, fvCue()); else shAhead();
  fvSync();
});
$('#shModel').addEventListener('change', () => {
  ssPut('shModel', $('#shModel').value); shModels();
  const m = shMine(); if (m) { shCheckTake(m, fvCue()); fvSync(); }
});

// ---- buttons, called by fvSync
function shSync() {
  const have = !!shMine(), rec = !!sh.rec, auto = sh.auto, m = shMine();
  $('#shRec').classList.toggle('rec', rec);
  if (!rec) $('#shRecTxt').textContent = sh.asking ? 'Wait…' : have ? 'Record again' : 'Record';
  $('#shRec').disabled = sh.asking;
  $('#shMine').disabled = !have || rec;
  $('#shCmp').disabled = !have || rec || !state.audioOk;
  $('#shMine').classList.toggle('on', !sh.mine.paused && !sh.cmp);
  $('#shCmp').classList.toggle('on', sh.cmp);
  $('#shAuto').classList.toggle('on', !!auto);
  $('#shAutoTxt').textContent = auto ? 'Stop' : 'Hands-free';
  $('#shAuto').disabled = !state.audioOk;
  $('#shPauseBox').hidden = !$('#shRepeat').checked;
  $('#focusView').classList.toggle('blind', $('#shBlind').checked);
  const n = +$('#shTimes').value, step = sh.asking ? 'Wait: the microphone is starting' : rec ? 'Your turn: speak now' : !auto ? '' : !sh.mine.paused ? 'Your voice' : !player.paused ? 'Listen' : m && m.check && m.check.wait ? 'Checking your words' : '\u00a0';
  $('#shStep').textContent = step + (auto && step.trim() && n > 1 ? ` · ${auto.round} of ${n}` : '');
  $('#shStep').classList.toggle('rec', rec);
  $('#shModelBox').hidden = !$('#shCheck').checked;
  shShowWords();
  shDraw();
}
function shKey(e) {                     // L S V M C as in the HTML deck
  const id = { KeyL: 'shRepeat', KeyV: 'shRec', KeyM: 'shMine', KeyC: 'shCmp', KeyA: 'shAuto', KeyH: 'shBlind', KeyK: 'shCheck' }[e.code];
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
  shRecStop(); shStop(); shMicOff();
  if (go && state.playing === fv.id) player.pause();
  fvSync();
}));
