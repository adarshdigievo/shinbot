// The part of the interface that chats can change: theme, layout, custom CSS and custom pages.
const viewName = /^(home|jobs|notebook|bots|computer|board|projects|calendar|plugins|settings|chat|page\/[a-z][a-z0-9-]{0,47})$/;
const empty = {revision:0, theme:{}, layout:{}, css:'', pages:[], presets:[], undo:false, redo:false};
const shared = {
  tasks:async api => (await api('/api/tasks')).map(({id, title, status, updated, created, bot_id, pinned}) => ({id, title, status, updated, created, bot_id, pinned:!!pinned})),
  jobs:async api => (await api('/api/jobs')).map(({id, name, spec, timezone, next_run, paused, bot_id}) => ({id, name, spec, timezone, next_run, paused:!!paused, bot_id})),
  notes:async api => (await api('/api/notes')).map(({id, title, body, updated}) => ({id, title, body, updated})),
  bots:async api => (await api('/api/bots')).bots.map(({id, name, profile}) => ({id, name, description:profile?.description || '', color:profile?.color || 'blue'})),
};

// Navigation in the owner's order. Screens they did not place stay in the Tools group.
export function arrangeNavigation(screens, layout = {}) {
  const choice = layout.navigation || {}, hidden = new Set(choice.hidden || []), labels = choice.labels || {};
  const named = screens.filter(screen => !hidden.has(screen.id)).map(screen => labels[screen.id] ? {...screen, label:labels[screen.id]} : screen);
  const order = choice.order || [];
  if (!order.length) return {main:named.filter(screen => !screen.tool), tools:named.filter(screen => screen.tool)};
  const main = order.map(id => named.find(screen => screen.id === id)).filter(Boolean);
  const rest = named.filter(screen => !order.includes(screen.id));
  return {main:[...main, ...rest.filter(screen => !screen.tool)], tools:rest.filter(screen => screen.tool)};
}

const sharedNames = {tasks:'your chats', jobs:'your scheduled jobs', notes:'your notes', bots:'your bots'};

