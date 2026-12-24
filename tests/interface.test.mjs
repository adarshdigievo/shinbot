import test from 'node:test';
import assert from 'node:assert/strict';
import {commandList, completions, resolveCommand} from '../src/shinbot/web/commands.js';
import {arrangeNavigation} from '../src/shinbot/web/interface.js';
import {conversationGroups, groupSteps} from '../src/shinbot/web/conversations.js';
import {applyProgress, liveChat} from '../src/shinbot/web/live.js';
import {desktopUpdateText} from '../src/shinbot/web/updates.js';
import {greeting, homeOrder, homeSections, needsYou} from '../src/shinbot/web/home.js';
import {approvalCard} from '../src/shinbot/web/approvals.js';

const presets = [{id:'forest', name:'Forest', description:'Moss'}, {id:'rose', name:'Rosé', description:'Blush'}];
const bots = [{id:'default', name:'ShinBot', profile:{}}, {id:'r', name:'Research partner', profile:{description:'Finds sources'}}];
const context = {presets, bots};

test('an exact command runs in the app and a description goes to the bot', () => {
  assert.deepEqual(resolveCommand('/theme forest', context), {kind:'interface', payload:{operation:'theme', theme:{preset:'forest'}}});
  assert.deepEqual(resolveCommand('/theme rosé', context).payload.theme, {preset:'rose'});
  assert.deepEqual(resolveCommand('/theme dark', context), {kind:'mode', mode:'dark'});
  assert.equal(resolveCommand('/theme like a rainy evening', context), null);
  assert.equal(resolveCommand('/page a habit tracker', context), null);
  assert.equal(resolveCommand('/page', context).kind, 'error');
  assert.deepEqual(resolveCommand('/undo', context), {kind:'interface', payload:{operation:'undo'}});
  assert.deepEqual(resolveCommand('/bot research', context), {kind:'bot', id:'r'});
  assert.match(resolveCommand('/bot nobody', context).message, /nobody/);
});

test('ordinary text that starts with a slash is never taken as a command', () => {
  for (const text of ['/etc/hosts is empty', '/usr', 'use /theme forest', '/unknown thing', '//', '']) assert.equal(resolveCommand(text, context), null, text);
});

test('completions narrow as the owner types, and every listed command resolves', () => {
  assert.deepEqual(completions('/th', context).map(item => item.value), ['/theme']);
  assert.deepEqual(completions('/theme r', context).map(item => item.value), ['/theme rose']);
  assert.deepEqual(completions('/bot re', context).map(item => item.value), ['/bot Research partner']);
  assert.deepEqual(completions('hello /th', context), []);
  assert.equal(completions('/', context).length, commandList.length);
  for (const {name, usage} of commandList) {
    assert.ok(usage.startsWith('/' + name));
    assert.notEqual(resolveCommand('/' + name, context), null, name);
  }
});

const screens = [{id:'home', label:'Home'}, {id:'jobs', label:'Jobs'}, {id:'bots', label:'Bots'}, {id:'computer', label:'Computer', tool:true}, {id:'page/habits', label:'Habits'}];
const ids = list => list.map(screen => screen.id);

test('the owner orders, renames and hides screens, and nothing else goes missing', () => {
  assert.deepEqual(ids(arrangeNavigation(screens).main), ['home', 'jobs', 'bots', 'page/habits']);
  assert.deepEqual(ids(arrangeNavigation(screens).tools), ['computer']);
  const {main, tools} = arrangeNavigation(screens, {navigation:{order:['computer', 'gone', 'home'], hidden:['jobs'], labels:{home:'Desk'}}});
  assert.deepEqual(ids(main), ['computer', 'home', 'bots', 'page/habits']);
  assert.equal(main[1].label, 'Desk');
  assert.deepEqual(tools, []);
});

test('chats group by what needs the owner, then pins, then age', () => {
  const now = new Date(2026, 11, 23, 15).getTime() / 1000, day = 86400, task = (id, age, more = {}) => ({id, title:id, status:'completed', bot_id:'default', updated:now - age, ...more});
  const groups = conversationGroups([task('old', 40 * day), task('week', 3 * day), task('late', day), task('new', 60), task('pin', 50 * day, {pinned:1}), task('ask', 9 * day, {status:'waiting'}), task('lost', 9 * day, {status:'uncertain'})], {waiting:new Set(['ask']), now});
  assert.deepEqual(groups.map(group => [group.id, group.tasks.map(item => item.id).sort()]), [['attention', ['ask', 'lost']], ['pinned', ['pin']], ['today', ['new']], ['yesterday', ['late']], ['week', ['week']], ['older', ['old']]]);
});

