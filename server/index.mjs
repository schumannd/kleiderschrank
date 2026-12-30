// Express router for the wardrobe. The host supplies authentication and mounts it under any path.
import express from 'express';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { createAsk } from './ai.mjs';
import { cleanItem, cleanOutfits, itemPrompt, itemSchema, outfitPrompt, outfitSchema } from './catalog.mjs';
import { ensureModel } from './model.mjs';
import { openStore } from './store.mjs';
import { makeTexture } from './texture.mjs';

export { createAsk };
const execute = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const threeRoot = dirname(dirname(createRequire(import.meta.url).resolve('three')));
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

const IMPORT_MAP = '{"imports":{"three":"./vendor/three/build/three.module.js","three/addons/":"./vendor/three/examples/jsm/"}}';
const page = () => readFileSync(join(root, 'public/index.html'), 'utf8').replace('{{IMPORT_MAP}}', IMPORT_MAP);
const CSP = `default-src 'self'; script-src 'self' 'sha256-${createHash('sha256').update(IMPORT_MAP).digest('base64')}'; ` +
  "style-src 'self'; img-src 'self' blob: data:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function cutoutImage(model, input, output) {
  return execute(process.execPath, [join(root, 'server/cutout-worker.mjs'), model, input, output], { timeout: 300000 });
}

const forModel = (cutout, output) => sharp(cutout).flatten({ background: '#fff' })
  .resize(768, 768, { fit: 'inside' }).jpeg({ quality: 85 }).toFile(output);

