// ---------------------------------------------------------------- tab 0: Transcribe (yt-dlp + faster-whisper)
// Uses helpers from app.js: $, $$, api, toast, segInit, esc, loadSubs, updatePreview.
const tr = { status: null, job: null, polling: false, finishedJob: null };
const trStore = { get: ssGet, set: ssPut };      // store.js
const fmtSec = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
};
const baseName = (p) => (p || '').split(/[\\/]/).pop();
const dirName = (p) => (p || '').replace(/[\\/][^\\/]*$/, '');

function trUpdateSource() {
  const link = $('#trSource').value === 'link';
  $('#trLinkBox').classList.toggle('hidden', !link); $('#trFileBox').classList.toggle('hidden', link);
}
segInit('trSourceSeg', 'trSource', trUpdateSource);
function trUpdateMode() {
  const ref = $('#trMode').value === 'reference';
  $('#trRefBox').classList.toggle('hidden', !ref);
  $('#trSplitOpts').querySelector('div').classList.toggle('hidden', ref || $('#trMode').value === 'segments');
}
segInit('trModeSeg', 'trMode', trUpdateMode);
trUpdateMode();
const trTxtToggle = () => $('#trTxtBox').classList.toggle('hidden', !$('#trSaveTxt').checked);
$('#trSaveTxt').addEventListener('change', trTxtToggle); trTxtToggle();
trUpdateSource();

// ---- environment: models, Pythons, tools
async function trLoadStatus(fresh) {
  if (fresh) $('#trWhisperState').textContent = 'Checking…';
  try { tr.status = await api('/api/tr/status', { fresh: !!fresh }); } catch (e) { return toast(e.message); }
  const st = tr.status;
  const ms = $('#trModel'), wantModel = trStore.get('trModel', 'small');
  ms.innerHTML = '';
  st.models.forEach(m => {
    const o = document.createElement('option');
    o.value = m.name; o.textContent = `${m.name}  ·  ${m.size}  ·  ${m.note}${st.cached.includes(m.name) ? '  ·  ✓ downloaded' : ''}`;
    ms.appendChild(o);
  });
  ms.value = st.models.some(m => m.name === wantModel) ? wantModel : 'small';
  if (document.activeElement !== $('#trModels')) $('#trModels').value = st.models_folder_set ? st.models_folder : '';
  $('#trModels').placeholder = st.models_folder || 'Hugging Face cache';
  trModelRow();
  const ps = $('#trPython'), wantPy = trStore.get('trPython', '');
  ps.innerHTML = '';
  st.pythons.forEach(p => {
    const o = document.createElement('option');
    o.value = p.path; o.textContent = `Python ${p.version}  ·  ${p.whisper ? 'faster-whisper ' + p.whisper : 'no faster-whisper'}  ·  ${p.path}`;
    ps.appendChild(o);
  });
  ps.value = st.pythons.some(p => p.path === wantPy) ? wantPy : st.default_python;
  trUpdateEnv();
}
function trPy() { return (tr.status?.pythons || []).find(p => p.path === $('#trPython').value) || {}; }
function trUpdateEnv() {
  const st = tr.status; if (!st) return;
  const py = trPy();
  const ws = $('#trWhisperState');
  ws.textContent = py.whisper ? `✓ faster-whisper ${py.whisper}` : '✗ not installed';
  ws.className = 'pillstate ' + (py.whisper ? 'ok' : 'bad');
  $('#trInstallWhisper').textContent = py.whisper ? 'Update' : 'Install faster-whisper';
  const env = $('#trEnv'); env.innerHTML = '';
  const row = (ok, name, text, btn) => {
    const d = document.createElement('div'); d.className = 'envitem';
    d.innerHTML = `<span class="pillstate ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'}</span><div><b></b><small></small></div>`;
    $('b', d).textContent = name; $('small', d).textContent = text;
    if (btn) d.appendChild(btn);
    env.appendChild(d);
  };
  const mk = (label, fn) => { const b = document.createElement('button'); b.className = 'btn sm'; b.textContent = label; b.onclick = fn; return b; };
  row(!!py.whisper, 'faster-whisper', py.whisper ? `${py.whisper} · Python ${py.version} · free, runs offline` : `Not installed for Python ${py.version || '?'}. Free and open source (MIT).`,
    py.whisper ? null : mk('Install', () => trInstall('whisper')));
  row(st.ytdlp, 'yt-dlp', st.ytdlp ? `${st.ytdlp_version} (${st.ytdlp_kind}) · downloads from links` : 'Needed only for links', st.ytdlp ? mk('Update', () => trInstall('ytdlp')) : mk('Install', () => trInstall('ytdlp')));
  row(st.ffmpeg, 'ffmpeg', st.ffmpeg ? 'Cutting clips, merging video, converting subtitles' : 'Install ffmpeg and add it to PATH');
}
$('#trPython').addEventListener('change', trUpdateEnv);
$('#trRefresh').onclick = () => trLoadStatus(true);
$('#trInstallWhisper').onclick = () => trInstall('whisper');
// a model that is not on this computer yet: Start downloads it on first use, this button does it now
function trModelRow() { if (tr.status) $('#trModelRow').hidden = tr.status.cached.includes($('#trModel').value); }
$('#trModel').addEventListener('change', trModelRow);
$('#trGetModel').onclick = async () => {
  if (trBusy()) return;
  try { trWatch((await api('/api/tr/model', { model: $('#trModel').value, python: $('#trPython').value })).job); } catch (e) { toast(e.message); }
};
$('#trModels').addEventListener('change', async () => {
  try { await api('/api/tr/models_folder', { folder: $('#trModels').value }); toast('Models folder saved.', 'ok'); } catch (e) { toast(e.message); }
  trLoadStatus();
});

