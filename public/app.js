const $ = id => document.getElementById(id);
const NAMES = { top: 'Oberteile', outer: 'Jacken', bottom: 'Hosen & Röcke', dress: 'Kleider', shoes: 'Schuhe', hat: 'Mützen', accessory: 'Accessoires' };
const STEPS = { queued: 'Wartet …', cutout: 'Freistellen …', analyze: 'Wird erkannt …', texture: 'Gleich fertig …' };
const CHECK = 'check';
const IDEAS = ['Büro', 'Wochenende', 'Abends ausgehen', 'Regen, 8 °C', 'Sommerhitze'];
let state = { items: [], outfits: [] }, loaded = false, filter = '', current = null, view = 'cutout', stage, worn = {};

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const image = (item, kind = 'cutout') => `api/items/${item.id}/${kind}?v=${item.updated}`;
const byId = id => state.items.find(i => i.id === id);
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const needsCheck = item => item.status === 'error' || (item.status === 'ready' && item.warning);
const nameOf = item => item.status === 'processing' ? STEPS[item.step] ?? '…' : item.name;

// A short message above the navigation, in the top layer so that open dialogs do not cover it.
let hideNotice;
function notice(message, action) {
  const box = $('notice'), [text, button] = box.children;
  const hide = () => { box.classList.remove('show'); if (box.matches('[popover]') && box.hidePopover) box.hidePopover(); };
  clearTimeout(hideNotice);
  hide();
  text.textContent = message.message ?? message;
  button.hidden = !action;
  if (action) { button.textContent = action.label; button.onclick = () => { hide(); action.run(); }; }
  box.classList.add('show');
  box.showPopover?.();
  hideNotice = setTimeout(hide, 7000);
}

// Replaces prompt() and confirm(): resolves to the text (or true), or null when cancelled.
function question({ title, text = '', value, ok, danger = false }) {
  const dialog = $('question'), input = $('question-input'), asksText = value !== undefined;
  $('question-title').textContent = title;
  $('question-text').textContent = text; $('question-text').hidden = !text;
  input.hidden = !asksText; input.value = value ?? '';
  $('question-ok').textContent = ok; $('question-ok').className = danger ? 'danger' : 'primary';
  dialog.returnValue = '';
  dialog.showModal();
  if (asksText) input.select();
  return new Promise(done => { dialog.onclose = () => done(dialog.returnValue !== 'ok' ? null : asksText ? input.value.trim() : true); });
}
$('question-cancel').onclick = () => $('question').close('');

