// The desktop app updates itself. This panel shows its updater and the owner's choice.
function desktopPanel() {
  return `<section id="updates-panel" data-settings-panel="updates" role="tabpanel" aria-labelledby="updates-tab" class="settings-section"><h2>Updates</h2><p class="muted">ShinBot updates itself from its releases on GitHub. Your chats and files stay as they are.</p><div class="update-summary" id="desktop-update" role="status"></div><div class="form-grid"><label>When there is an update<select id="update-mode"><option value="automatic">Download it, then install on restart</option><option value="ask">Ask me before downloading</option><option value="off">Don’t check</option></select></label><label>Releases<select id="update-channel"><option value="stable">Stable</option><option value="preview">Preview, with features still being tested</option></select></label></div><div class="row"><button type="button" class="quiet small-button" id="open-logs">Open logs folder</button></div></section>`;
}

export function desktopUpdateText(update) {
  const version = update.available || 'A new version', have = `You have ${update.current}.`;
  // This copy cannot replace itself, for example a Mac app without a signed update feed.
  if (update.manual && update.status === 'available') return [`${version} is available`, `${have} Install it from the download page.`, 'Open download page'];
  if (update.waiting) return [`${version} is ready`, 'ShinBot restarts when your bots finish what they are doing.', ''];
  if (update.status === 'ready' && update.error) return [`${version} is ready`, update.error, 'Restart and install'];
  if (update.status === 'error' && update.available) return [`Couldn’t download ${version}`, update.error || 'Check your connection and try again.', 'Try again'];
  return {
    idle:[`ShinBot ${update.current}`, 'Not checked for updates yet.', 'Check now'], current:['Up to date', `Version ${update.current}`, 'Check now'],
    checking:['Checking for updates…', `Version ${update.current}`, ''], available:[`${version} is available`, have, 'Download'],
    downloading:[`Downloading ${version}`, `${Math.round(update.percent || 0)}% done. You can keep working.`, ''],
    ready:[`${version} is ready`, 'Restart ShinBot to finish. It takes about a minute.', 'Restart and install'],
    error:['Couldn’t check for updates', update.error || 'Check your connection and try again.', 'Try again'],
    unsupported:['This copy can’t update itself', update.error || 'Install new versions from the releases page.', ''],
  }[update.status] || ['Updates', '', 'Check now'];
}

export function bindDesktopUpdates({desktop, $, action, toast, escape, date, current}) {
  const {updates} = desktop;
  function draw(update) {
    const box = $('#desktop-update');if (!box || !current()) return;
    const [title, detail, button] = desktopUpdateText(update);
    box.innerHTML = `<h3>${escape(title)}</h3><p>${escape(detail)}</p>${update.status === 'downloading' ? `<progress max="100" value="${Number(update.percent) || 0}" aria-label="Download"></progress>` : ''}${update.notes ? `<details><summary>What’s new</summary><p class="release-notes">${escape(update.notes)}</p></details>` : ''}<div class="row">${button ? `<button type="button" id="desktop-update-action" class="${['available', 'ready'].includes(update.status) ? 'primary' : ''}">${button}</button>` : ''}${update.checkedAt ? `<small class="muted">Last checked ${escape(date(update.checkedAt / 1000))}</small>` : ''}</div>`;
    $('#update-mode').value = update.mode;$('#update-channel').value = update.channel;
    action($('#desktop-update-action'), () => update.available && update.status !== 'current' ? updates.install() : updates.check());
  }
  const failed = error => toast(error.message, true);
  updates.get().then(draw).catch(failed);
  const stop = updates.onChange(update => {if (current()) draw(update);else stop?.();});
  $('#update-mode').onchange = event => updates.setMode(event.target.value).catch(failed);
  $('#update-channel').onchange = event => updates.setChannel(event.target.value).catch(failed);
  $('#open-logs').onclick = () => desktop.openLogs();
}

export function updatesPanel(data, escape, date, desktop = null) {
  if (desktop?.mode === 'local') return desktopPanel();
  const native = data.installation === 'native';
  const available = data.status === 'available' && !native;
  const titles = {available:'An update is available', current:'You’re up to date', ahead:'Running a newer version', not_published:'No published release yet', publishing:'Release is being published', incompatible:'Python upgrade needed', unavailable:'Couldn’t check for updates', unchecked:'Check for updates'};
  return `<section id="updates-panel" data-settings-panel="updates" role="tabpanel" aria-labelledby="updates-tab" class="settings-section">
    <h2>Updates</h2><p class="muted">Keep ShinBot current. You choose when to install.</p>
    <div class="update-summary" role="status"><h3>${titles[data.status] || titles.unavailable}</h3><p>${escape(data.message)}</p>
    <dl class="update-versions"><div><dt>Installed</dt><dd>${escape(data.current_version)}</dd></div><div><dt>Latest stable</dt><dd>${escape(data.latest_version || 'Not verified')}</dd></div><div><dt>Last checked</dt><dd>${data.checked_at ? escape(date(data.checked_at)) : 'Not yet'}${data.stale ? ' · Check again for current information' : ''}</dd></div></dl></div>
    <div class="row"><button id="check-updates" type="button">Check now</button><a href="${escape(data.release_url)}" target="_blank" rel="noopener noreferrer">Release notes</a></div>
    <label class="checkbox-row space-top"><input id="automatic-updates" type="checkbox" ${data.automatic ? 'checked' : ''}>Check for updates daily</label><p class="hint">Checks contact GitHub and PyPI. They don’t send your chats or settings, or install anything.</p>
    ${available ? `<div class="update-install"><h3>Update on your server</h3><p>Run this in the terminal where you installed ShinBot. The updater saves a backup, checks the new services, and restores the previous release if startup fails.</p><div class="row"><code id="update-command">${escape(data.update_command)}</code><button id="copy-update-command" type="button">Copy command</button></div><p class="hint">Use the host terminal, not the bot’s Computer. Source installations should update their checkout and run <code>uv run --frozen shinbot update --build</code>.</p></div>` : ''}
    ${native ? '<p class="hint space-top">This computer runs ShinBot from source. Stop it with <code>shinbot native stop</code>, back up its data directory, update the Python package and Pi runtime, then run <code>shinbot native start</code>. Your data stays in <code>~/.shinbot/native</code>. Keep the previous code and data copy for recovery.</p>' : '<p class="hint space-top">If an update fails, run <code>shinbot rollback</code> on the host. Backups and named volumes remain outside your Python environment.</p>'}
  </section>`;
}