// one job at a time: a second one would hide the progress of the first
function trBusy() { if ($('#trStart').disabled) toast('Wait until the current job is finished.', 'warn'); return $('#trStart').disabled; }
async function trInstall(what) {
  if (trBusy()) return;
  const name = what === 'whisper' ? 'faster-whisper' : 'yt-dlp';
  if (!confirm(`Install / update ${name} with pip${what === 'whisper' ? ' into ' + $('#trPython').value : ''}?\nThis downloads it from PyPI (internet needed).`)) return;
  try {
    const { job } = await api('/api/tr/install', { what, python: $('#trPython').value });
    trWatch(job);
  } catch (e) { toast(e.message); }
}

const trTxtOptions = () => ({ layout: $('#trTxtLayout').value, join: $('#trTxtJoin').value, html: true, ass: true,
  brackets: $('#trTxtBrackets').checked, music: $('#trTxtMusic').checked, dedupe: $('#trTxtDedupe').checked, times: $('#trTxtTimes').checked });
// Plain text from a finished SRT with the options of the Save card (any time later, no new transcription)
async function trSaveText(srt) {
  if (!$('#trSaveTxt').checked) { $('#trSaveTxt').checked = true; keep($('#trSaveTxt')); trTxtToggle(); }
  try {
    const d = await api('/api/save_text', { srt_path: srt, out_dir: $('#trSaveDir').value.trim(), options: trTxtOptions() });
    toast('Text saved: ' + d.path, 'ok');
    return d.path;
  } catch (e) { toast(e.message); }
}

// ---- start / cancel / progress
$('#trStart').onclick = async () => {
  const body = {
    source: $('#trSource').value, url: $('#trUrl').value.trim(), out_dir: $('#trOutDir').value.trim(),
    file: $('#trFile').value.trim(), video: $('#trVideo').checked, site_subs: $('#trSiteSubs').checked,
    transcribe: $('#trDoWhisper').checked, python: $('#trPython').value, model: $('#trModel').value,
    language: $('#trLang').value.trim(), device: $('#trDevice').value, vad: $('#trVad').checked,
    mode: $('#trMode').value, max_dur: $('#trMaxDur').value, prompt: $('#trPrompt').value,
    reference: $('#trRef').value.trim(), srt_dir: $('#trSaveDir').value.trim(), save_txt: $('#trSaveTxt').checked,
    txt_options: trTxtOptions(),
  };
  try {
    const { job } = await api('/api/tr/start', body);
    $('#trResult').classList.add('hidden');
    $('#trLive').innerHTML = '';
    trWatch(job);
  } catch (e) { toast(e.message); }
};
$('#trUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#trStart').click(); });
$('#trCancel').onclick = () => tr.job && api('/api/tr/cancel', { job: tr.job }).catch(e => toast(e.message));

