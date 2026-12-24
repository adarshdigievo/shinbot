import {approvalCard, bindApprovals} from './approvals.js?v=20261223-redesign-1';

export const homeSections = ['composer', 'attention', 'running', 'pages', 'upcoming', 'recent', 'bots'];

// A layout can move the decisions that wait for the owner, but never leave them out.
export function homeOrder(chosen) {
  return !chosen?.length ? homeSections : chosen.includes('attention') ? chosen : ['attention', ...chosen];
}

export function greeting(hour) {
  return hour < 5 ? 'Still up?' : hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.';
}

// Chats that wait on the owner: a pending decision, a failure or an unconfirmed action.
export function needsYou(tasks, approvals) {
  const asking = new Set(approvals.map(item => item.task_id));
  return tasks.filter(task => asking.has(task.id) || task.status === 'uncertain');
}

export function homeView({api, state, $, escape, icon, avatar, date, action, navigate, pageScope, openChat, composer, mountComposer, interfaceUI, connectModel, providerReady, selectBot, relative, help}) {
  const row = (task, bot, note) => `<button type="button" class="home-row" data-home-task="${escape(task.id)}">${avatar('row-avatar', bot)}<span><strong>${escape(task.title)}</strong><small>${escape(note)}</small></span>${icon('chevron-right')}</button>`;
  const botOf = task => state.bots.find(bot => bot.id === (task.bot_id || 'default'));
  let jobs = [], drawn = '', connected = false;

  function sections() {
    const approvals = state.approvals || [], working = state.tasks.filter(task => ['running', 'queued'].includes(task.status) || (task.status === 'waiting' && !approvals.some(item => item.task_id === task.id)));
    const names = bot => bot?.name || 'Unavailable bot';
    const upcoming = jobs.filter(job => !job.paused && job.next_run).sort((a, b) => a.next_run - b.next_run).slice(0, 5);
    const recent = state.tasks.filter(task => ['completed', 'failed', 'cancelled'].includes(task.status)).slice(0, 6);
    const heading = (title, more = '') => `<div class="home-heading"><h2>${title}</h2>${more}</div>`;
    return {
      attention:approvals.length ? heading('Needs you', `<span class="count">${approvals.length}</span>`) + approvals.map(item => approvalCard({...item, args:null}, {escape, icon, date, chat:{id:item.task_id, title:item.chat || 'Open chat'}})).join('') : '',
      running:working.length ? heading('Working now') + `<div class="home-list">${working.map(task => row(task, botOf(task), `${names(botOf(task))} · ${task.status === 'queued' ? 'Waiting to start' : task.wait_reason || 'Working'}`)).join('')}</div>` : '',
      upcoming:upcoming.length ? heading('Coming up', '<button type="button" class="quiet small-button" data-home-view="jobs">All jobs</button>') + `<div class="home-list">${upcoming.map(job => `<button type="button" class="home-row" data-home-view="jobs"><time>${escape(relative(job.next_run))}</time><span><strong>${escape(job.name)}</strong><small>${escape(date(job.next_run))}</small></span></button>`).join('')}</div>` : '',
      recent:recent.length ? heading('Recent') + `<div class="home-list">${recent.map(task => row(task, botOf(task), `${names(botOf(task))} · ${task.status === 'failed' ? 'Failed' : task.status === 'cancelled' ? 'Stopped' : relative(task.updated)}`)).join('')}</div>` : '',
      bots:heading('Your bots', '<button type="button" class="quiet small-button" data-home-view="bots">Manage</button>') + `<div class="home-bots">${state.bots.map(bot => `<button type="button" class="home-bot" data-home-bot="${escape(bot.id)}">${avatar('bot-avatar', bot)}<span><strong>${escape(bot.name)}</strong><small>${escape(bot.profile.description || 'Your personal assistant for everyday work.')}</small></span></button>`).join('')}</div>`,
    };
  }
  function draw() {
    const page = $('#page');if (state.view !== 'home' || !page?.querySelector('[data-home-section]')) return;
    const html = sections(), signature = JSON.stringify(html);
    if (signature === drawn) return;
    drawn = signature;
    for (const [name, content] of Object.entries(html)) {
      const section = page.querySelector(`[data-home-section="${name}"]`);
      if (!section || section.innerHTML === content || section.contains(document.activeElement) && section.querySelector('button:disabled')) continue;
      section.innerHTML = content;section.hidden = !content;
    }
    bindApprovals(page, {api, action, after:id => {state.approvals = (state.approvals || []).filter(item => item.id !== id);draw();}});
    page.querySelectorAll('[data-home-task],[data-open-task]').forEach(button => button.onclick = () => openChat(button.dataset.homeTask || button.dataset.openTask));
    page.querySelectorAll('[data-home-view]').forEach(button => button.onclick = () => navigate(button.dataset.homeView));
    page.querySelectorAll('[data-home-bot]').forEach(button => button.onclick = () => selectBot(button.dataset.homeBot));
  }
  // Puts the owner's sections in their order. Whatever is already there stays, with its text, focus and frames.
  function arrange() {
    const page = $('#page'), grid = page?.querySelector('.home-grid');if (state.view !== 'home' || !grid) return;
    const layout = interfaceUI.current.layout, order = homeOrder(layout.home);
    page.querySelector('.home-head h1').textContent = layout.greeting || greeting(new Date().getHours());
    // Decisions and work lead; schedules and bots sit beside them when there is room.
    const [main, side] = grid.children, beside = new Set(['upcoming', 'bots']);
    for (const column of [main, side]) {
      const wanted = order.filter(name => beside.has(name) === (column === side)).map(name => grid.querySelector(`[data-home-section="${name}"]`) || newSection(name));
      [...column.children].forEach(node => {if (!wanted.includes(node)) node.remove();});
      wanted.forEach((node, index) => {if (column.children[index] !== node) column.insertBefore(node, column.children[index] || null);});
    }
    side.hidden = !side.children.length;
    const pages = grid.querySelector('[data-home-section="pages"]');
    if (pages) {
      const cards = interfaceUI.placed('home'), shown = new Map([...pages.children].map(node => [node.dataset.customPage + node.dataset.digest, node]));
      const wanted = cards.map(card => shown.get(card.id + card.digest) || fromMarkup(interfaceUI.card(card)));
      [...pages.children].forEach(node => {if (!wanted.includes(node)) node.remove();});
      wanted.forEach((node, index) => {if (pages.children[index] !== node) pages.insertBefore(node, pages.children[index] || null);});
      pages.hidden = !cards.length;
    }
    drawn = '';draw();
  }
  const fromMarkup = html => {const template = document.createElement('template');template.innerHTML = html;return template.content.firstElementChild;};
  function newSection(name) {
    const node = document.createElement(name === 'composer' || name === 'pages' ? 'div' : 'section');
    node.dataset.homeSection = name;
    if (name === 'pages') node.className = 'home-pages';
    if (name !== 'composer') {node.hidden = true;return node;}
    node.className = 'home-composer';
    node.innerHTML = connected ? composer() + help() : '<div class="connect-card"><div><h2>Connect your model.</h2><p>Use an API key, a supported subscription, or a local model.</p></div><button id="connect-first" class="primary">Choose a model</button></div>';
    return node;
  }
  async function render() {
    const current = pageScope('home');if (!current()) return;
    let offline = '';
    const [providers, list] = await Promise.all([api('/api/providers').catch(error => {offline = error.message;return [];}), api('/api/jobs').catch(() => [])]);
    if (!current()) return;
    jobs = list;connected = offline ? !!state.settings?.model : providerReady(providers, state.settings);
    const today = new Intl.DateTimeFormat(undefined, {weekday:'long', day:'numeric', month:'long'}).format(new Date());
    $('#page').className = 'page home-page';
    $('#page').innerHTML = `<header class="home-head"><p>${escape(today)}</p><h1></h1></header>${offline ? '<div class="notice" role="status">Model connections are unavailable right now. Your chats and bots are still here.</div>' : ''}<div class="home-grid"><div></div><aside></aside></div>`;
    arrange();
    action($('#connect-first'), () => connectModel());
    if ($('#composer')) mountComposer(current);
  }
  return {render, draw, arrange};
}
