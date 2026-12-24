// Apply light or dark before CSS loads, so a saved choice never flashes the other one.
(() => {
  const key = 'shinbot.appearance', forcedKey = 'shinbot.appearance.forced';
  const themes = {
    system: {name:'System', description:'Follow your device', mode:null},
    light: {name:'Light', description:'Always light', mode:'light'},
    dark: {name:'Dark', description:'Always dark', mode:'dark'},
  };
  const read = name => { try { return localStorage.getItem(name); } catch { return null; } };
  const write = (name, value) => { try { if (value == null) localStorage.removeItem(name); else localStorage.setItem(name, value); return true; } catch { return false; } };
  // Earlier versions kept these palettes in the browser. They are themes of the installation now.
  const legacy = {nord:['nord', 'dark'], mocha:['catppuccin', 'dark'], latte:['catppuccin', 'light']}[read(key)] || null;
  if (legacy) write(key, legacy[1]);
  const valid = value => Object.hasOwn(themes, value) ? value : 'system';
  const mode = value => value === 'light' || value === 'dark' ? value : null;
  const system = matchMedia('(prefers-color-scheme: dark)');
  let preference = valid(read(key)), forced = mode(read(forcedKey));

  // Colours the title bar of the desktop app and the browser's bar on a phone like the page.
  function paint() {
    const bar = document.querySelector('meta[name="theme-color"]');
    const paper = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
    // Nothing is styled yet the first time.
    if (bar) bar.content = /^#[0-9a-f]{6}$/i.test(paper) ? paper : document.documentElement.dataset.theme === 'dark' ? '#0a1020' : '#f5f6f8';
  }

  function apply() {
    const theme = forced || (preference === 'system' ? (system.matches ? 'dark' : 'light') : themes[preference].mode);
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.palette = theme;
    root.dataset.appearance = preference;
    document.querySelectorAll('[data-appearance-control]').forEach(control => {
      if (control.type === 'radio') control.checked = control.value === preference;
      else control.value = preference;
    });
    paint();
    document.dispatchEvent(new CustomEvent('shinbot:appearance', {detail: {preference, theme}}));
  }

  window.ShinBotTheme = {
    themes, legacy,
    get preference() { return preference; },
    set(value) {
      preference = valid(value);
      const saved = write(key, preference);
      apply();
      return saved;
    },
    // A theme made for one mode, such as Terminal, applies it everywhere.
    force(value) {
      if (mode(value) === forced) return;
      forced = mode(value);
      write(forcedKey, forced);
      apply();
    },
  };
  // A stylesheet's own load event does not bubble, so catch it on the way down.
  document.addEventListener('load', event => { if (event.target.rel === 'stylesheet') paint(); }, true);
  system.addEventListener('change', () => { if (!forced && preference === 'system') apply(); });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) preference = valid(event.newValue);
    if (event.key === forcedKey || event.key === null) forced = mode(event.newValue);
    if (event.key === key || event.key === forcedKey || event.key === null) apply();
  });
  apply();
})();