function trWatch(job) {
  tr.job = job; trStore.set('trJob', job);
  $('#trProgress').classList.remove('hidden'); $('#trErrors').innerHTML = '';
  $('#trStart').disabled = true; $('#trCancel').classList.remove('hidden');
  if (!tr.polling) trPoll();
}
async function trPoll() {
  tr.polling = true;
  let j;
  try {
    const r = await fetch('/api/job?id=' + tr.job, { headers: { 'X-Token': TOKEN } });
    if (!r.ok) throw new Error('gone');
    j = await r.json();
  } catch (e) { tr.polling = false; trStore.set('trJob', ''); trIdle(); return; }
  trRender(j);
  if (!j.finished) { setTimeout(trPoll, 500); return; }
  tr.polling = false; trStore.set('trJob', ''); trIdle();
  if (j.kind === 'install') { trLoadStatus(true); if (!j.errors.length) toast('Installed.', 'ok'); return; }
  if (tr.finishedJob !== tr.job) { tr.finishedJob = tr.job; trFinished(j); }
}
function trIdle() { $('#trStart').disabled = false; $('#trCancel').classList.add('hidden'); }
function trRender(j) {
  $('#trBar').style.width = (j.done / j.total * 100).toFixed(1) + '%';
  $('#trStage').textContent = j.stage;
  let speed = '';
  if (j.duration && j.pos && j.elapsed > 0.5) {
    const rate = j.pos / j.elapsed, left = (j.duration - j.pos) / rate;
    speed = `${fmtSec(j.pos)} / ${fmtSec(j.duration)} · ${rate.toFixed(1)}× realtime${j.finished ? '' : ' · ~' + fmtSec(left) + ' left'}`;
  }
  $('#trSpeed').textContent = speed;
  $('#trInfo').textContent = j.language ? 'Language: ' + j.language : '';
  $('#trErrors').innerHTML = '';
  j.errors.slice(0, 10).forEach(m => { const li = document.createElement('li'); li.textContent = m; $('#trErrors').appendChild(li); });
  $('#trLog').textContent = (j.log || []).join('\n');
  if (j.kind === 'transcribe' && j.lines && j.lines.length) {
    const live = $('#trLive'), stick = live.scrollTop + live.clientHeight >= live.scrollHeight - 30;
    live.innerHTML = '';
    j.lines.forEach(l => {
      const d = document.createElement('div'); d.className = 'trline';
      d.innerHTML = '<span class="t"></span><span class="x" dir="auto"></span>';
      $('.t', d).textContent = fmtSec(l.s); $('.x', d).textContent = l.t;
      live.appendChild(d);
    });
    if (stick) live.scrollTop = live.scrollHeight;
  }
}

// ---- result + hand-off to Cut Audio / Anki
function trFinished(j) {
  if (!j.media && !j.srt) return;
  if (j.srt) {
    toast(`Subtitles ready: ${j.count || ''} lines.`, 'ok');
    trAddRecent({ media: j.media, srt: j.srt, lang: j.language, count: j.count || 0, when: nowText() });
  } else if (j.media) toast('Downloaded.', 'ok');
  const box = $('#trResult'); box.innerHTML = ''; box.classList.remove('hidden');
  const files = document.createElement('div'); files.className = 'rfiles';
  [['Media', j.media], ['Subtitles', j.srt], ['Text', j.txt]].filter(x => x[1]).forEach(([k, v]) => {
    const r = document.createElement('div'); r.innerHTML = '<span></span><code></code>';
    $('span', r).textContent = k; $('code', r).textContent = baseName(v); $('code', r).title = v; files.appendChild(r);
  });
  box.appendChild(files);
  const acts = document.createElement('div'); acts.className = 'ractions';
  const btn = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; acts.appendChild(b); };
  if (j.srt) {
    btn('Make Anki deck →', 'primary', () => trUse(j.media, j.srt, 'anki'));
    btn('Open in Cut Audio', '', () => trUse(j.media, j.srt, 'cut'));
    btn('Use as 2nd subtitle', '', () => trUseSecond(j.srt));
  }
  if (j.txt) btn('📄 Open text', '', () => api('/api/open_folder', { path: j.txt }).catch(e => toast(e.message)));
  if (j.srt) btn(j.txt ? 'Save text again' : 'Save as text (.txt)', '', async () => {
    const p = await trSaveText(j.srt);
    if (p) api('/api/open_folder', { path: p }).catch(e => toast(e.message));
  });
  btn('📁 Open folder', '', () => api('/api/open_folder', { path: dirName(j.srt || j.media) }).catch(e => toast(e.message)));
  box.appendChild(acts);
  if (j.site_subs && j.site_subs.length) {
    const s = document.createElement('div'); s.className = 'rsubs';
    s.innerHTML = '<div class="rsubs-h">Subtitles from the site</div>';
    j.site_subs.forEach(p => {
      const r = document.createElement('div'); r.innerHTML = '<code></code>';
      $('code', r).textContent = baseName(p);
      const b = document.createElement('button'); b.className = 'btn sm'; b.textContent = 'Use this'; b.onclick = () => trUse(j.media, p, 'cut');
      const b2 = document.createElement('button'); b2.className = 'btn sm'; b2.textContent = 'As 2nd'; b2.title = 'Use as the second subtitle (e.g. translation)';
      b2.onclick = () => trUseSecond(p);
      r.appendChild(b); r.appendChild(b2); s.appendChild(r);
    });
    box.appendChild(s);
  }
}
// New material = a new, empty session: nothing of the previous one stays, and its file is not touched.
async function trUse(media, srt, target) {
  if (!sessNew()) return;
  const set = (id, v) => { $('#' + id).value = v; trStore.set(id, v); };
  set('audioPath', media); set('srtPath', srt);
  if (!$('#outDir').value.trim()) set('outDir', dirName(media));
  if (!$('#aOutDir').value.trim()) set('aOutDir', dirName(media));
  await loadSubs(); updatePreview();
  if (target === 'anki') $('#toAnki').click(); else $('.tab[data-tab="cut"]').click();
}