test('finished steps fold together, but never across a message or a pending decision', () => {
  const step = (id, status = 'completed') => ({kind:'action', key:'action-' + id, at:1, action:{id, status}}), answer = {kind:'answer', key:'answer-1'};
  assert.deepEqual(groupSteps([step('a'), step('b', 'failed'), step('c'), answer, step('d'), step('e', 'pending'), step('f'), step('g')]).map(entry => entry.key), ['steps-a', 'answer-1', 'action-d', 'action-e', 'steps-f']);
  const input = [step('a'), step('b')];
  groupSteps(input);groupSteps(input);
  assert.equal(groupSteps(input)[0].actions.length, 2);
});

test('live text appends in order and a full update replaces it', () => {
  let progress = applyProgress(null, {text:'The ', phase:'writing', created:5});
  progress = applyProgress(progress, {append:'train'});
  assert.deepEqual(progress, {text:'The train', phase:'writing', created:5});
  assert.deepEqual(applyProgress(progress, {phase:'thinking'}), {phase:'thinking'});
  assert.equal(applyProgress(null, {append:'late'}).text, 'late');
});

test('a hidden tab gives its connection back and catches up when shown', () => {
  const listeners = {}, streams = [];
  globalThis.document = {hidden:false, addEventListener:(name, fn) => {listeners[name] = fn;}, removeEventListener:name => {delete listeners[name];}};
  let changes = 0;
  const live = liveChat({taskId:'a/b', onChange:() => {changes++;}, onProgress:() => {}, source:url => {const stream = {url, readyState:1, addEventListener() {}, close() {this.closed = true;}};streams.push(stream);return stream;}});
  assert.equal(streams[0].url, '/api/tasks/a%2Fb/stream');
  document.hidden = true;listeners.visibilitychange();
  assert.ok(streams[0].closed && !live.connected);
  document.hidden = false;listeners.visibilitychange();
  assert.equal(streams.length, 2);
  assert.equal(changes, 1);
  live.close();
  assert.ok(streams[1].closed);
  assert.deepEqual(listeners, {});
  delete globalThis.document;
});

test('update messages never claim to be current before checking', () => {
  assert.deepEqual(desktopUpdateText({status:'idle', current:'0.1.0'}), ['ShinBot 0.1.0', 'Not checked for updates yet.', 'Check now']);
  assert.equal(desktopUpdateText({status:'available', current:'0.1.0', available:'0.2.0'})[2], 'Download');
  assert.match(desktopUpdateText({status:'downloading', current:'0.1.0', available:'0.2.0', percent:41.6})[1], /42%/);
  assert.equal(desktopUpdateText({status:'ready', current:'0.1.0', available:'0.2.0'})[2], 'Restart and install');
  assert.equal(desktopUpdateText({status:'unsupported', current:'0.1.0'})[2], '');
  assert.equal(desktopUpdateText({status:'available', current:'0.1.0', available:'0.2.0', manual:true})[2], 'Open download page');
  assert.match(desktopUpdateText({status:'ready', current:'0.1.0', available:'0.2.0', waiting:true})[1], /when your bots finish/);
  assert.deepEqual(desktopUpdateText({status:'error', current:'0.1.0', available:'0.2.0', error:'No space.'}).slice(0, 2), ['Couldn’t download 0.2.0', 'No space.']);
});

test('Home greets by time and lists chats that wait on a decision', () => {
  assert.deepEqual([3, 9, 15, 20].map(greeting), ['Still up?', 'Good morning.', 'Good afternoon.', 'Good evening.']);
  assert.deepEqual(needsYou([{id:'a', status:'waiting'}, {id:'b', status:'uncertain'}, {id:'c', status:'running'}], [{task_id:'a'}]).map(task => task.id), ['a', 'b']);
});

test('a layout can move the decisions that wait on Home but not leave them out', () => {
  assert.deepEqual(homeOrder([]), homeSections);
  assert.deepEqual(homeOrder(['composer', 'attention']), ['composer', 'attention']);
  assert.deepEqual(homeOrder(['composer', 'recent']), ['attention', 'composer', 'recent']);
});

test('a shortened request can be allowed only where all of it is shown', () => {
  const tools = {escape:String, icon:() => '', date:String, chat:{id:'t1', title:'Chat'}};
  const item = {id:'a1', status:'pending', expires:1, once_only:0, description:{title:'Write a file', facts:[], text:'line', more:[['Mode', 'all']], complete:false}};
  const cut = approvalCard({...item, args:null}, tools);
  assert.ok(!cut.includes('data-approve') && cut.includes('data-deny') && cut.includes('Review in chat'));
  const whole = approvalCard({...item, args:'{"content":"line and the end"}'}, tools);
  assert.ok(whole.includes('data-approve') && whole.includes('and the end') && whole.includes('Shortened above'));
  const complete = approvalCard({...item, args:null, description:{...item.description, complete:true}}, tools);
  assert.ok(complete.includes('data-approve') && complete.includes('<dt>Mode</dt>'));
});
