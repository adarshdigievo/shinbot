// Files attached to a message before it is sent: chosen, dropped or pasted.
const limit = 10, bytes = 10_000_000;
// An upload can end after the owner opened another screen and came back, which makes a new message box.
let redraw = () => {};

export function fileSize(size) {
  return size >= 1_000_000 ? `${(size / 1_000_000).toFixed(1)} MB` : size >= 1000 ? `${Math.ceil(size / 1000)} KB` : `${size} B`;
}

export function uploadChips(files, {escape, icon, removable = false}) {
  return files.map(file => {
    const safe = /^\/api\/uploads\/[a-f0-9]{32}$/.test(file.url || '');
    const body = `${file.preview && safe ? `<img src="${escape(file.url)}" alt="" loading="lazy">` : icon(file.busy ? 'loader-circle' : 'file-text')}<span><strong>${escape(file.name)}</strong><small>${file.error ? escape(file.error) : file.busy ? 'Uploading…' : fileSize(Number(file.size) || 0)}</small></span>`;
    return removable ? `<li class="file-chip ${file.error ? 'failed' : ''}">${body}<button type="button" class="quiet icon-button" data-remove-file="${escape(file.key)}" aria-label="Remove ${escape(file.name)}">${icon('x')}</button></li>`
      : safe ? `<li><a class="file-chip" href="${escape(file.url)}" target="_blank" rel="noopener" title="Open ${escape(file.name)}">${body}</a></li>` : '';
  }).join('');
}

export function composerFiles({form, key, store, api, escape, icon, toast, changed}) {
  const list = form.querySelector('[data-files]'), input = form.querySelector('input[type=file]'), zone = form.closest('#page') || form;
  const files = () => store[key()] ??= [];
  function draw() {
    list.innerHTML = uploadChips(files(), {escape, icon, removable:true});
    list.hidden = !files().length;
    list.querySelectorAll('[data-remove-file]').forEach(button => button.onclick = () => {
      const all = files(), index = all.findIndex(file => file.key === button.dataset.removeFile);
      const [file] = all.splice(index, 1);
      if (file?.id) api('/api/uploads/' + file.id, 'DELETE').catch(() => {});
      draw();form.querySelector('textarea').focus();
    });
    changed?.();
  }
  async function add(chosen) {
    const all = files();
    for (const source of chosen) {
      if (all.filter(file => !file.error).length >= limit) {toast(`Attach up to ${limit} files to one message.`, true);break;}
      const file = {key:crypto.randomUUID(), name:source.name || 'Pasted image.png', size:source.size, busy:true};
      if (source.size > bytes) {toast(`${file.name} is larger than 10 MB.`, true);continue;}
      all.push(file);draw();
      try {
        const response = await fetch('/api/uploads?name=' + encodeURIComponent(file.name.slice(-180)), {method:'POST', body:source, headers:{'Content-Type':'application/octet-stream', 'X-Shinbot-CSRF':'1'}});
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Upload failed.');
        Object.assign(file, data, {busy:false});
      } catch (error) {Object.assign(file, {busy:false, error:error.message});}
      redraw();
    }
  }
  form.querySelector('[data-attach]').onclick = () => input.click();
  input.onchange = () => {add([...input.files]);input.value = '';};
  form.querySelector('textarea').addEventListener('paste', event => {
    const pasted = [...(event.clipboardData?.files || [])];
    if (pasted.length) {event.preventDefault();add(pasted);}
  });
  const dragging = event => [...(event.dataTransfer?.types || [])].includes('Files');
  zone.ondragover = event => {if (dragging(event)) {event.preventDefault();form.classList.add('dropping');}};
  zone.ondragleave = event => {if (!zone.contains(event.relatedTarget)) form.classList.remove('dropping');};
  zone.ondrop = event => {if (!dragging(event)) return;event.preventDefault();form.classList.remove('dropping');add([...event.dataTransfer.files]);};
  redraw = () => {if (form.isConnected) draw();};
  draw();
  return {
    get busy() {return files().some(file => file.busy);},
    ids:() => files().filter(file => file.id).map(file => file.id),
    clear(sent = key()) {delete store[sent];redraw();},
  };
}