async function trUseSecond(srt) {
  $('#srt2Path').value = srt; trStore.set('srt2Path', srt);
  sessTouch();
  if (!$('#srtPath').value.trim()) return toast('Second subtitle set. Choose the first subtitle in Cut Audio.', 'ok'), $('.tab[data-tab="cut"]').click();
  await loadSubs(); $('.tab[data-tab="cut"]').click();
}

// ---- recent transcriptions
function trRecent() { try { return JSON.parse(trStore.get('trRecent', '[]')) || []; } catch (e) { return []; } }
function trAddRecent(it) {
  const list = [it, ...trRecent().filter(x => x.srt !== it.srt)].slice(0, 12);
  trStore.set('trRecent', JSON.stringify(list)); trRenderRecent();
}
function trRenderRecent() {
  const list = trRecent(), box = $('#trRecent');
  $('#trRecentWrap').classList.toggle('hidden', !list.length);
  box.innerHTML = '';
  list.forEach(it => {
    const r = document.createElement('div'); r.className = 'rrow';
    r.innerHTML = '<div class="rmain"><div class="rname" dir="auto"></div><small></small></div>';
    $('.rname', r).textContent = baseName(it.media || it.srt);
    $('small', r).textContent = [it.when, it.lang, it.count ? it.count + ' lines' : ''].filter(Boolean).join(' · ');
    const b1 = document.createElement('button'); b1.className = 'btn sm'; b1.textContent = 'Cut Audio'; b1.onclick = () => trUse(it.media, it.srt, 'cut');
    const b2 = document.createElement('button'); b2.className = 'btn sm'; b2.textContent = 'Anki'; b2.onclick = () => trUse(it.media, it.srt, 'anki');
    const b5 = document.createElement('button'); b5.className = 'btn sm'; b5.textContent = '.txt'; b5.title = 'Save the subtitles as plain text (options in the Save card)'; b5.onclick = () => trSaveText(it.srt);
    const b4 = document.createElement('button'); b4.className = 'btn sm'; b4.textContent = 'As 2nd'; b4.title = 'Use as the second subtitle in Cut Audio'; b4.onclick = () => trUseSecond(it.srt);
    const b3 = document.createElement('button'); b3.className = 'btn sm'; b3.textContent = '✕'; b3.title = 'Remove from this list';
    b3.onclick = () => { trStore.set('trRecent', JSON.stringify(trRecent().filter(x => x.srt !== it.srt))); trRenderRecent(); };
    r.append(b1, b2, b4, b5, b3); box.appendChild(r);
  });
}

// ---- remember the active tab, resume a running job after a reload
$$('.tab').forEach(b => b.addEventListener('click', () => trStore.set('tab', b.dataset.tab)));
const lastTab = trStore.get('tab', '');
if (lastTab && $(`.tab[data-tab="${lastTab}"]`)) $(`.tab[data-tab="${lastTab}"]`).click();
trRenderRecent();
trLoadStatus(false);
if (trStore.get('trJob', '')) trWatch(trStore.get('trJob', ''));