export function customInterface({api, escape, icon, toast, action, navigate, compose, knownIcon, changed, openChat, deciding = () => false}) {
  const off = new URLSearchParams(location.search).get('extensions') === 'off';
  const themeLink = document.querySelector('#interface-theme'), styleLink = document.querySelector('#interface-css');
  const ports = new Map(), wanted = new Map();
  let current = empty, dataMark = '', loading = null, latest = null, turn = 0;
  // Not link.disabled: a sheet that is disabled again while it loads never comes back in Chromium.
  const pause = (link, hold) => {const media = hold ? 'not all' : 'all';if (link.media !== media) link.media = media;};
  if (off) {pause(themeLink, true);pause(styleLink, true);}
  const pageUrl = page => `/api/interface/pages/${encodeURIComponent(page.id)}?v=${page.digest}`;

  // Custom CSS pauses while a decision waits or Settings is on screen, so no style can hide or dress it up.
  function protect() {
    const hold = off || deciding() || !!document.querySelector('[data-protected],#appearance-panel');
    // While a new sheet loads there are two of them.
    document.querySelectorAll('link[data-custom-styles]').forEach(link => pause(link, hold));
  }
  new MutationObserver(protect).observe(document.body, {childList:true, subtree:true});

  function swap(link, url) {
    if ((wanted.get(link) || link.getAttribute('href')) === url) return;
    wanted.set(link, url);
    // Load the new sheet beside the old one: the page never flashes unstyled.
    const next = link.cloneNode();next.removeAttribute('id');next.href = url;
    // Two sheets can arrive out of order. Only the latest one stays.
    const finish = () => {if (wanted.get(link) === url) link.href = url;setTimeout(() => next.remove(), 400);};
    next.onload = finish;next.onerror = finish;
    link.after(next);
  }
  function apply(next) {
    current = next;
    if (off) {window.ShinBotTheme.force(null);return;}
    swap(themeLink, `/api/interface/theme.css?v=${next.revision}`);
    swap(styleLink, `/api/interface/custom.css?v=${next.revision}`);
    document.documentElement.dataset.sidebar = next.layout.sidebar || 'left';
    window.ShinBotTheme.force(next.theme.mode === 'light' || next.theme.mode === 'dark' ? next.theme.mode : null);
    sendTheme();
  }
  async function load() {apply(await api('/api/interface'));return current;}
  async function change(payload, quiet = false) {
    turn++;
    const result = await api('/api/interface', 'POST', payload).finally(() => {turn++;});
    apply(result.interface);
    if (!quiet) bar(result.summary, !['undo', 'reset'].includes(payload.operation));
    await changed();sync();
    return result;
  }
  // The snapshot stream reports the latest revision. Anything newer than ours came from a chat or another device.
  async function update(mark) {
    if (!mark || off) return;
    const [revision, data] = mark;
    const nextData = JSON.stringify(data ?? null);
    if (nextData !== dataMark) {
      if (dataMark && data) for (const [frame, port] of ports) if (frame.isConnected && frame.dataset.page === data[0]) port.postMessage({event:'data', value:null});
      dataMark = nextData;
      // Keeps "Put back earlier data" in the page's menu correct after a bot wrote to it.
      if (data?.[2]) api('/api/interface').then(({replaced}) => {current = {...current, replaced};}).catch(() => {});
    }
    if (latest !== (revision || 0)) turn++;
    latest = revision || 0;
    await sync();
  }
  // Two changes can cross, such as Undo here and a bot's edit there. An answer that was on its way while
  // something changed may be old, so read again until nothing moved and this page shows the latest.
  function sync() {
    if (latest === null || latest === current.revision) return loading;
    return loading ||= (async () => {
      let seen;
      do {
        seen = turn;
        const next = await api('/api/interface');
        if (seen !== turn) continue;
        const summary = next.revision ? (await api('/api/interface', 'POST', {operation:'history'})).revisions.find(item => item.id === next.revision)?.summary : '';
        if (seen !== turn) continue;
        latest = next.revision;
        if (next.revision === current.revision) break;
        apply(next);bar(summary || 'Interface updated', next.undo);
        await changed();
      } while (seen !== turn || latest !== current.revision);
    })().catch(() => {}).finally(() => {loading = null;});
  }
  function bar(text, undo) {
    document.querySelector('.interface-bar')?.remove();
    const node = document.createElement('div');
    node.className = 'interface-bar';node.setAttribute('role', 'status');
    node.innerHTML = `${icon('wand-sparkles')}<span>${escape(text)}</span>${undo ? '<button type="button" class="small-button" data-undo>Undo</button>' : ''}<button type="button" class="quiet icon-button" data-dismiss aria-label="Dismiss">${icon('x')}</button>`;
    document.body.append(node);
    const remove = () => node.remove(), shown = current.revision;
    const timer = setTimeout(remove, 12000);
    node.onpointerenter = () => clearTimeout(timer);
    node.querySelector('[data-dismiss]').onclick = remove;
    action(node.querySelector('[data-undo]'), async () => {remove();await change({operation:'undo', revision:shown}, true);toast('Change undone.');});
  }

  // Custom pages. Each runs in a sandboxed frame and talks to the app through one private channel.
  function colors() {
    const style = getComputedStyle(document.documentElement), values = {};
    for (const name of ['paper', 'surface', 'ink', 'muted', 'secondary', 'line', 'accent', 'primary', 'on-primary', 'selected', 'selected-ink', 'inset', 'subtle', 'green', 'red', 'radius', 'font']) values[name] = style.getPropertyValue('--' + name).trim();
    return {mode:document.documentElement.dataset.theme, colors:values};
  }
  function sendTheme() {
    // Wait for the new stylesheet before reading its colours.
    setTimeout(() => {for (const [frame, port] of ports) if (frame.isConnected) port.postMessage({event:'theme', value:colors()});else ports.delete(frame);}, 450);
  }
  document.addEventListener('shinbot:appearance', sendTheme);
  // A page may move the owner to another screen only right after they used that page. Otherwise it
  // could pull them away from a chat that waits for a decision.
  let pressed = -Infinity;
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, event => {pressed = event.key === 'Tab' ? -Infinity : performance.now();}, true);
  const uses = new WeakMap();
  window.addEventListener('message', event => {
    if (event.data !== 'shinbot:used') return;
    const frame = [...ports.keys()].find(item => item.contentWindow === event.source);
    if (!frame) return;
    // Browsers without this proof: the pointer or focus is in the page, and no press outside it explains that.
    const seen = frame.matches(':hover') || document.activeElement === frame && performance.now() - pressed > 6000;
    uses.set(frame, event.userActivation ? event.userActivation.isActive : navigator.userActivation?.isActive !== false && seen);
  });
  async function used(frame) {
    // The proof and the request travel separately and can cross.
    for (let wait = 0; wait < 5 && !uses.has(frame); wait++) await new Promise(resolve => setTimeout(resolve, 50));
    const yes = uses.get(frame);uses.delete(frame);
    if (!yes) throw new Error('Do this only when the owner clicks something on this page.');
  }
  // The answer belongs to this exact version of the page, so a bot cannot change its code afterwards.
  const asking = new WeakMap();
  function allowed(frame, name) {
    const grant = current.access?.[frame.dataset.page];
    return grant?.digest === frame.dataset.digest && grant.names.includes(name);
  }
  function permission(frame, name) {
    if (allowed(frame, name)) return true;
    const {page, digest} = frame.dataset, title = current.pages.find(item => item.id === page)?.title || 'This page';
    const waiting = asking.get(frame) || new Map();asking.set(frame, waiting);
    if (waiting.has(name)) return waiting.get(name);
    const answer = new Promise((resolve, reject) => {
      const node = document.createElement('div');
      node.className = 'page-permission';node.dataset.protected = '';node.setAttribute('role', 'group');node.setAttribute('aria-label', `Permission for ${title}`);
      node.innerHTML = `<p><strong>${escape(title)}</strong> wants to read ${sharedNames[name]}. A page can send what it reads to other places, so allow this only if you asked for it.</p><div class="row"><button type="button" class="primary small-button" data-share>Allow</button><button type="button" class="quiet small-button" data-refuse>Don’t allow</button></div>`;
      frame.before(node);
      action(node.querySelector('[data-share]'), async () => {
        const names = current.access?.[page]?.digest === digest ? current.access[page].names : [];
        current = await api(`/api/interface/pages/${encodeURIComponent(page)}/access`, 'PUT', {digest, names:[...names, name]});
        // Only a refusal is remembered here: the owner can take an Allow back while the page is open.
        waiting.delete(name);node.remove();resolve(true);
      });
      node.querySelector('[data-refuse]').onclick = () => {node.remove();reject(new Error('The owner did not allow this.'));};
    });
    waiting.set(name, answer);
    return answer;
  }
  const methods = {
    get:(page, key) => api('/api/interface', 'POST', {operation:'get_data', id:page, key:String(key)}).then(result => result.value),
    set:(page, key, value) => api('/api/interface', 'POST', {operation:'set_data', id:page, key:String(key), value:value ?? null}).then(() => true),
    data:async (_page, name, frame) => {if (!Object.hasOwn(shared, name)) throw new Error('Read tasks, jobs, notes or bots.');await permission(frame, name);return shared[name](api);},
    compose:async (_page, text, frame) => {await used(frame);compose(String(text).slice(0, 20000));return true;},
    open:async (_page, view, frame) => {if (!viewName.test(view)) throw new Error('That screen does not exist.');await used(frame);navigate(view);return true;},
    toast:(page, text) => {toast(`${current.pages.find(item => item.id === page)?.title || 'Page'}: ${String(text).slice(0, 200)}`);return true;},
    resize:(_page, height, frame) => {if (frame.dataset.fill === undefined && Number.isFinite(height)) frame.style.height = Math.min(1200, Math.max(80, Math.ceil(height))) + 'px';return true;},
  };
  document.addEventListener('load', event => {
    const frame = event.target;
    if (!frame.matches?.('iframe[data-page]')) return;
    const channel = new MessageChannel(), page = frame.dataset.page;
    let calls = 0, since = Date.now();
    channel.port1.onmessage = async ({data}) => {
      if (data?.method === 'ready') {channel.port1.postMessage({event:'theme', value:colors()});return;}
      const reply = {id:data?.id};
      try {
        if (!Object.hasOwn(methods, data?.method) || !Array.isArray(data.args)) throw new Error('Unknown request.');
        if (Date.now() - since > 10000) {calls = 0;since = Date.now();}
        if (++calls > 200) throw new Error('This page is asking too often. Slow it down.');
        const args = data.method === 'set' ? data.args.slice(0, 2) : [data.args[0], frame];
        reply.value = await methods[data.method](page, ...args);
      } catch (error) {reply.error = error.message;}
      channel.port1.postMessage(reply);
    };
    ports.set(frame, channel.port1);
    // The frame has an opaque origin, so the only possible target is "*". Nothing secret is in this message.
    frame.contentWindow.postMessage('shinbot:connect', '*', [channel.port2]);
  }, true);
  const frame = (page, fill = false) => `<iframe data-page="${escape(page.id)}" data-digest="${escape(page.digest)}" ${fill ? 'data-fill' : `height="${Number(page.height) || 320}"`} src="${escape(pageUrl(page))}" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" loading="lazy" title="${escape(page.title)}"></iframe>`;
  const pageIcon = page => knownIcon(page.icon) ? page.icon : 'sparkles';
  function card(page, key = '') {
    return `<figure class="custom-card" data-custom-page="${escape(page.id)}" data-digest="${escape(page.digest)}" ${key ? `data-entry="${escape(key)}"` : ''}><figcaption>${icon(pageIcon(page))}<strong>${escape(page.title)}</strong><small>Made in ShinBot</small><button type="button" class="quiet icon-button" data-page-menu="${escape(page.id)}" aria-label="Options for ${escape(page.title)}">${icon('ellipsis')}</button></figcaption>${frame(page)}</figure>`;
  }
  function renderPage(id, root) {
    const page = current.pages.find(item => item.id === id);
    if (!page) throw new Error('This page was removed. Undo the change in Settings → Appearance to bring it back.');
    root.className = 'page custom-page';
    root.innerHTML = `<header class="custom-head"><h1>${escape(page.title)}</h1><button type="button" class="quiet icon-button" data-page-menu="${escape(page.id)}" aria-label="Options for ${escape(page.title)}">${icon('ellipsis')}</button></header>${frame(page, true)}`;
  }
  const placed = placement => off ? [] : current.pages.filter(page => page.placement === placement);
  return {
    load, change, update, card, renderPage, placed, protect,
    get current() {return current;},
    get off() {return off;},
    page:id => current.pages.find(page => page.id === id),
    screens:() => placed('page').map(page => ({id:'page/' + page.id, icon:pageIcon(page), label:page.title})),
    menu:id => {
      const page = current.pages.find(item => item.id === id);
      if (!page) return [];
      const move = (placement, label, name) => page.placement === placement ? null : {icon:name, label, run:() => change({operation:'save_page', page:{id, placement}}).catch(error => toast(error.message, true))};
      return [
        {icon:'wand-sparkles', label:'Change it in chat', run:() => openChat(`Change the custom page “${page.title}” (id ${id}): `)},
        '-',
        move('page', 'Show as its own page', 'layout-dashboard'), move('home', 'Show on Home', 'house'), move('panel', 'Show beside chats', 'panel-right'),
        ...(current.replaced || []).includes(id) ? ['-', {icon:'undo-2', label:'Put back data a bot changed', run:() => change({operation:'restore_data', id}, true).then(() => toast('Earlier data is back.')).catch(error => toast(error.message, true))}] : [],
        ...current.access?.[id] ? ['-', {icon:'eye-off', label:'Stop reading my data', run:() => api(`/api/interface/pages/${encodeURIComponent(id)}/access`, 'PUT', {digest:page.digest, names:[]}).then(next => {current = next;toast(`${page.title} can no longer read your data.`);}).catch(error => toast(error.message, true))}] : [],
        '-',
        {icon:'trash-2', label:'Remove', danger:true, run:() => change({operation:'remove_page', id}).catch(error => toast(error.message, true))},
      ];
    },
  };
}

