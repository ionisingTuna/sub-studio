// What the page remembers: fields, recent lists, folds, "Continue". Loaded first in <head>.
// localStorage (keys 'ss:<name>') belongs to one port, and the app takes the next port when 8765 is busy, so
// every change also goes to the server (settings.json `remember`), which hands it back in the page (window.STORE).
//   ssGet(name, default)   ssPut(name, text)
// A fresh start takes the server's values. A reload keeps this tab's own ones: another window may have changed them.
'use strict';
const SS_LOCAL = ['trJob', 'ui', 'colors', 'synced'];      // a job of this run; the look has its own copy (/api/look)
const ssGet = (k, d) => { try { const v = localStorage.getItem('ss:' + k); return v === null ? d : v; } catch (e) { return d; } };
const ssPut = (() => {
  let wait = {}, timer = null;
  const send = () => {
    clearTimeout(timer); timer = null;
    if (!Object.keys(wait).length) return;
    const values = wait; wait = {};
    fetch('/api/remember', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Token': window.TOKEN }, body: JSON.stringify({ values }) })
      .catch(() => { wait = { ...values, ...wait }; });     // tried again with the next change
  };
  window.addEventListener('pagehide', send);
  return (k, v) => {
    v = String(v);
    const same = ssGet(k, null) === v;
    try { localStorage.setItem('ss:' + k, v); } catch (e) {}
    if (same || SS_LOCAL.includes(k)) return;
    wait[k] = v;
    clearTimeout(timer); timer = setTimeout(send, 400);
  };
})();
(() => {
  const server = window.STORE || {};
  try { if (sessionStorage.getItem('ss:open')) return; } catch (e) { return; }
  const local = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith('ss:') && !SS_LOCAL.includes(k.slice(3))) local[k.slice(3)] = localStorage.getItem(k);
  }
  const first = !ssGet('synced', '');      // this port has history of its own from before: join the recent lists once
  const join = (k, id) => {
    try {
      const all = [...JSON.parse(server[k] || '[]'), ...JSON.parse(local[k] || '[]')].sort((a, b) => String(b.when).localeCompare(String(a.when)));
      const seen = new Set();
      return JSON.stringify(all.filter(x => x && x[id] && !seen.has(x[id]) && seen.add(x[id])).slice(0, 12));
    } catch (e) { return server[k] || local[k]; }
  };
  for (const [k, v] of Object.entries(server)) try { localStorage.setItem('ss:' + k, v); } catch (e) {}
  if (first) {
    const send = {};
    for (const k in local) if (!(k in server)) send[k] = local[k];
    if (local.sessRecent) send.sessRecent = join('sessRecent', 'path');
    if (local.trRecent) send.trRecent = join('trRecent', 'srt');
    for (const k in send) { try { localStorage.removeItem('ss:' + k); } catch (e) {} ssPut(k, send[k]); }
    try { localStorage.setItem('ss:synced', '1'); } catch (e) {}
  }
})();