export function wardrobe({ dataDir, account, ask = createAsk(), cutout, selfTest = false }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const model = join(dataDir, 'models/isnet-general-use.onnx');
  const remove = cutout ?? (async (input, output) => cutoutImage(await ensureModel(model), input, output));
  const stores = new Map();
  const storeFor = id => {
    const key = createHash('sha256').update(String(id)).digest('hex').slice(0, 24);
    if (!stores.has(key)) {
      const store = openStore(join(dataDir, 'accounts', key));
      // Anything still "processing" was cut off by a restart.
      for (const item of store.data.items) if (item.status === 'processing') Object.assign(item, { status: 'error', error: 'Unterbrochen – bitte neu verarbeiten.' });
      stores.set(key, store);
    }
    return stores.get(key);
  };

  // Photos are processed one at a time: the server is small.
  let queue = Promise.resolve();
  const enqueue = job => (queue = queue.then(job).catch(e => console.error(`wardrobe: ${e.message}`)));

  async function process_(store, item) {
    const alive = () => store.data.items.includes(item);
    const step = name => { item.step = name; store.save(); };
    try {
      if (!alive()) return;
      step('cutout');
      await remove(store.image(item.id, 'photo'), store.image(item.id, 'cutout'));
      if (!alive()) return;
      step('analyze');
      const preview = store.image(item.id, 'preview').replace(/png$/, 'jpg');
      try {
        await forModel(store.image(item.id, 'cutout'), preview);
        Object.assign(item, cleanItem(await ask({ prompt: itemPrompt, images: [preview], schema: itemSchema })));
        delete item.warning;
      } catch (e) {
        console.error(`wardrobe: analysis failed: ${e.message.slice(0, 500)}`);
        item.warning = 'Die KI-Analyse ist fehlgeschlagen. Bitte Angaben selbst eintragen oder neu verarbeiten.';
      } finally { rmSync(preview, { force: true }); }
      if (!alive()) return;
      step('texture');
      await makeTexture(store.image(item.id, 'cutout'), store.image(item.id, 'texture'), item);
      Object.assign(item, { status: 'ready', step: undefined, error: undefined, updated: Date.now() });
    } catch (e) {
      console.error(`wardrobe: processing failed: ${e.message.slice(0, 500)}`);
      Object.assign(item, { status: 'error', step: undefined, error: 'Verarbeitung fehlgeschlagen.' });
    }
    store.save();
  }

  const router = express.Router();
  router.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
    next();
  });

  let health = { ok: true, version };
  router.get('/health', (_req, res) => res.json(health));
  router.get('/', (req, res) => {
    // Relative asset paths need the trailing slash.
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(308, `${req.baseUrl}/`);
    res.type('html').send(page());
  });
  router.use('/vendor/three/build', express.static(join(threeRoot, 'build')));
  router.use('/vendor/three/examples/jsm', express.static(join(threeRoot, 'examples/jsm')));
  router.use(express.static(join(root, 'public'), { index: false }));

  const api = express.Router();
  api.use(express.json({ limit: '15mb' }));
  api.use((req, res, next) => {
    const id = account(req);
    if (!id) return res.status(401).json({ error: 'Bitte mit deinem Passkey anmelden.' });
    req.store = storeFor(id);
    next();
  });
  const find = req => {
    const item = req.store.data.items.find(i => i.id === req.params.id);
    if (!item) throw Object.assign(new Error('Nicht gefunden.'), { status: 404 });
    return item;
  };
  const fail = (message, status = 400) => Object.assign(new Error(message), { status });

  api.get('/state', (req, res) => res.json(req.store.data));
  api.post('/items', async (req, res) => {
    const { store } = req;
    if (typeof req.body?.image !== 'string') throw fail('Kein Bild.');
    if (store.data.items.length >= 1000) throw fail('Der Schrank ist voll (1000 Teile).', 409);
    const id = randomUUID();
    try {
      await sharp(Buffer.from(req.body.image, 'base64'), { limitInputPixels: 40e6 }).rotate()
        .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' })
        .jpeg({ quality: 90 }).toFile(store.image(id, 'photo'));
    } catch { throw fail('Dieses Bildformat kann ich nicht lesen.'); }
    const item = { id, name: 'Neues Teil', category: 'accessory', status: 'processing', step: 'queued', created: Date.now(), updated: Date.now() };
    store.data.items.unshift(item);
    store.save();
    enqueue(() => process_(store, item));
    res.status(202).json(item);
  });
  api.patch('/items/:id', async (req, res) => {
    const item = find(req);
    if (item.status === 'processing') throw fail('Wird noch verarbeitet.', 409);
    const before = `${item.category} ${JSON.stringify(item.body)}`;
    Object.assign(item, cleanItem(req.body ?? {}), { updated: Date.now() });
    delete item.warning;
    if (before !== `${item.category} ${JSON.stringify(item.body)}` && existsSync(req.store.image(item.id, 'cutout')))
      await makeTexture(req.store.image(item.id, 'cutout'), req.store.image(item.id, 'texture'), item);
    req.store.save();
    res.json(item);
  });
  api.post('/items/:id/process', (req, res) => {
    const item = find(req);
    if (item.status !== 'processing') {
      Object.assign(item, { status: 'processing', step: 'queued', error: undefined, updated: Date.now() });
      req.store.save();
      enqueue(() => process_(req.store, item));
    }
    res.status(202).json(item);
  });
  api.delete('/items/:id', (req, res) => {
    const { data, save, image } = req.store;
    const item = find(req);
    data.items.splice(data.items.indexOf(item), 1);
    for (const outfit of data.outfits) outfit.items = outfit.items.filter(id => id !== item.id);
    data.outfits = data.outfits.filter(o => o.items.length);
    for (const kind of ['photo', 'cutout', 'texture']) rmSync(image(item.id, kind), { force: true });
    save();
    res.json({ ok: true });
  });
  api.get('/items/:id/:kind', (req, res) => {
    const item = find(req);
    if (!['photo', 'cutout', 'texture'].includes(req.params.kind)) throw fail('Nicht gefunden.', 404);
    const path = resolve(req.store.image(item.id, req.params.kind));
    if (!existsSync(path)) throw fail('Nicht gefunden.', 404);
    res.sendFile(path, { dotfiles: 'allow', cacheControl: false, headers: { 'Cache-Control': 'private, max-age=31536000' } });
  });

  const busy = new Set();
  api.post('/suggest', async (req, res) => {
    const { store } = req;
    const items = store.data.items.filter(i => i.status === 'ready');
    if (items.length < 2) throw fail('Füge zuerst mindestens zwei Kleidungsstücke hinzu.', 409);
    if (busy.has(store.dir)) throw fail('Es wird schon ein Vorschlag erstellt.', 429);
    busy.add(store.dir);
    try {
      const wish = String(req.body?.wish ?? '').slice(0, 300);
      const result = await ask({ prompt: outfitPrompt(items.slice(0, 400), wish), schema: outfitSchema })
        .catch(e => { console.error(`wardrobe: suggestion failed: ${e.message.slice(0, 500)}`); throw fail('Die KI ist gerade nicht erreichbar.', 503); });
      const outfits = cleanOutfits(result, items);
      if (!outfits.length) throw fail('Kein passendes Outfit gefunden.', 409);
      res.json({ outfits });
    } finally { busy.delete(store.dir); }
  });
  api.post('/outfits', (req, res) => {
    const { data, save } = req.store;
    const [outfit] = cleanOutfits({ outfits: [{ title: req.body?.title || 'Outfit', reason: req.body?.reason ?? '', items: req.body?.items ?? [] }] }, data.items);
    if (!outfit) throw fail('Ein Outfit braucht mindestens ein Teil.');
    const saved = { id: randomUUID(), created: Date.now(), ...outfit };
    data.outfits.unshift(saved);
    save();
    res.status(201).json(saved);
  });
  api.delete('/outfits/:id', (req, res) => {
    const { data, save } = req.store;
    data.outfits = data.outfits.filter(o => o.id !== req.params.id);
    save();
    res.json({ ok: true });
  });
  api.use((err, _req, res, _next) => {
    if (!err.status) console.error(`wardrobe: ${err.message}`);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Das hat nicht geklappt.' });
  });
  router.use('/api', api);

  // Proves on the real server that model and AI work; the result shows up in /health.
  if (selfTest) enqueue(async () => {
    const file = join(dataDir, 'selftest.json');
    try { const last = JSON.parse(readFileSync(file, 'utf8')); if (last.version === version && last.cutout === 'ok' && last.ai === 'ok') return void (health = { ok: true, ...last }); } catch {}
    const result = { version, cutout: 'running', ai: 'pending' };
    health = { ok: true, ...result };
    const [photo, cut, preview] = ['selftest.jpg', 'selftest.png', 'selftest-preview.jpg'].map(f => join(dataDir, f));
    try {
      await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#eee"/><path fill="#1d3f8a" d="M200 110h60q40 40 80 0h60l110 90-60 70-40-30v260H190V240l-40 30-60-70z"/></svg>')).jpeg().toFile(photo);
      await remove(photo, cut);
      result.cutout = 'ok';
      result.ai = 'running';
      health = { ok: true, ...result };
      await forModel(cut, preview);
      const found = cleanItem(await ask({ prompt: itemPrompt, images: [preview], schema: itemSchema }));
      result.ai = found.category === 'top' ? 'ok' : `unexpected category ${found.category}`;
    } catch (e) {
      console.error(`wardrobe: self-test failed: ${e.message.slice(0, 800)}`);
      result[result.cutout === 'ok' ? 'ai' : 'cutout'] = 'failed';
    } finally { for (const f of [photo, cut, preview]) rmSync(f, { force: true }); }
    health = { ok: true, ...result };
    writeFileSync(file, JSON.stringify(result), { mode: 0o600 });
  });

  return router;
}
