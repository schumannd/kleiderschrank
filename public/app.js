const $ = id => document.getElementById(id);
const NAMES = { top: 'Oberteile', outer: 'Jacken', bottom: 'Hosen & Röcke', dress: 'Kleider', shoes: 'Schuhe', hat: 'Mützen', accessory: 'Accessoires' };
const WEARABLE = ['top', 'outer', 'bottom', 'dress', 'shoes', 'hat'];
const STEPS = { queued: 'Wartet …', cutout: 'Stelle frei …', analyze: 'Analysiere …', texture: 'Textur …' };
let state = { items: [], outfits: [] }, filter = '', current = null, view = 'cutout', timer, stage, worn = {};

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const image = (item, kind = 'cutout') => `api/items/${item.id}/${kind}?v=${item.updated}`;
const byId = id => state.items.find(i => i.id === id);

function notice(message = '') { $('notice').textContent = message?.message ?? message; $('notice').hidden = !message; if (message) setTimeout(() => { $('notice').hidden = true; }, 6000); }

async function api(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(`api/${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) gate();
  if (!response.ok) throw new Error(data.error || 'Verbindung fehlgeschlagen.');
  return data;
}

// Sign-in uses the passkey endpoints of the host site.
function gate() {
  $('gate').hidden = false; $('app').hidden = true;
  if (!window.SimpleWebAuthnBrowser) document.head.append(el('script', { src: '/vendor/index.umd.min.js' }));
}
async function host(path, body) {
  const response = await fetch(`/api/auth/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Anmeldung fehlgeschlagen.');
  return data;
}
$('unlock').onclick = async () => {
  try {
    const optionsJSON = await host('login/options', {});
    await host('login/verify', await window.SimpleWebAuthnBrowser.startAuthentication({ optionsJSON }));
    await refresh();
  } catch (e) { notice(e); }
};

async function refresh() {
  clearTimeout(timer);
  state = await api('state');
  $('gate').hidden = true; $('app').hidden = false;
  render();
  if (state.items.some(i => i.status === 'processing')) timer = setTimeout(() => refresh().catch(notice), 2500);
}

function tile(item, onclick, selected) {
  const picture = item.status === 'processing'
    ? el('div', { className: 'wait', textContent: STEPS[item.step] ?? '…' })
    : item.status === 'error' ? el('div', { className: 'wait', textContent: '⚠️ Fehler' })
      : el('img', { src: image(item), alt: item.name, loading: 'lazy' });
  return el('button', { type: 'button', className: `tile${selected ? ' on' : ''}`, onclick }, picture, el('div', { textContent: item.name }));
}

function render() {
  const present = Object.keys(NAMES).filter(c => state.items.some(i => i.category === c));
  if (!present.includes(filter)) filter = '';
  $('filters').replaceChildren(...['', ...present].map(c => el('button', {
    textContent: c ? NAMES[c] : `Alle (${state.items.length})`, className: c === filter ? 'on' : '',
    onclick: () => { filter = c; render(); }
  })));
  $('items').replaceChildren(...state.items.filter(i => !filter || i.category === filter).map(i => tile(i, () => open(i))));
  renderSlots();
  renderSaved();
  if (current && $('detail').open) showDetail(false);
}

// Upload, downscaled in the browser (this also converts HEIC where the browser can read it).
async function downscale(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', .9).split(',')[1];
}
$('add').onchange = async () => {
  const files = [...$('add').files];
  $('add').value = '';
  for (const [n, file] of files.entries()) {
    try { notice(`Lade Foto ${n + 1} von ${files.length} hoch …`); await api('items', { image: await downscale(file) }); await refresh(); }
    catch (e) { notice(`${file.name}: ${e.message}`); return; }
  }
  notice();
};

// Detail dialog
function open(item) { current = item.id; view = item.status === 'ready' ? 'cutout' : 'photo'; showDetail(true); $('detail').showModal(); }
function showDetail(fill) {
  const item = byId(current);
  if (!item) return $('detail').close();
  const views = [['cutout', 'Freigestellt'], ['photo', 'Foto'], ['texture', 'Textur']];
  $('detail').querySelector('.views').replaceChildren(...views.map(([kind, label]) => el('button', {
    type: 'button', textContent: label, className: kind === view ? 'on' : '', onclick: () => { view = kind; showDetail(false); }
  })), ...(item.status === 'ready' ? [el('a', { href: image(item, 'texture'), download: `${item.name}-textur.png`, textContent: '⬇︎ Textur' })] : []));
  const source = image(item, item.status === 'ready' ? view : 'photo');
  if ($('picture').getAttribute('src') !== source) $('picture').src = source;
  $('detail-status').textContent = item.status === 'processing' ? STEPS[item.step] ?? '…' : item.error ?? item.warning ?? '';
  const form = $('edit');
  const done = item.status !== 'processing';
  for (const control of form.querySelectorAll('input,select,[value=save],#redo,#wear')) control.disabled = !done;
  $('wear').disabled = item.status !== 'ready' || !WEARABLE.includes(item.category);
  // Do not overwrite what is being typed while the list polls.
  if (fill || form.dataset.version !== `${item.id}:${item.updated}`) {
    form.dataset.version = `${item.id}:${item.updated}`;
    for (const control of form.querySelectorAll('[name]')) control.value = [item[control.name] ?? ''].flat().join(', ');
  }
}
$('edit').category.append(...Object.entries(NAMES).map(([value, textContent]) => el('option', { value, textContent })));
$('edit').onsubmit = async e => {
  e.preventDefault();
  try { await api(`items/${current}`, Object.fromEntries(new FormData($('edit'))), 'PATCH'); await refresh(); $('detail').close(); } catch (error) { notice(error); $('detail').close(); }
};
$('close').onclick = () => $('detail').close();
$('redo').onclick = () => api(`items/${current}/process`, {}).then(refresh).catch(notice);
$('remove').onclick = async () => {
  if (!confirm('Dieses Teil endgültig löschen?')) return;
  try { await api(`items/${current}`, undefined, 'DELETE'); $('detail').close(); await refresh(); } catch (e) { notice(e); }
};
$('wear').onclick = () => { const item = byId(current); $('detail').close(); putOn(item); show('fitting'); };

// Fitting room
function putOn(item) {
  if (item.category === 'dress') { delete worn.top; delete worn.bottom; }
  if (item.category === 'top' || item.category === 'bottom') delete worn.dress;
  worn[item.category] = item.id;
}
const wornItems = () => WEARABLE.map(c => byId(worn[c])).filter(i => i?.status === 'ready' && i.category);
let dressed = '';
async function dress() {
  if ($('fitting').hidden) return;
  try {
    if (!stage) stage = (await import('./mannequin.js')).createStage($('stage'), i => image(i, 'texture'));
    const items = wornItems(), key = items.map(i => `${i.id}:${i.updated}`).join();
    if (key !== dressed) { dressed = key; await stage.dress(items); }
  } catch (e) { dressed = ''; console.error(e); notice('Die 3D-Ansicht konnte nicht geladen werden.'); }
}
function renderSlots() {
  const ready = state.items.filter(i => i.status === 'ready');
  $('slots').replaceChildren(...WEARABLE.flatMap(category => {
    const items = ready.filter(i => i.category === category);
    if (!items.length) return [];
    return [el('h2', { textContent: NAMES[category] }), el('div', { className: 'strip' }, ...items.map(item => tile(item, () => {
      if (worn[category] === item.id) delete worn[category]; else putOn(item);
      renderSlots(); dress();
    }, worn[category] === item.id)))];
  }));
  if (!ready.length) $('slots').replaceChildren(el('p', { className: 'hint', textContent: 'Füge im Schrank zuerst Fotos hinzu.' }));
}
$('undress').onclick = () => { worn = {}; renderSlots(); dress(); };
$('save-outfit').onclick = async () => {
  const items = wornItems();
  if (!items.length) return notice('Zieh der Puppe erst etwas an.');
  const title = prompt('Name des Outfits', 'Mein Outfit');
  if (title === null) return;
  try { await api('outfits', { title, items: items.map(i => i.id) }); await refresh(); notice('Gespeichert.'); } catch (e) { notice(e); }
};
$('export').onclick = async () => {
  try {
    const url = URL.createObjectURL(await stage.exportGlb());
    el('a', { href: url, download: 'outfit.glb' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { notice(e); }
};

// Outfits
function card(outfit, ...buttons) {
  const items = outfit.items.map(byId).filter(Boolean);
  const wear = el('button', { textContent: 'Anprobieren', onclick: () => { worn = {}; items.filter(i => WEARABLE.includes(i.category)).forEach(putOn); renderSlots(); show('fitting'); } });
  return el('article', { className: 'outfit' }, el('h3', { textContent: outfit.title }), el('p', { textContent: outfit.reason }),
    el('div', { className: 'strip' }, ...items.map(i => tile(i, () => open(i)))), el('div', { className: 'actions' }, wear, ...buttons));
}
function renderSaved() {
  $('saved').replaceChildren(...state.outfits.map(o => card(o, el('button', {
    textContent: 'Löschen', className: 'danger',
    onclick: () => confirm('Outfit löschen?') && api(`outfits/${o.id}`, undefined, 'DELETE').then(refresh).catch(notice)
  }))));
}
$('ask').onsubmit = async e => {
  e.preventDefault();
  $('suggest').disabled = true; $('suggest').textContent = 'Denke nach …';
  try {
    const { outfits } = await api('suggest', { wish: $('wish').value });
    $('suggestions').replaceChildren(...outfits.map(o => {
      const save = el('button', { textContent: 'Speichern', onclick: async () => { save.disabled = true; try { await api('outfits', o); await refresh(); } catch (error) { save.disabled = false; notice(error); } } });
      return card(o, save);
    }));
  } catch (error) { notice(error); }
  $('suggest').disabled = false; $('suggest').textContent = 'KI fragen';
};

function show(tab) {
  for (const section of document.querySelectorAll('.tab')) section.hidden = section.id !== tab;
  for (const button of document.querySelectorAll('nav button')) button.classList.toggle('on', button.dataset.tab === tab);
  dress();
}
for (const button of document.querySelectorAll('nav button')) button.onclick = () => show(button.dataset.tab);

refresh().catch(e => { if ($('gate').hidden) notice(e); });
