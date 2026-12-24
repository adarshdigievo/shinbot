// When to check, download and install. The installers themselves are in update-drivers.js.
import { EventEmitter } from 'node:events';
import semver from 'semver';
import { CHANNELS, MODES } from './config.js';
import { NOT_YET } from './update-drivers.js';

const FIRST_CHECK = 15_000;
const INTERVAL = 6 * 3_600_000;

export class Updates extends EventEmitter {
  /**
   * @param {object} options
   * @param {string} options.version the running version
   * @param {import('./config.js').Settings} options.settings
   * @param {object|null} options.driver see update-drivers.js; null when this copy cannot update
   * @param {(channel: string) => Promise<object|null>} options.findRelease
   * @param {() => Promise<void>} [options.checkSpace] rejects when an update would not be safe
   * @param {() => Promise<void>} options.restart quits, installs the downloaded update and starts again
   */
  constructor({ version, settings, driver, findRelease, checkSpace = async () => {}, restart, log = () => {} }) {
    super();
    Object.assign(this, { version, settings, driver, findRelease, checkSpace, restartApp: restart, log });
    this.release = null;
    this.busy = false;
    this.approved = false; // The owner asked for this update, so it may install in any mode.
    this.attempt = 0;
    this.live = { status: driver ? 'idle' : 'unsupported', percent: null, error: null, waiting: false };
  }

  get state() {
    const { mode, channel, checkedAt } = this.settings.get('updates');
    return {
      mode, channel, ...this.live,
      current: this.version, available: this.release?.version ?? null, notes: this.release?.notes ?? null, checkedAt,
      manual: this.#manual, // install() can only open the download page.
    };
  }

  get #manual() {
    return Boolean(this.driver && (this.driver.kind === 'link' || this.release && this.driver.accepts?.(this.release) === false));
  }

  #set(change) {
    Object.assign(this.live, change);
    this.emit('change', this.state);
  }

  // Automatic and Ask look for updates by themselves; Off does not.
  start({ first = FIRST_CHECK, interval = INTERVAL } = {}) {
    this.timing = { first, interval };
    this.#schedule(first);
  }

  close() { clearTimeout(this.timer); }

  #schedule(delay) {
    clearTimeout(this.timer);
    if (!this.timing || !this.driver || this.settings.get('updates').mode === 'off') return;
    this.timer = setTimeout(async () => {
      await this.check();
      this.#schedule(this.timing.interval * (0.9 + Math.random() * 0.2));
    }, delay);
    this.timer.unref?.();
  }

  setMode(mode) {
    if (!MODES.includes(mode)) throw new Error('Unknown update setting.');
    this.settings.set('updates', { mode });
    this.#set({});
    this.#schedule(this.timing?.first);
    if (mode === 'automatic' && this.live.status === 'available') this.#download();
    return this.state;
  }

  async setChannel(channel) {
    if (!CHANNELS.includes(channel)) throw new Error('Unknown update channel.');
    if (channel === this.settings.get('updates').channel) return this.state;
    this.settings.set('updates', { channel });
    if (channel === 'stable' && this.release && semver.prerelease(this.release.version)) this.#forget();
    this.#set({});
    if (this.settings.get('updates').mode === 'off') return this.state;
    return this.check();
  }

  // Drop an update that no longer fits the settings.
  #forget() {
    this.attempt++;
    this.driver?.discard?.();
    this.release = null;
    this.approved = false;
    this.#set({ status: 'idle', percent: null, error: null, waiting: false });
  }

  async check() {
    if (!this.driver || this.live.status === 'downloading') return this.state;
    this.checking ??= this.#check().finally(() => { this.checking = null; });
    await this.checking;
    return this.state;
  }

  async #check() {
    const before = this.live.status;
    const { channel } = this.settings.get('updates');
    // A downloaded update stays ready to install while newer ones are looked up.
    if (before !== 'ready') this.#set({ status: 'checking', error: null });
    let release;
    try {
      release = await this.findRelease(channel);
    } catch (error) {
      this.log(`Update check failed: ${error.stack ?? error}`);
      if (before !== 'ready') this.#set({ status: 'error', error: readable(error) });
      return;
    }
    this.settings.set('updates', { checkedAt: Date.now() });
    if (channel !== this.settings.get('updates').channel) return this.#check(); // Changed while asking.
    if (before === 'ready' && (!release || release.version === this.release.version)) return this.#set({});
    // The owner's answer was about one version. Another one needs its own.
    if (release?.version !== this.release?.version) this.approved = this.live.waiting = false;
    this.release = release;
    if (!release) return this.#set({ status: 'current', percent: null });
    this.#set({ status: 'available', percent: null });
    if (this.settings.get('updates').mode === 'automatic' || this.approved) this.#download();
  }

  async #download() {
    if (this.#manual || this.live.status === 'downloading') return;
    const { release } = this;
    const attempt = ++this.attempt;
    this.#set({ status: 'downloading', percent: 0, error: null });
    try {
      await this.driver.download(release, percent => {
        const whole = Math.max(0, Math.min(100, Math.round(percent)));
        if (attempt === this.attempt && whole !== this.live.percent) this.#set({ percent: whole });
      });
      if (attempt !== this.attempt) return this.driver.discard?.();
      this.#set({ status: 'ready', percent: 100 });
    } catch (error) {
      if (attempt !== this.attempt) return;
      this.log(`Update download failed: ${error.stack ?? error}`);
      // The release list can be ahead of the files for a moment. That is "no update yet".
      if (error.code === NOT_YET) {
        this.release = null;
        this.#set({ status: 'current', percent: null });
      } else this.#set({ status: 'error', percent: null, error: readable(error) });
    }
  }

  // The owner's click: download an update that is waiting for an answer, or restart into one that
  // is ready. A restart waits until no bot is working.
  async install() {
    if (!this.driver || !this.release) return;
    if (this.#manual) return this.driver.open(this.release);
    if (['available', 'error'].includes(this.live.status)) {
      this.approved = true;
      this.#download();
    } else if (this.live.status === 'downloading') this.approved = true;
    else if (this.live.status === 'ready') {
      this.approved = true;
      if (this.busy) this.#set({ waiting: true });
      else await this.#restart();
    }
  }

  async #restart() {
    try {
      await this.checkSpace();
    } catch (error) {
      return this.#set({ waiting: false, error: error.message });
    }
    // A bot may have started while the disk was measured.
    if (this.busy) return this.#set({ waiting: true });
    await this.restartApp();
  }

  setBusy(busy) {
    this.busy = busy;
    if (busy || !this.live.waiting) return;
    this.#set({ waiting: false });
    this.#restart();
  }

  // Whether quitting now should install the downloaded update.
  async installsOnQuit() {
    if (this.live.status !== 'ready' || this.settings.get('updates').mode !== 'automatic' && !this.approved) return false;
    try { await this.checkSpace(); } catch (error) { this.log(error.message); return false; }
    return true;
  }
}

function readable(error) {
  const text = `${error.code ?? ''} ${error.cause?.code ?? ''} ${error.message ?? error}`;
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_INTERNET|ERR_NAME|ERR_NETWORK|ERR_CONNECTION|fetch failed|timeout|aborted/i.test(text)) {
    return 'Could not reach GitHub. Check your connection and try again.';
  }
  if (/ENOSPC/.test(text)) return 'There is not enough free disk space to download the update.';
  if (/checksum|sha512|signature|EdDSA/i.test(text)) return 'The update could not be verified and was not installed.';
  return String(error.message ?? error).split('\n')[0].slice(0, 300);
}
