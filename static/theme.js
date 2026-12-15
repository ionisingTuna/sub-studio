// Appearance: design (modern | classic) and colours (auto | light | dark).
// Loaded in <head> so the right look is there before the first paint; the controls are wired after the page is parsed.
// <html data-ui="modern|classic" data-theme="light|dark">. modern.css only applies in the modern design.
'use strict';
(() => {
  const root = document.documentElement, system = window.matchMedia('(prefers-color-scheme: dark)');
  const get = (k, allowed) => { try { const v = localStorage.getItem('ss:' + k); return allowed.includes(v) ? v : allowed[0]; } catch (e) { return allowed[0]; } };
  const put = (k, v) => { try { localStorage.setItem('ss:' + k, v); } catch (e) {} };
  const UI = ['modern', 'classic'], COLORS = ['auto', 'light', 'dark'];
  let ui = get('ui', UI), colors = get('colors', COLORS);
  // The server's copy wins: localStorage belongs to one port, and the app may start on another one.
  const [sUi, sColors] = String(window.LOOK || '').split(',');
  const store = () => fetch('/api/look', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': window.TOKEN }, body: JSON.stringify({ ui, colors }) }).catch(() => {});
  if (UI.includes(sUi) && COLORS.includes(sColors)) { ui = sUi; colors = sColors; put('ui', ui); put('colors', colors); }
  else { try { if (localStorage.getItem('ss:ui') || localStorage.getItem('ss:colors')) store(); } catch (e) {} }     // chosen before the server kept it

  // ---- sections of the side panel fold in the modern design (remembered per section)
  const FOLDED = ['cut/Clips', 'cut/File names', 'cut/Norsk Trainer', 'cut/Listening drill', 'anki/Fixed text'];
  let folds = {};
  try { folds = JSON.parse(localStorage.getItem('ss:folds')) || {}; } catch (e) {}
  const heads = () => [...document.querySelectorAll('.side > .card > h2')];
  const foldKey = (h) => h.closest('.tabpane').id.replace('tab-', '') + '/' + h.firstChild.textContent.trim();
  const isFolded = (h) => { const k = foldKey(h); return k in folds ? !!folds[k] : FOLDED.includes(k); };
  function drawFolds() {
    heads().forEach(h => {
      const folded = isFolded(h);
      h.parentElement.classList.toggle('folded', folded);      // only modern.css reacts to it
      if (ui === 'modern') { h.tabIndex = 0; h.setAttribute('role', 'button'); h.setAttribute('aria-expanded', String(!folded)); }
      else ['tabindex', 'role', 'aria-expanded'].forEach(a => h.removeAttribute(a));
    });
  }
  function toggleFold(h) {
    if (ui !== 'modern') return;
    folds[foldKey(h)] = !isFolded(h);
    put('folds', JSON.stringify(folds));
    drawFolds();
  }

  function apply() {
    const dark = colors === 'dark' || (colors === 'auto' && system.matches);
    root.classList.add('theming');                     // no colour transitions while switching
    root.dataset.ui = ui;
    root.dataset.theme = dark ? 'dark' : 'light';
    const sheet = document.getElementById('modernCss');
    if (sheet) sheet.media = ui === 'modern' ? 'all' : 'not all';
    setTimeout(() => root.classList.remove('theming'), 60);
    if (document.readyState === 'loading') return;
    const seg = (id, v) => document.querySelectorAll(`#${id} button`).forEach(b => {
      b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-pressed', String(b.dataset.v === v));
    });
    seg('uiSeg', ui); seg('colorSeg', colors);
    const label = dark ? 'Switch to light colours' : 'Switch to dark colours', btn = document.getElementById('themeToggle');
    btn.title = label; btn.setAttribute('aria-label', label);
    drawFolds();
    document.dispatchEvent(new CustomEvent('themechange', { detail: { dark } }));
  }
  apply();
  system.addEventListener('change', apply);

  document.addEventListener('DOMContentLoaded', () => {
    const pick = (id, fn) => document.getElementById(id).addEventListener('click', e => { const b = e.target.closest('button'); if (b) { fn(b.dataset.v); apply(); store(); } });
    pick('uiSeg', v => { ui = v; put('ui', v); });
    pick('colorSeg', v => { colors = v; put('colors', v); });
    document.getElementById('themeToggle').onclick = () => { colors = root.dataset.theme === 'dark' ? 'light' : 'dark'; put('colors', colors); apply(); store(); };
    heads().forEach(h => {
      h.addEventListener('click', () => toggleFold(h));
      h.addEventListener('keydown', e => { if (e.target === h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); toggleFold(h); } });
    });
    apply();
  });
})();