async function api(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`api/${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) })
    .catch(() => { throw Object.assign(new Error('Keine Verbindung.'), { offline: true }); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'Das hat nicht geklappt.'), { status: response.status });
  return data;
}

// Loads the wardrobe and keeps polling while something is processed. Never throws: a lost
// connection is shown and retried, so it cannot be mistaken for a failed save or upload.
let timer, turn = 0, misses = 0;
async function refresh() {
  clearTimeout(timer);
  const mine = ++turn;
  let next;
  try { next = await api('state'); } catch {}
  if (mine !== turn) return;
  misses = next ? 0 : misses + 1;
  if (next) { state = next; loaded = true; }
  $('boot').hidden = loaded; $('app').hidden = !loaded;
  if (!loaded) { $('boot-text').textContent = 'Keine Verbindung zu deinem Schrank.'; $('boot-retry').hidden = false; return; }
  render();
  if (misses || state.items.some(i => i.status === 'processing')) timer = setTimeout(refresh, Math.min(30000, 2500 * 2 ** misses));
}
$('boot-retry').onclick = () => refresh().then(dress);
document.addEventListener('visibilitychange', () => { if (!document.hidden && loaded) refresh(); });

// Updates a list in place: unchanged entries keep their element, so images do not flicker and focus stays.
function sync(parent, entries) {
  const old = parent.nodes ?? new Map();
  parent.nodes = new Map();
  entries.forEach(({ key, version, make }, index) => {
    const known = old.get(key);
    const node = known?.version === version ? known.node : make();
    if (known && known.node !== node) {
      const focused = known.node === document.activeElement;
      known.node.replaceWith(node);
      if (focused) node.focus({ preventScroll: true });
    }
    old.delete(key);
    parent.nodes.set(key, { version, node });
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
  for (const { node } of old.values()) node.remove();
}

const previews = new Map(); // Small local pictures of what was just uploaded.
function tile(item, onclick) {
  const waiting = item.status === 'processing', source = item.status === 'ready' ? image(item, 'thumb') : previews.get(item.id) ?? image(item, 'photo');
  const node = el('button', { type: 'button', className: `tile${waiting ? ' wait' : ''}`, onclick },
    el('span', { className: 'picture' }, el('img', { src: source, alt: '', loading: 'lazy' })), el('span', { className: 'name', textContent: nameOf(item) }));
  if (needsCheck(item)) node.append(el('span', { className: 'badge', textContent: '!', role: 'img', ariaLabel: 'Bitte prüfen' }));
  return node;
}
const tiles = (parent, items, onclick) => sync(parent, items.map(item => ({
  key: item.id, version: [item.status, item.step, item.updated, item.name, item.warning].join('|'), make: () => tile(item, () => onclick(item.id))
})));
const chip = (label, on, onclick, className = '') => {
  const node = el('button', { type: 'button', textContent: label, className: `${className}${on ? ' on' : ''}`, onclick });
  node.setAttribute('aria-pressed', on);
  return node;
};
const chips = (parent, list) => sync(parent, list.map(c => ({ key: c.key, version: `${c.label}|${c.on}|${c.title ?? ''}`, make: () => {
  const node = chip(c.label, c.on, c.run, c.className);
  if (c.title) node.ariaLabel = c.title;
  return node;
} })));

function visible() {
  const words = $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  return state.items.filter(i => {
    if (filter === CHECK ? !needsCheck(i) : filter && (i.category !== filter || i.status === 'processing')) return false;
    const text = [i.name, i.subcategory, i.colors, i.pattern, i.material, i.tags].flat().join(' ').toLowerCase();
    return words.every(w => text.includes(w));
  });
}

function render() {
  for (const [id, url] of previews) if (!byId(id) || byId(id).status === 'ready') { URL.revokeObjectURL(url); previews.delete(id); }
  renderCloset();
  renderSlots();
  renderSuggestions();
  renderSaved();
  if (current && $('detail').open) showDetail();
}

function renderCloset() {
  // New pieces arrive above the ones being looked at: keep those where they are on the screen.
  const top = $('browse').offsetHeight, anchor = $('closet').hidden || $('items').getBoundingClientRect().top >= top ? null
    : [...$('items').children].find(n => n.getBoundingClientRect().bottom > top);
  const before = anchor?.getBoundingClientRect().top;
  const { items } = state, empty = !items.length, check = items.filter(needsCheck).length;
  const present = Object.keys(NAMES).filter(c => items.some(i => i.category === c && i.status !== 'processing'));
  if (filter === CHECK ? !check : !present.includes(filter)) filter = '';
  $('welcome').hidden = !empty || uploading;
  $('browse').hidden = empty;
  if (items.length < 10) $('search').value = '';
  $('search').hidden = items.length < 10;
  $('review').hidden = filter !== CHECK;
  const pick = key => () => { filter = key; renderCloset(); $('filters').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); if (scrollY > $('browse').offsetTop) scrollTo(0, $('review').hidden ? $('items').offsetTop - $('browse').offsetHeight : $('review').offsetTop - $('browse').offsetHeight); };
  chips($('filters'), [{ key: '', label: `Alle (${items.length})` }, ...(check ? [{ key: CHECK, label: `Prüfen (${check})`, className: 'warn' }] : []),
    ...present.map(key => ({ key, label: NAMES[key] }))].map(c => ({ ...c, on: c.key === filter, run: pick(c.key) })));
  const shown = visible();
  tiles($('items'), shown, open);
  $('nothing').hidden = empty || shown.length > 0;
  renderJobs();
  if (anchor?.isConnected) { const moved = anchor.getBoundingClientRect().top - before; if (Math.abs(moved) > 1) scrollBy(0, moved); }
}
$('search').oninput = () => { renderCloset(); if (scrollY > $('browse').offsetTop) scrollTo(0, $('browse').offsetTop); };
$('redo-all').onclick = async () => {
  const items = state.items.filter(needsCheck);
  $('redo-all').disabled = true;
  try { for (const item of items) await api(`items/${item.id}/process`, {}); } catch (e) { notice(e); }
  $('redo-all').disabled = false;
  await refresh();
};

// Upload, downscaled in the browser (this also converts HEIC where the browser can read it).
const jpeg = (source, width, height, size, quality) => {
  const scale = Math.min(1, size / Math.max(width, height));
  const canvas = el('canvas', { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return { canvas, blob: () => new Promise(done => canvas.toBlob(done, 'image/jpeg', quality)) };
};
async function downscale(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    .catch(() => { throw Object.assign(new Error('Dieses Bildformat kann ich nicht lesen.'), { final: true }); });
  const large = jpeg(bitmap, bitmap.width, bitmap.height, 1600, .9).canvas;
  bitmap.close(); // Many full-size photos at once would use up a phone's memory.
  return { data: large.toDataURL('image/jpeg', .9).split(',')[1], preview: await jpeg(large, large.width, large.height, 240, .8).blob() };
}
// Bulk upload: one after another; photos that fail are listed and can be sent again.
let pending = [], failed = [], uploading = false, sent = 0;
const batch = new Set(); // Pieces processed since the list was last idle, for the progress bar.
async function send(file) {
  const { data, preview } = await downscale(file);
  const item = await api('items', { image: data }).catch(async e => {
    if (!e.offline) throw e;
    await new Promise(done => setTimeout(done, 2000)); // A short gap in the connection.
    return api('items', { image: data });
  });
  if (preview) previews.set(item.id, URL.createObjectURL(preview));
}
async function upload() {
  if (uploading || !pending.length) return;
  uploading = true; filter = ''; $('search').value = '';
  const awake = await navigator.wakeLock?.request('screen').catch(() => null);
  while (pending.length) {
    const file = pending.shift();
    sent++;
    renderCloset();
    try { await send(file); } catch (e) {
      failed.push({ file, reason: e.message, final: e.final || e.status === 400, offline: e.offline });
      // A limit or a lost connection applies to every further photo as well.
      if (e.offline || [409, 429, 507].includes(e.status)) failed.push(...pending.splice(0).map(f => ({ file: f, reason: e.message, offline: e.offline })));
      continue;
    }
    await refresh();
  }
  uploading = false; sent = 0;
  awake?.release();
  renderCloset();
}
function retry(which = f => !f.final) {
  pending.push(...failed.filter(which).map(f => f.file));
  failed = failed.filter(f => !which(f));
  upload();
}
addEventListener('online', () => { if (failed.some(f => f.offline)) retry(f => f.offline); });
for (const id of ['add', 'camera']) $(id).onchange = () => { pending.push(...$(id).files); $(id).value = ''; upload(); renderCloset(); };
addEventListener('beforeunload', e => { if (uploading) e.preventDefault(); });

function renderJobs() {
  for (const item of state.items) if (item.status === 'processing') batch.add(item.id);
  for (const id of batch) if (!byId(id)) batch.delete(id);
  const busy = state.items.filter(i => i.status === 'processing').length, done = batch.size - busy;
  if (!busy && !uploading && batch.size) {
    const check = [...batch].filter(id => needsCheck(byId(id))).length;
    batch.clear();
    notice(check ? `${count(check, 'Teil braucht', 'Teile brauchen')} deine Hilfe.` : `Fertig: ${count(done, 'Teil ist', 'Teile sind')} im Schrank.`,
      check ? { label: 'Ansehen', run: () => { filter = CHECK; go('closet'); renderCloset(); scrollTo(0, 0); } } : undefined);
  }
  const box = $('jobs'), total = sent + pending.length;
  box.hidden = !uploading && !busy && !failed.length && !misses;
  const version = [uploading, sent, total, busy, done, failed.length, misses > 0].join();
  if (box.dataset.version === version) return;
  box.dataset.version = version;
  const bar = (value, max, label) => el('progress', { value, max, ariaLabel: label });
  const parts = [];
  if (misses) parts.push(el('p', { textContent: 'Keine Verbindung. Ich versuche es weiter …' }));
  if (uploading) parts.push(el('p', { textContent: `Foto ${sent} von ${total} wird hochgeladen …` }), bar(sent - 1, total, 'Hochladen'),
    el('p', { className: 'hint', textContent: 'Lass die Seite so lange offen.' }));
  else if (busy) parts.push(el('p', { textContent: `${done} von ${batch.size} ${batch.size === 1 ? 'Teil' : 'Teilen'} fertig` }), bar(done, batch.size, 'Verarbeiten'),
    el('p', { className: 'hint', textContent: 'Das läuft auf dem Server weiter, auch wenn du die Seite schließt.' }));
  if (failed.length && !uploading) parts.push(failedList());
  box.replaceChildren(...parts);
}
function failedList() {
  const again = failed.filter(f => !f.final).length;
  const rows = failed.slice(0, 5).map(({ file, reason }) => {
    const url = URL.createObjectURL(file), free = () => URL.revokeObjectURL(url);
    const picture = el('img', { src: url, alt: '', onload: free, onerror: () => { free(); picture.remove(); } });
    return el('li', {}, picture, el('span', { textContent: `${file.name}: ${reason}` }));
  });
  if (failed.length > 5) rows.push(el('li', { textContent: `… und ${failed.length - 5} weitere` }));
  return el('div', { className: 'failed' }, el('p', { role: 'alert', textContent: `${count(failed.length, 'Foto wurde', 'Fotos wurden')} nicht hochgeladen` }), el('ul', {}, ...rows),
    el('div', { className: 'actions' }, ...(again ? [el('button', { className: 'primary', textContent: 'Erneut versuchen', onclick: () => retry() })] : []),
      el('button', { textContent: 'Verwerfen', onclick: () => { failed = []; renderCloset(); } })));
}

// Detail dialog. Changes are saved on leaving it, whichever way that happens.
const form = $('edit'), controls = [...form.querySelectorAll('[name]')];
let order = [], filled = {};
function open(id) {
  if (!byId(id)) return;
  order = $('closet').hidden ? [id] : visible().map(i => i.id);
  turnTo(id);
  $('detail').showModal();
}
function turnTo(id) { current = id; view = 'cutout'; form.dataset.version = ''; showDetail(); form.querySelector('.scroll').scrollTop = 0; }
function showDetail() {
  const item = byId(current);
  if (!item) return $('detail').close();
  const ready = item.status === 'ready', at = order.indexOf(item.id);
  $('position').textContent = order.length > 1 ? `${at + 1} von ${order.length}` : 'Teil bearbeiten';
  for (const [id, step] of [['previous', -1], ['next', 1]]) { $(id).disabled = !order[at + step]; $(id).style.visibility = order.length > 1 ? '' : 'hidden'; }
  chips($('detail').querySelector('.views'), ready ? [['cutout', 'Freigestellt'], ['photo', 'Foto']].map(([key, label]) => ({ key, label, on: key === view, run: () => { view = key; showDetail(); } })) : []);
  const source = image(item, ready ? view : 'photo');
  if ($('picture').getAttribute('src') !== source) $('picture').src = source;
  $('picture').alt = item.name;
  $('detail-status').textContent = item.status === 'processing' ? `${nameOf(item)} Danach kannst du die Angaben ändern.` : item.error ?? item.warning ?? '';
  $('texture').hidden = !ready;
  $('texture').href = image(item, 'texture'); $('texture').download = `${item.name}-textur.png`;
  for (const control of [...controls, $('redo')]) control.disabled = item.status === 'processing';
  // Do not overwrite what is being typed while the list polls.
  if (form.dataset.version !== `${item.id}:${item.updated}`) {
    form.dataset.version = `${item.id}:${item.updated}`;
    for (const control of controls) { control.value = [item[control.name] ?? ''].flat().join(', '); filled[control.name] = control.value; }
  }
  $('wear').disabled = !ready;
  showFields();
}
function showFields() {
  const category = form.category.value;
  form.sleeve.parentElement.hidden = !['top', 'outer', 'dress'].includes(category);
  form.length.parentElement.hidden = !['bottom', 'dress'].includes(category);
}
form.category.append(...Object.entries(NAMES).map(([value, textContent]) => el('option', { value, textContent })));
form.category.onchange = showFields;
async function save() {
  const id = current, changes = Object.fromEntries(controls.filter(c => !c.disabled && c.value !== filled[c.name]).map(c => [c.name, c.value]));
  if (!id || !Object.keys(changes).length) return true;
  const previous = filled;
  filled = { ...filled, ...changes }; // Leaving twice must not send it twice.
  try { await api(`items/${id}`, changes, 'PATCH'); } catch (e) {
    filled = previous;
    notice(`Nicht gespeichert: ${e.message}`);
    if (current === id && !$('detail').open) $('detail').showModal(); // What was typed is still in the form.
    return false;
  }
  await refresh();
  return true;
}
const step = by => async () => { const to = order[order.indexOf(current) + by]; if (await save() && to) turnTo(to); };
$('previous').onclick = step(-1);
$('next').onclick = step(1);
form.onsubmit = e => { e.preventDefault(); $('detail').close(); };
$('detail').onclose = save;
$('detail').onclick = e => { if (e.target === $('detail')) $('detail').close(); };
$('redo').onclick = async () => {
  const id = current;
  if (!needsCheck(byId(id)) && !await question({ title: 'Neu verarbeiten?', text: 'Name und Angaben werden neu erkannt und dabei überschrieben.', ok: 'Neu verarbeiten' })) return;
  try { await api(`items/${id}/process`, {}); await refresh(); } catch (e) { notice(e); }
};
$('remove').onclick = async () => {
  const id = current, used = state.outfits.filter(o => o.items.includes(id)).length;
  if (!await question({ title: `„${byId(id).name}“ löschen?`, text: `Das lässt sich nicht rückgängig machen.${used ? ` Das Teil verschwindet auch aus ${count(used, 'Outfit', 'Outfits')}.` : ''}`, ok: 'Löschen', danger: true })) return;
  try { await api(`items/${id}`, undefined, 'DELETE'); current = null; $('detail').close(); await refresh(); } catch (e) { notice(e); }
};
$('wear').onclick = async () => {
  const id = current;
  if (!await save()) return;
  $('detail').close(); putOn(byId(id)); slot = byId(id).category; go('fitting');
};

// Fitting room. One piece per category, any number of accessories (the figure cannot show those).
let slot = '', dressed = null, explained = false;
const place = item => item.category === 'accessory' ? item.id : item.category;
function putOn(item) {
  if (item.category === 'dress') { delete worn.top; delete worn.bottom; }
  if (item.category === 'top' || item.category === 'bottom') delete worn.dress;
  worn[place(item)] = item.id;
}
const ORDER = Object.keys(NAMES);
const wornItems = () => state.items.filter(i => i.status === 'ready' && worn[place(i)] === i.id).sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category));
async function dress() {
  if ($('fitting').hidden) return;
  const items = wornItems().filter(i => i.category !== 'accessory'), key = items.map(i => `${i.id}:${i.updated}`).join();
  if (key === dressed) return;
  dressed = key;
  const slow = setTimeout(() => { $('stage-status').hidden = false; }, stage ? 400 : 0);
  try {
    if (!stage) {
      const { createStage } = await import('./mannequin.js');
      stage ??= createStage($('stage'), i => image(i, 'texture'));
    }
    $('stage-status').textContent = 'Wird angezogen …';
    await stage.dress(items);
    $('export').hidden = !items.length;
  } catch (e) { dressed = null; console.error(e); notice('Die 3D-Ansicht konnte nicht geladen werden.', { label: 'Nochmal', run: dress }); }
  clearTimeout(slow);
  if (key === dressed || dressed === null) $('stage-status').hidden = true;
}
function renderSlots() {
  const ready = state.items.filter(i => i.status === 'ready'), on = wornItems();
  const present = Object.keys(NAMES).filter(c => ready.some(i => i.category === c));
  if (!present.includes(slot)) slot = present[0] ?? '';
  $('rack-empty').hidden = ready.length > 0;
  $('slots').hidden = $('rack').hidden = $('undress').parentElement.hidden = !ready.length;
  chips($('slots'), present.map(c => {
    const used = on.some(i => i.category === c);
    return { key: c, label: `${used ? '✓ ' : ''}${NAMES[c]}`, title: used ? `${NAMES[c]}, angezogen` : '', on: c === slot, run: () => { slot = c; renderSlots(); $('rack').scrollLeft = 0; showWorn(); } };
  }));
  tiles($('rack'), ready.filter(i => i.category === slot), id => {
    const item = byId(id);
    if (worn[place(item)] === id) delete worn[place(item)]; else putOn(item);
    if (item.category === 'accessory' && worn[id] && !explained) explained = !notice('Gehört jetzt zum Outfit. Die Figur kann Accessoires nicht zeigen.');
    renderSlots(); dress();
  });
  for (const [id, { node }] of $('rack').nodes) { const is = on.some(i => i.id === id); node.classList.toggle('on', is); node.setAttribute('aria-pressed', is); }
  $('undress').disabled = $('save-outfit').disabled = !on.length;
}
function showWorn() { for (const id of ['slots', 'rack']) $(id).querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
$('undress').onclick = () => { worn = {}; renderSlots(); dress(); };
$('save-outfit').onclick = async () => {
  const items = wornItems().map(i => i.id);
  const title = await question({ title: 'Wie soll das Outfit heißen?', value: `Outfit ${state.outfits.length + 1}`, ok: 'Speichern' });
  if (title === null) return;
  try { await api('outfits', { title, items }); await refresh(); notice('Outfit gespeichert.', { label: 'Ansehen', run: () => { go('outfits'); $('saved').scrollIntoView({ block: 'center' }); } }); } catch (e) { notice(e); }
};
$('export').onclick = async () => {
  try {
    const url = URL.createObjectURL(await stage.exportGlb());
    el('a', { href: url, download: 'outfit.glb' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { notice(e); }
};

// Outfits. Suggestions survive a reload: phones drop background pages, and asking again takes long.
let suggested = [];
try { suggested = JSON.parse(sessionStorage.suggested ?? '[]'); } catch {}
const same = (a, b) => a.title === b.title && a.items.join() === b.items.join();
function card(outfit, ...buttons) {
  const strip = el('div', { className: 'strip' }), items = outfit.items.map(byId).filter(Boolean);
  tiles(strip, items, open);
  items.forEach((item, i) => { strip.children[i].ariaLabel = item.name; });
  const wear = el('button', { textContent: 'Anprobieren', disabled: !items.some(i => i.status === 'ready'), onclick: () => { worn = {}; items.forEach(putOn); slot = items[0].category; renderSlots(); go('fitting'); } });
  return el('article', { className: 'outfit' }, el('h3', { textContent: outfit.title }), ...(outfit.reason ? [el('p', { textContent: outfit.reason })] : []),
    strip, el('div', { className: 'actions' }, wear, ...buttons));
}
const versionOf = outfit => outfit.items.map(id => { const i = byId(id); return i && `${i.id}${i.status}${i.step}${i.updated}`; }).join();
function renderSuggestions() {
  sync($('suggestions'), suggested.filter(o => o.items.some(byId)).map((o, index) => {
    const saved = state.outfits.some(s => same(s, o));
    return { key: index, version: `${o.title}|${o.reason}|${versionOf(o)}|${saved}`, make: () => {
      const button = el('button', { textContent: saved ? 'Gespeichert ✓' : 'Speichern', disabled: saved, onclick: async () => {
        button.disabled = true;
        try { await api('outfits', o); await refresh(); } catch (e) { button.disabled = false; notice(e); }
      } });
      return card(o, button);
    } };
  }));
  const few = state.items.filter(i => i.status === 'ready').length < 2;
  $('suggest').disabled = few || thinking; $('suggest-hint').hidden = !few;
}
function renderSaved() {
  $('saved-empty').hidden = state.outfits.length > 0;
  sync($('saved'), state.outfits.map(o => ({ key: o.id, version: versionOf(o), make: () => card(o, el('button', {
    textContent: 'Löschen', className: 'danger', onclick: async () => {
      if (!await question({ title: `„${o.title}“ löschen?`, text: 'Die Kleidungsstücke bleiben im Schrank.', ok: 'Löschen', danger: true })) return;
      try { await api(`outfits/${o.id}`, undefined, 'DELETE'); await refresh(); } catch (e) { notice(e); }
    }
  })) })));
}
let thinking = false;
$('ideas').append(...IDEAS.map(idea => el('button', { type: 'button', textContent: idea, onclick: () => {
  const wish = $('wish').value.trim();
  if (!wish.includes(idea)) $('wish').value = (wish ? `${wish}, ${idea}` : idea).slice(0, 300);
} })));
$('ask').onsubmit = async e => {
  e.preventDefault();
  if (thinking || $('suggest').disabled) return;
  const think = on => { thinking = on; $('thinking').hidden = !on; $('suggestions').classList.toggle('busy', on); renderSuggestions(); };
  $('wish').blur(); // Closes the keyboard, which would cover the answer.
  think(true);
  try {
    suggested = (await api('suggest', { wish: $('wish').value })).outfits;
    try { sessionStorage.suggested = JSON.stringify(suggested); } catch {}
    if ($('outfits').hidden) notice('Deine Vorschläge sind da.', { label: 'Ansehen', run: () => go('outfits') });
  } catch (error) { notice(error); }
  think(false);
};

// The tab is part of the address, so the phone's back button and a reload do what people expect.
const TABS = { closet: '#/schrank', fitting: '#/anprobe', outfits: '#/outfits' }, positions = {};
const tabNow = () => Object.keys(TABS).find(t => TABS[t] === location.hash) ?? 'closet';
history.scrollRestoration = 'manual';
function show() {
  const tab = tabNow(), last = document.body.dataset.tab;
  if (tab === last) return;
  if (last) positions[last] = scrollY;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  document.body.dataset.tab = tab;
  for (const section of document.querySelectorAll('.tab')) section.hidden = section.id !== tab;
  for (const button of document.querySelectorAll('nav button')) if (button.dataset.go === tab) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  scrollTo(0, positions[tab] ?? 0);
  if (tab === 'fitting') { renderSlots(); showWorn(); if (loaded) dress(); }
}
function go(tab) {
  if (tab === tabNow()) return scrollTo({ top: 0, behavior: 'smooth' });
  history.pushState(null, '', TABS[tab]);
  show();
}
for (const button of document.querySelectorAll('[data-go]')) button.onclick = () => go(button.dataset.go);
addEventListener('popstate', show);
show();
if (navigator.cookieEnabled) refresh().then(dress);
else $('boot-text').textContent = 'Bitte erlaube Cookies für diese Seite. Ohne sie findet der Schrank deine Kleidung nicht wieder.';
