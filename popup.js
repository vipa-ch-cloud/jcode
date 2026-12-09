// Holographic popups: dropdowns and a file browser drawn by the interface itself.
let popup = null; // { box, anchor }

function closePopup() {
  if (!popup) return;
  popup.box.remove();
  popup = null;
  shape();
}

// opens under or over the anchor, wherever there is more room
function place() {
  const { box, anchor } = popup;
  const r = anchor.getBoundingClientRect(), gap = 8, below = innerHeight - r.bottom - 2 * gap, above = r.top - 2 * gap;
  const width = Math.min(Math.max(r.width, 340), innerWidth - 2 * gap), down = below >= 320 || below >= above;
  Object.assign(box.style, {
    width: width + 'px', maxHeight: Math.min(420, down ? below : above) + 'px',
    left: Math.max(gap, Math.min(r.left, innerWidth - width - gap)) + 'px',
    top: down ? r.bottom + gap + 'px' : 'auto', bottom: down ? 'auto' : innerHeight - r.top + gap + 'px',
  });
  shape();
  repose();
}

// fill(box) draws the content and may be called again by calling the returned redraw
function openPopup(anchor, fill) {
  if (popup?.anchor === anchor) return closePopup();
  closePopup();
  const box = el('div', 'popup');
  // a hologram of its own: turned like the panel it came from, floating a little closer
  box.panel = anchor.closest('.card')?.id || 'chat';
  box.dataset.panel = box.panel;
  box.dataset.depth = 16;
  box.addEventListener('animationend', (e) => { if (e.target === box && e.animationName === 'unfold') { shape(); repose(); } });
  document.body.append(box);
  popup = { box, anchor };
  const redraw = async () => {
    if (popup?.box !== box) return;
    await fill(box, redraw);
    if (popup?.box === box) place();
  };
  redraw();
}

document.addEventListener('mousedown', (e) => {
  // a row that redraws its popup is already detached by now; contains() on the path still sees it
  if (popup && !e.composedPath().some((n) => n === popup.box || n === popup.anchor)) closePopup();
});
addEventListener('blur', () => closePopup()); // a click outside the window shape goes to another app

const button = (cls, text, onclick) => {
  const b = el('button', cls, text);
  b.type = 'button';
  b.onclick = onclick;
  return b;
};

// two clicks, no dialog
function armed(cls, title, run) {
  const b = button(cls, '✕', (e) => {
    e.stopPropagation();
    if (b.textContent === '✕') { b.textContent = 'удалить?'; setTimeout(() => { b.textContent = '✕'; }, 3000); } else run();
  });
  b.title = title;
  return b;
}

// Replaces a native <select>, which stays as the data source: value, options and 'change' work as before.
// opts: search, remove(value), footer(redraw)
function holoSelect(sel, opts = {}) {
  const trigger = button('holo', '');
  trigger.title = sel.title;
  sel.after(trigger);
  sel.classList.add('hidden');
  const label = () => { trigger.textContent = sel.options[sel.selectedIndex]?.text || '—'; };
  const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(sel, 'value', { get: () => native.get.call(sel), set: (v) => { native.set.call(sel, v); label(); } });
  new MutationObserver(label).observe(sel, { childList: true, subtree: true });
  label();
  let query = '';
  const fill = (box, redraw) => {
    const list = el('div', 'items'), search = el('input');
    const draw = () => {
      const rows = [];
      const row = (o) => {
        if (query && !o.text.toLowerCase().includes(query)) return null;
        const line = el('div', 'item' + (o.value === sel.value ? ' active' : ''));
        line.append(button('pick', o.text, () => { closePopup(); sel.value = o.value; sel.dispatchEvent(new Event('change')); }));
        if (opts.remove && o.value) line.append(armed('x', 'Удалить', async () => { await opts.remove(o.value); redraw(); }));
        return line;
      };
      for (const node of sel.children) {
        if (node.tagName !== 'OPTGROUP') { rows.push(row(node)); continue; }
        const group = [...node.children].map(row).filter(Boolean);
        if (group.length) rows.push(el('h4', '', node.label), ...group);
      }
      list.replaceChildren(...rows.filter(Boolean));
    };
    const at = box.querySelector('.items')?.scrollTop || 0;
    search.placeholder = 'Поиск';
    search.value = query;
    search.oninput = () => { query = search.value.toLowerCase(); draw(); };
    draw();
    box.replaceChildren(...[opts.search && search, list, opts.footer?.(redraw)].filter(Boolean));
    list.scrollTop = at;
    if (opts.search) setTimeout(() => search.focus());
  };
  trigger.onclick = () => { query = ''; openPopup(trigger, fill); };
  trigger.open = trigger.onclick;
  return trigger;
}

// dirsOnly: choose a folder; otherwise files are toggled with pick(path)
function browse(anchor, { start, dirsOnly, pick }) {
  let dir = start, hidden = false;
  const chosen = new Set();
  openPopup(anchor, async (box, redraw) => {
    const r = await jcode.ls(dir);
    dir = r.dir;
    const short = (p) => p.startsWith(r.home) ? '~' + p.slice(r.home.length) : p;
    const go = (to) => { dir = to; redraw(); };
    const head = el('div', 'item');
    head.append(button('', '↑', () => go(r.parent)), button('', '~', () => go(r.home)), el('span', 'path', short(r.dir)),
      button('chip' + (hidden ? ' on' : ''), '.*', () => { hidden = !hidden; redraw(); }));
    const list = el('div', 'items');
    list.append(...r.list.filter((e) => (hidden || !e.name.startsWith('.')) && (e.dir || !dirsOnly)).slice(0, 300).map((e) => {
      const line = el('div', 'item' + (chosen.has(e.path) ? ' active' : ''));
      line.append(button('pick', (e.dir ? '▸ ' : '  ') + e.name, () => {
        if (e.dir) return go(e.path);
        chosen.add(e.path);
        pick(e.path);
        redraw();
      }));
      return line;
    }));
    const foot = dirsOnly ? button('wide', 'Выбрать эту папку', () => { closePopup(); pick(r.dir); }) : button('wide', 'Готово', closePopup);
    box.replaceChildren(head, list, foot);
  });
}