// Settings → Appearance
export function swatch(preset, escape) {
  const mode = document.documentElement.dataset.theme, dark = mode === 'dark';
  const colors = preset[mode] || preset.dark || preset.light || (dark ? {background:'#0a1020', surface:'#0f1729', text:'#e6ecf8', accent:'#6db6ff', button:'#6db6ff', border:'#1f2a42', sidebar:'#0a1020'} : {background:'#f5f6f8', surface:'#ffffff', text:'#101b33', accent:'#0a5fd0', button:'#10203f', border:'#e1e5ec', sidebar:'#f0f2f6'});
  const bar = (x, y, width, height, fill, radius = 2) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${escape(fill)}"/>`;
  // The page policy blocks inline styles, so the preview is a small drawing: sidebar, text and a button.
  return `<svg class="preset-swatch" viewBox="0 0 96 60" aria-hidden="true">${bar(0, 0, 96, 60, colors.background, 0)}${bar(0, 0, 26, 60, colors.sidebar, 0)}${bar(6, 9, 14, 3, colors.text)}${bar(6, 17, 10, 3, colors.border)}${bar(6, 24, 12, 3, colors.accent)}${bar(34, 9, 54, 42, colors.surface, 4)}${bar(40, 16, 26, 4, colors.text)}${bar(40, 25, 40, 3, colors.border)}${bar(40, 31, 32, 3, colors.border)}${bar(68, 40, 14, 6, colors.button, 3)}</svg>`;
}

