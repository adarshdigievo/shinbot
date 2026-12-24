// Slash commands. Exact choices run at once; anything that needs judgement is sent to the bot as written.
export const commandList = [
  {name:'theme', usage:'/theme forest', hint:'Pick a preset, or describe the look you want', icon:'palette'},
  {name:'layout', usage:'/layout hide the board', hint:'Rearrange the navigation, Home or chat', icon:'columns-3'},
  {name:'page', usage:'/page a habit tracker', hint:'Have your bot build a new screen', icon:'sparkles'},
  {name:'widget', usage:'/widget this week’s spending', hint:'Have your bot build a card for Home', icon:'chart-line'},
  {name:'plugin', usage:'/plugin connect Linear', hint:'Find, install or build a plugin', icon:'puzzle'},
  {name:'undo', usage:'/undo', hint:'Undo the last interface change', icon:'undo-2'},
  {name:'redo', usage:'/redo', hint:'Bring back what you undid', icon:'redo-2'},
  {name:'new', usage:'/new', hint:'Start a new chat', icon:'square-pen'},
  {name:'bot', usage:'/bot Research partner', hint:'Start a chat with another bot', icon:'bot'},
  {name:'model', usage:'/model', hint:'Choose the model for this chat', icon:'sliders-horizontal'},
  {name:'help', usage:'/help', hint:'See every command', icon:'compass'},
];

const plain = text => String(text).toLowerCase().normalize('NFD').replace(/[^a-z0-9 ]/g, '').trim();

// What a message means: null for an ordinary message or one the bot should answer.
export function resolveCommand(text, {presets = [], bots = []} = {}) {
  const match = /^\/([a-z]+)(?:\s+([\s\S]+))?$/i.exec(text.trim());
  if (!match) return null;
  const name = match[1].toLowerCase(), args = (match[2] || '').trim();
  if (!commandList.some(command => command.name === name)) return null;
  if (name === 'undo' || name === 'redo' || name === 'reset') return {kind:'interface', payload:{operation:name}};
  if (name === 'new') return {kind:'new', text:args};
  if (name === 'model') return {kind:'model'};
  if (name === 'help') return {kind:'help'};
  if (name === 'bot') {
    if (!args) return {kind:'error', message:'Name the bot, for example /bot ' + (bots[0]?.name || 'ShinBot') + '.'};
    const bot = bots.find(item => plain(item.name) === plain(args)) || bots.find(item => plain(item.name).startsWith(plain(args)));
    return bot ? {kind:'bot', id:bot.id} : {kind:'error', message:`No bot is called “${args}”.`};
  }
  if (name === 'theme') {
    if (!args) return {kind:'settings'};
    if (['undo', 'redo', 'reset'].includes(plain(args))) return {kind:'interface', payload:{operation:plain(args)}};
    if (['light', 'dark', 'system'].includes(plain(args))) return {kind:'mode', mode:plain(args)};
    const preset = presets.find(item => item.id === plain(args) || plain(item.name) === plain(args));
    if (preset) return {kind:'interface', payload:{operation:'theme', theme:{preset:preset.id}}};
    return null;
  }
  return args ? null : {kind:'error', message:`Say what you want after /${name}, for example ${commandList.find(command => command.name === name).usage}.`};
}

// Suggestions for what is typed so far.
export function completions(text, {presets = [], bots = []} = {}) {
  const command = /^\/([a-z]*)$/i.exec(text);
  if (command) return commandList.filter(item => item.name.startsWith(command[1].toLowerCase())).map(item => ({value:'/' + item.name, hint:item.hint, icon:item.icon, more:!['undo', 'redo', 'new', 'model', 'help'].includes(item.name)}));
  const theme = /^\/theme\s+([^\n]*)$/i.exec(text);
  if (theme) return presets.filter(item => plain(item.name).startsWith(plain(theme[1])) || item.id.startsWith(plain(theme[1]))).map(item => ({value:'/theme ' + item.id, label:item.name, hint:item.description, swatch:item}));
  const bot = /^\/bot\s+([^\n]*)$/i.exec(text);
  if (bot) return bots.filter(item => plain(item.name).startsWith(plain(bot[1]))).map(item => ({value:'/bot ' + item.name, label:item.name, hint:item.profile?.description || '', icon:'bot'}));
  return [];
}

export function commandMenu({textarea, escape, icon, swatch, context}) {
  const menu = document.createElement('div');
  menu.className = 'command-menu';menu.id = 'command-menu';menu.hidden = true;
  menu.setAttribute('role', 'listbox');menu.setAttribute('aria-label', 'Commands');
  textarea.closest('form').prepend(menu);
  let items = [], selected = 0, dismissed = '';
  function draw() {
    const text = textarea.value;
    items = text === dismissed ? [] : completions(text, context()).slice(0, 12);
    // A finished command needs no more help: Enter sends it.
    if (items.length === 1 && items[0].value.toLowerCase() === text.trim().toLowerCase()) items = [];
    selected = Math.min(selected, Math.max(0, items.length - 1));
    menu.hidden = !items.length;
    menu.innerHTML = items.map((item, index) => `<div role="option" id="command-${index}" aria-selected="${index === selected}" data-command="${index}">${item.swatch ? swatch(item.swatch) : icon(item.icon)}<strong>${escape(item.label || item.value)}</strong><span>${escape(item.hint || '')}</span></div>`).join('');
    if (items.length) {textarea.setAttribute('aria-controls', menu.id);textarea.setAttribute('aria-activedescendant', 'command-' + selected);menu.children[selected].scrollIntoView({block:'nearest'});}
    else {textarea.removeAttribute('aria-controls');textarea.removeAttribute('aria-activedescendant');}
  }
  function choose(index, run) {
    const item = items[index];if (!item) return;
    textarea.value = item.value + (item.more ? ' ' : '');
    textarea.dispatchEvent(new Event('input', {bubbles:true}));
    if (run && !item.more) {items = [];menu.hidden = true;textarea.form.requestSubmit();}
  }
  textarea.addEventListener('input', () => {selected = 0;draw();});
  textarea.addEventListener('blur', () => setTimeout(() => {if (document.activeElement !== textarea) menu.hidden = true;}, 150));
  textarea.addEventListener('focus', draw);
  textarea.addEventListener('keydown', event => {
    if (menu.hidden || event.isComposing) return;
    const move = {ArrowDown:1, ArrowUp:-1}[event.key];
    if (move) {event.preventDefault();selected = (selected + move + items.length) % items.length;draw();}
    else if (event.key === 'Escape') {event.preventDefault();event.stopPropagation();dismissed = textarea.value;draw();}
    else if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {event.preventDefault();choose(selected, event.key === 'Enter');}
  });
  menu.addEventListener('pointerdown', event => {
    const option = event.target.closest('[data-command]');
    if (option) {event.preventDefault();choose(Number(option.dataset.command), true);textarea.focus();}
  });
  return {close() {menu.hidden = true;}};
}
