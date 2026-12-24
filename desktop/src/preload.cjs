// The only bridge between a page and the app. A sandboxed preload has to be CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

// Null for any page that is neither the ShinBot server nor one of the app's own pages.
const info = ipcRenderer.sendSync('shinbot:info');
const call = channel => (...args) => ipcRenderer.invoke(`shinbot:${channel}`, ...args);

function listen(channel) {
  return callback => {
    const listener = (event, value) => callback(value);
    ipcRenderer.on(`shinbot:${channel}`, listener);
    return () => ipcRenderer.off(`shinbot:${channel}`, listener);
  };
}

if (info) {
  // Electron has no notifications for service workers: asking for them crashes the page. Without a
  // worker the page uses ordinary notifications, which work. A click on one also has to bring back
  // a window that is hidden in the tray, which a page cannot do.
  contextBridge.executeInMainWorld({
    func: showWindow => {
      // A server on the owner's own network can use HTTP. Its pages have no service workers.
      if (window.ServiceWorkerContainer) ServiceWorkerContainer.prototype.register = () => Promise.reject(new Error('Not available in the desktop app.'));
      if (window.Notification) window.Notification = class extends Notification {
        constructor(...options) {
          super(...options);
          this.addEventListener('click', () => showWindow());
        }
      };
    },
    args: [call('showWindow')],
  });
  contextBridge.exposeInMainWorld('shinbotDesktop', {
    version: info.version,
    platform: info.platform,
    mode: info.mode,
    updates: {
      get: call('updates:get'),
      setMode: call('updates:setMode'),
      setChannel: call('updates:setChannel'),
      check: call('updates:check'),
      install: call('updates:install'),
      onChange: listen('updates:changed'),
    },
    connection: { get: call('connection:get'), choose: call('connection:choose') },
    openLogs: call('openLogs'),
    setBadge: call('setBadge'),
    setBusy: call('setBusy'),
  });
}
if (info?.page) {
  contextBridge.exposeInMainWorld('shinbotPage', {
    get: call('page:get'),
    retry: call('page:retry'),
    move: call('page:move'),
    restoreBackup: call('page:restoreBackup'),
    connect: call('page:connect'),
    useThisComputer: call('page:useThisComputer'),
    onChange: listen('page:changed'),
  });
}
