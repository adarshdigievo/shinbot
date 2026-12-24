// Follows one chat: the reply as it is written, and a signal whenever the saved chat changed.
export function applyProgress(previous, event) {
  if (event.append !== undefined) return {...previous, text:(previous?.text || '') + event.append};
  return event;
}

export function liveChat({taskId, onChange, onProgress, source = url => new EventSource(url)}) {
  let stream = null, closed = false, progress = null;
  function open() {
    if (stream || closed || document.hidden) return;
    stream = source(`/api/tasks/${encodeURIComponent(taskId)}/stream`);
    stream.addEventListener('change', () => onChange());
    stream.addEventListener('progress', event => {
      try {progress = applyProgress(progress, JSON.parse(event.data));} catch {return;}
      onProgress(progress);
    });
    stream.onerror = () => {if (stream?.readyState === 2) {stream = null;setTimeout(open, 3000);}};
  }
  function pause() {stream?.close();stream = null;}
  // A browser allows six connections to one server, shared by every tab. Hidden tabs give theirs back.
  const visibility = () => {if (document.hidden) pause(); else {open();onChange();}};
  document.addEventListener('visibilitychange', visibility);
  open();
  return {
    get connected() {return stream?.readyState === 1;},
    close() {closed = true;pause();document.removeEventListener('visibilitychange', visibility);},
  };
}
