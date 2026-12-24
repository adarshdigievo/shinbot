// A bot's request to act, in words, with the exact command or content underneath.
function pretty(args) {
  try {return JSON.stringify(typeof args === 'string' ? JSON.parse(args) : args, null, 2);} catch {return String(args ?? '');}
}

export function approvalCard(item, {escape, icon, date, delegated = false, chat = null}) {
  const action = item.description || {title:'Use ' + (item.tool || 'a tool'), facts:[], text:''};
  const reason = item.approval?.reason ?? item.reason, onceOnly = item.approval?.once_only ?? item.once_only;
  const listed = [...action.facts || [], ...action.more || []];
  const facts = listed.length ? `<dl class="approval-facts">${listed.map(([name, value]) => `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>` : '';
  const open = chat ? `<button type="button" class="approval-chat quiet small-button" data-open-task="${escape(chat.id)}">${escape(chat.title)}${icon('arrow-up-right')}</button>` : '';
  if (item.status === 'uncertain') return `<div class="approval" data-protected data-entry="action-${escape(item.id)}"><div class="approval-head">${icon('shield-check')}<span>Needs your review</span>${open}</div><h3>ShinBot couldn’t confirm whether this action finished.</h3><p>${escape(action.title)}. ${escape(item.error || '')}</p>${action.text ? `<pre>${escape(action.text)}</pre>` : ''}<p class="hint">Check the result yourself, then tell ShinBot what happened.</p><div class="row"><button data-resolve="${escape(item.id)}" data-outcome="completed">It completed</button><button data-resolve="${escape(item.id)}" data-outcome="not_completed">It didn’t happen</button></div></div>`;
  // Nothing is allowed unseen: without the exact request below, a shortened one opens its chat instead.
  const unseen = action.complete === false && !item.args;
  const saved = unseen ? 'This request is too long to show here. Read all of it in its chat before you decide.'
    : onceOnly ? 'This action needs its own approval each time.'
    : delegated ? 'This is a delegated task, so the approval applies only to this chat.'
    : 'Saved approvals cover this tool. Destructive or unclear requests still ask. Manage them in Settings → Permissions.';
  return `<div class="approval" data-protected data-entry="action-${escape(item.id)}"><div class="approval-head">${icon('shield-check')}<span>Allow this action?</span>${open}</div><h3>${escape(action.title)}</h3>${reason ? `<p class="approval-reason">${escape(reason)}</p>` : ''}${action.text ? `<pre>${escape(action.text)}</pre>` : ''}${facts}<div class="row approval-choices">${unseen ? chat ? `<button class="primary" data-open-task="${escape(chat.id)}">Review in chat</button>` : '' : `<button class="primary" data-approve="${escape(item.id)}">Allow once</button>`}${unseen || onceOnly ? '' : `<button data-approve="${escape(item.id)}" data-scope="chat">Allow for this chat</button>`}${unseen || delegated || onceOnly ? '' : `<button data-approve="${escape(item.id)}" data-scope="always">Always allow</button>`}<button class="quiet" data-deny="${escape(item.id)}">Decline</button></div><div class="approval-foot"><p class="hint">${saved} Expires ${escape(date(item.expires))}.</p>${action.complete === false && item.args ? '<p class="hint">Shortened above. The exact request below has everything.</p>' : ''}${item.args ? `<details><summary>Exact request</summary><pre>${escape(pretty(item.args))}</pre></details>` : ''}</div></div>`;
}

export function bindApprovals(root, {api, action, after}) {
  root.querySelectorAll('[data-approve],[data-deny]').forEach(button => {
    if (button.dataset.bound) return;
    button.dataset.bound = '1';
    action(button, async () => {
      // One decision per request: the other choices wait until this one is answered.
      const choices = [...button.closest('.approval').querySelectorAll('button')].filter(choice => choice !== button && !choice.disabled);
      choices.forEach(choice => {choice.disabled = true;});
      try {
        await api(`/api/actions/${button.dataset.approve || button.dataset.deny}/decision`, 'POST', {approved:!!button.dataset.approve, scope:button.dataset.scope || 'once'});
        await after(button.dataset.approve || button.dataset.deny);
      } finally {choices.forEach(choice => {choice.disabled = false;});}
    });
  });
  root.querySelectorAll('[data-resolve]').forEach(button => {
    if (button.dataset.bound) return;
    button.dataset.bound = '1';
    action(button, async () => {await api(`/api/actions/${button.dataset.resolve}/resolve`, 'POST', {outcome:button.dataset.outcome});await after(button.dataset.resolve);});
  });
}
