// One menu for chat rows, the chat heading and bots. The browser closes it on Escape or an outside press.
// Pressing an open menu's own button closes it first. The click that follows must not open it again.
let pressed = null;
globalThis.document?.addEventListener('pointerdown', event => {pressed = document.querySelector('.menu')?.anchor?.contains(event.target) ? event.target : null;}, true);
globalThis.document?.addEventListener('keydown', () => {pressed = null;}, true);

export function openMenu(anchor, items, {icon, escape, label = 'Options'}) {
  if (pressed && anchor.contains(pressed)) {pressed = null;return null;}
  const menu = document.createElement('div');
  menu.className = 'menu';menu.anchor = anchor;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  menu.popover = 'auto';
  menu.innerHTML = items.filter(Boolean).map((item, index) => item === '-' ? '<hr>'
    : `<button type="button" role="menuitem" tabindex="-1" class="${item.danger ? 'danger' : ''}" data-menu-item="${index}" ${item.disabled ? 'disabled' : ''}>${item.icon ? icon(item.icon) : ''}<span>${escape(item.label)}${item.hint ? `<small>${escape(item.hint)}</small>` : ''}</span></button>`).join('');
  document.body.append(menu);
  const list = items.filter(Boolean), buttons = [...menu.querySelectorAll('button:not(:disabled)')];
  let focusAnchor = true;
  buttons.forEach(button => {
    button.onclick = () => {focusAnchor = false;menu.hidePopover();list[Number(button.dataset.menuItem)].run();};
  });
  menu.addEventListener('keydown', event => {
    const move = {ArrowDown:1, ArrowUp:-1}[event.key];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : move ? (index + move + buttons.length) % buttons.length : -1;
    if (next < 0) {if (event.key === 'Tab') menu.hidePopover();return;}
    event.preventDefault();buttons[next].focus();
  });
  menu.addEventListener('toggle', event => {
    if (event.newState === 'open') return;
    anchor.setAttribute('aria-expanded', 'false');
    const inside = menu.contains(document.activeElement) || document.activeElement === document.body;
    menu.remove();
    if (focusAnchor && inside && anchor.isConnected) anchor.focus({preventScroll:true});
  });
  menu.showPopover();
  anchor.setAttribute('aria-expanded', 'true');
  const at = anchor.getBoundingClientRect(), box = menu.getBoundingClientRect(), gap = 6;
  const below = at.bottom + gap + box.height <= innerHeight - 8;
  menu.style.top = Math.max(8, below ? at.bottom + gap : at.top - gap - box.height) + 'px';
  menu.style.left = Math.min(innerWidth - box.width - 8, Math.max(8, at.right - box.width)) + 'px';
  buttons[0]?.focus({preventScroll:true});
  return menu;
}