export function appearancePanel({interfaceUI, escape, icon, modes}) {
  const {theme, layout, presets, pages, css, undo, redo} = interfaceUI.current;
  const select = (label, name, value, options) => `<label>${label}<select data-interface-choice="${name}">${options.map(([id, text]) => `<option value="${id}" ${String(value) === String(id) ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
  const forced = theme.mode === 'light' || theme.mode === 'dark';
  return `<section class="settings-section appearance-panel" id="appearance-panel" data-settings-panel="appearance" role="tabpanel" aria-labelledby="appearance-tab"><h2>Appearance</h2><p class="muted">Pick a look here, or tell any bot what you want. It can restyle ShinBot, rearrange it and build new pages. Every change can be undone.</p>
<form class="redesign" id="redesign-form"><label class="sr-only" for="redesign-text">Describe a change</label><input id="redesign-text" name="text" maxlength="2000" autocomplete="off" placeholder="Make it feel like a quiet library, with chats on the right"><button class="primary" type="submit">Ask in chat</button></form>
<fieldset class="mode-options"><legend>Light or dark</legend><div class="segmented">${modes.map(([id, name, label]) => `<label><input type="radio" name="appearance" value="${id}" data-appearance-control ${window.ShinBotTheme.preference === id ? 'checked' : ''} ${forced ? 'disabled' : ''}><span>${icon(name)}${label}</span></label>`).join('')}</div><p class="hint" data-appearance-status role="status">${forced ? `This theme is always ${theme.mode}.` : 'Saved in this browser.'}</p></fieldset>
<fieldset class="preset-options"><legend>Theme</legend><div class="preset-grid">${presets.map(preset => `<label class="preset-option"><input type="radio" name="preset" value="${escape(preset.id)}" data-theme-preset ${(theme.preset || (theme.light || theme.dark ? '' : 'shinbot')) === preset.id ? 'checked' : ''}>${swatch(preset, escape)}<span>${escape(preset.name)}<small>${escape(preset.description)}</small></span></label>`).join('')}</div></fieldset>
<div class="form-grid">${select('Font', 'font', theme.font || 'default', [['default', 'Figtree'], ['system', 'System'], ['serif', 'Serif'], ['rounded', 'Rounded'], ['mono', 'Monospace']])}${select('Spacing', 'density', theme.density || 'comfortable', [['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']])}${select('Corners', 'radius', theme.radius ?? 10, [...new Set([0, 4, 10, 16, 22, theme.radius ?? 10])].sort((a, b) => a - b).map(value => [value, {0:'Square', 4:'Slight', 10:'Rounded', 16:'Soft', 22:'Very round'}[value] || value + ' px']))}${select('Message text', 'text_size', theme.text_size ?? 16, [...new Set([14, 15, 16, 17, 18, 20, theme.text_size ?? 16])].sort((a, b) => a - b).map(value => [value, value + ' px']))}${select('Chat width', 'chat_width', layout.chat_width || 'normal', [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide'], ['full', 'Full width']])}${select('Sidebar', 'sidebar', layout.sidebar || 'left', [['left', 'Left'], ['right', 'Right']])}</div>
${pages.length ? `<h3>Your pages</h3><ul class="plain-list">${pages.map(page => `<li>${icon('sparkles')}<span><strong>${escape(page.title)}</strong><small>${{page:'Own page', home:'On Home', panel:'Beside chats', chat:'In its chat'}[page.placement]}</small></span><button type="button" class="quiet icon-button" data-page-menu="${escape(page.id)}" aria-label="Options for ${escape(page.title)}">${icon('ellipsis')}</button></li>`).join('')}</ul>` : ''}
${css ? `<details class="custom-css"><summary>Custom CSS in use</summary><pre>${escape(css)}</pre><button type="button" class="small-button danger" id="clear-css">Remove custom CSS</button></details>` : ''}
<div class="row history-head"><h3>Changes</h3><button type="button" class="small-button" id="interface-undo" ${undo ? '' : 'disabled'}>${icon('undo-2')}Undo</button><button type="button" class="small-button" id="interface-redo" ${redo ? '' : 'disabled'}>${icon('redo-2')}Redo</button><button type="button" class="small-button quiet" id="interface-reset">Reset everything</button></div><div id="interface-history"><p class="muted">Loading…</p></div><p class="hint">If a change makes ShinBot hard to use, open it with <code>?extensions=off</code> at the end of the address.</p></section>`;
}

export function bindAppearance({interfaceUI, api, $, escape, date, toast, action, confirm, refresh, ask}) {
  const run = async payload => {await interfaceUI.change(payload);await refresh();};
  const report = promise => promise.catch(async error => {toast(error.message, true);await refresh();});
  document.querySelectorAll('[data-theme-preset]').forEach(input => input.onchange = () => report(run({operation:'theme', theme:{preset:input.value}})));
  document.querySelectorAll('[data-interface-choice]').forEach(select => select.onchange = () => {
    const name = select.dataset.interfaceChoice, value = ['radius', 'text_size'].includes(name) ? Number(select.value) : select.value;
    report(run(['chat_width', 'sidebar'].includes(name) ? {operation:'layout', layout:{[name]:value}} : {operation:'theme', theme:{[name]:value}}));
  });
  $('#redesign-form').onsubmit = event => {event.preventDefault();ask(event.target.elements.text.value.trim());};
  action($('#interface-undo'), () => run({operation:'undo'}));
  action($('#interface-redo'), () => run({operation:'redo'}));
  action($('#clear-css'), () => run({operation:'css', css:''}));
  action($('#interface-reset'), async () => {
    if (await confirm({title:'Reset the interface?', body:'The theme, layout, custom CSS and custom pages go back to the original. You can undo this.', confirm:'Reset'})) await run({operation:'reset'});
  });
  api('/api/interface', 'POST', {operation:'history'}).then(({current, revisions}) => {
    const box = $('#interface-history');if (!box) return;
    box.innerHTML = revisions.length ? `<ol class="plain-list revisions">${revisions.slice(0, 30).map(item => `<li ${item.id === current ? 'aria-current="true"' : ''}><span><strong>${escape(item.summary)}</strong><small>${escape(date(item.created))}${item.chat_title ? ' · ' + escape(item.chat_title) : ''}</small></span>${item.id === current ? '<span class="pill active">Current</span>' : `<button type="button" class="small-button" data-restore="${item.id}">Go back to this</button>`}</li>`).join('')}</ol>` : '<p class="muted">Nothing has been changed yet.</p>';
    box.querySelectorAll('[data-restore]').forEach(button => action(button, () => run({operation:'restore', revision:Number(button.dataset.restore)})));
  }).catch(() => {});
}
