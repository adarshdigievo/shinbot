export function conversationOwner(task, bots) {
  const id = task.bot_id || 'default';
  return bots.find(bot => bot.id === id) || {id, name:id === 'default' ? 'ShinBot' : 'Unavailable bot', profile:{}};
}

export function recentConversations(tasks, botFilter = 'all') {
  return tasks.filter(task => botFilter === 'all' || (task.bot_id || 'default') === botFilter)
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
}

export function selectConversation(state, task) {
  state.task = task.id;
  state.bot = task.bot_id || 'default';
  if (state.chatFilter !== 'all' && state.chatFilter !== state.bot) state.chatFilter = 'all';
}

export function conversationSnapshots() {
  let requested = 0, applied = 0, previous = null;
  const active = task => ['running','queued','waiting'].includes(task?.status)
    ? task.messages?.find(message => ['running','dispatching'].includes(message.status)) : null;
  return {
    request: () => ++requested,
    accept(sequence, task) {
      if (sequence <= applied) return null;
      applied = sequence;
      const message = active(task), priorMessage = active(previous);
      // Keep the live reply until this turn has a saved answer or an explicit end state.
      if (message && !message.answer && !message.error && previous?.id === task.id
          && message.id === priorMessage?.id && !task.progress?.text && previous.progress?.text) {
        task = {...task, progress:{...task.progress, text:previous.progress.text, created:previous.progress.created}};
      }
      previous = task;
      return task;
    },
  };
}

export function queuedMessages(task) {
  return (task?.messages || []).filter(message => message.started == null && !message.answer && !message.error
    && (['queued','dispatching'].includes(message.status) || (message.status === 'running' && message.mode === 'steer')))
    .sort((a, b) => Number(b.mode === 'steer') - Number(a.mode === 'steer') || a.created - b.created);
}

export function conversationTimeline(task) {
  const queued = new Set(queuedMessages(task).map(message => message.id));
  let previousEnd = -Infinity;
  const messages = [...(task.messages || [])].filter(message => !queued.has(message.id)).sort((a, b) => a.created - b.created)
    .map(message => {
      const start = message.started ?? (message.mode === 'steer' ? message.created : Math.max(message.created, previousEnd));
      previousEnd = Math.max(previousEnd, message.finished ?? start);
      return {...message, start};
    }).sort((a, b) => a.start - b.start);
  const answerOwners = new Map(messages.filter(message => message.answer_id != null).map(message => [message.answer_id, message.id]));
  const entries = [];
  messages.forEach((message, index) => {
    const id = message.id || index;
    entries.push({kind:'user', key:`user-${id}`, at:message.start, order:1, message});
    // Legacy replies without completion records still belong before the next turn,
    // after the activity recorded for this one. Never change stored chat content.
    const next = messages.slice(index + 1).find(next => next.answer_id == null || next.answer_id !== message.answer_id);
    const at = Math.min(message.finished ?? Infinity, next?.start ?? Infinity);
    const order = next?.start === at || message.finished == null ? 0 : 3;
    if (message.answer && (message.answer_id == null || answerOwners.get(message.answer_id) === message.id)) entries.push({kind:'answer', key:`answer-${id}`, at, order, message});
    if (message.error) entries.push({kind:'error', key:`message-error-${id}`, at, order, message});
  });
  for (const action of task.actions || []) {
    entries.push({kind:'action', key:`action-${action.id}`, at:action.created, order:2, action});
  }
  for (const attachment of task.attachments || []) {
    entries.push({kind:'attachment', key:`attachment-${attachment.id}`, at:attachment.created, order:2.5, attachment});
  }
  if (task.progress?.text && messages.some(message => ['running','dispatching'].includes(message.status))) {
    entries.push({kind:'progress', key:'progress', at:task.progress.created ?? Infinity, order:3, text:task.progress.text});
  }
  return entries.sort((a, b) => a.at - b.at || a.order - b.order);
}

const dayStart = now => {const day = new Date(now * 1000);day.setHours(0, 0, 0, 0);return day.getTime() / 1000;};

// Chats that need an answer lead the list, then pinned ones, then the rest by day.
export function conversationGroups(tasks, {waiting = new Set(), filter = 'all', now = Date.now() / 1000} = {}) {
  const today = dayStart(now), groups = [
    {id:'attention', label:'Needs you', tasks:[]}, {id:'pinned', label:'Pinned', tasks:[]}, {id:'today', label:'Today', tasks:[]},
    {id:'yesterday', label:'Yesterday', tasks:[]}, {id:'week', label:'Last 7 days', tasks:[]}, {id:'older', label:'Older', tasks:[]},
  ];
  const [attention, pinned, ...days] = groups, since = [today, today - 86400, today - 6 * 86400, -Infinity];
  for (const task of recentConversations(tasks, filter)) {
    if (waiting.has(task.id) || task.status === 'uncertain') attention.tasks.push(task);
    else if (task.pinned) pinned.tasks.push(task);
    else days[since.findIndex(start => (task.updated || 0) >= start)].tasks.push(task);
  }
  return groups.filter(group => group.tasks.length);
}

export function conversationRows({tasks, bots, filter, selected, escape, avatar, icon, waiting = new Set(), now}) {
  return conversationGroups(tasks, {waiting, filter, now}).map(group => `<section class="chat-group" data-group="${group.id}" aria-label="${group.label}"><h2>${group.label}</h2>${group.tasks.map(task => {
    const bot = conversationOwner(task, bots);
    const status = waiting.has(task.id) ? 'Needs approval' : {running:'Working', queued:'Queued', waiting:'Waiting', failed:'Failed', uncertain:'Needs review'}[task.status];
    return `<div class="chat-row ${task.id === selected ? 'selected' : ''}"><button data-task="${escape(task.id)}" class="chat-history-item" data-status="${escape(waiting.has(task.id) ? 'attention' : task.status || '')}" ${task.id === selected ? 'aria-current="true"' : ''} aria-label="${escape(task.title)} · ${escape(bot.name)}${status ? ` · ${escape(status)}` : ''}" title="${escape(task.title)} · ${escape(bot.name)}">${avatar('history-avatar', bot)}<span class="chat-history-title">${escape(task.title)}</span>${status ? `<span class="lamp" aria-hidden="true"></span>` : ''}</button><button type="button" class="chat-more quiet" data-chat-menu="${escape(task.id)}" aria-haspopup="menu" aria-label="Options for ${escape(task.title)}">${icon('ellipsis')}</button></div>`;
  }).join('')}</section>`).join('') || '<p class="sidebar-empty">No chats with this bot yet.</p>';
}

const settled = new Set(['completed', 'failed', 'denied', 'cancelled']);
// Finished steps between two messages read as one line that opens; a single step stands on its own.
export function groupSteps(entries) {
  const result = [];
  for (const entry of entries) {
    const last = result.at(-1);
    if (entry.kind !== 'action' || !settled.has(entry.action.status)) {result.push(entry);continue;}
    if (last?.kind === 'steps') last.actions.push(entry.action);
    else if (last?.kind === 'action' && settled.has(last.action.status)) result[result.length - 1] = {kind:'steps', key:'steps-' + last.action.id, at:last.at, actions:[last.action, entry.action]};
    else result.push(entry);
  }
  return result;
}
