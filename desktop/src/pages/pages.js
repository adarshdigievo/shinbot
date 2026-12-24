// Fills in and drives the app's own pages. What they may do is limited to window.shinbotPage.
const page = window.shinbotPage;
const element = id => document.getElementById(id);

function show(state) {
  const set = (id, text) => { const target = element(id); if (target) { target.textContent = text ?? ''; if (target.tagName === 'PRE' || id === 'restore-note') target.hidden = !text; } };
  if (state.title) set('title', state.title);
  set('message', state.message);
  set('detail', state.detail);
  if (state.detail && element('detail')) element('detail').scrollTop = element('detail').scrollHeight; // The end says why.
  set('restore-note', state.backup && `A copy of your data from before the update is available. If ShinBot still does not start after restoring it, install version ${state.backup} again.`);
  const restore = document.querySelector('[data-action="restoreBackup"]');
  if (restore) restore.hidden = !state.backup;
  const local = document.querySelector('[data-action="useThisComputer"]');
  if (local) local.hidden = !state.bundled;
  const address = element('address');
  if (address && !address.value && state.server) address.value = state.server;
}

async function act(control, work) {
  const buttons = [...document.querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  if (element('error')) element('error').textContent = '';
  try { await work(); } catch (error) {
    // Electron adds the name of the call in front of the message.
    element('error').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    control?.focus();
  } finally { buttons.forEach(button => { button.disabled = false; }); }
}

document.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!action) return;
  if (action === 'openLogs') window.shinbotDesktop.openLogs();
  else if (action === 'choose') window.shinbotDesktop.connection.choose();
  else act(event.target, () => page[action]());
});
element('connect')?.addEventListener('submit', event => {
  event.preventDefault();
  act(element('address'), () => page.connect(element('address').value));
});
page.onChange(show);
show(await page.get());
