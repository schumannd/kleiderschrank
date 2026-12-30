// Express router for the wardrobe; mount it under any path. No sign-up: every device gets its own wardrobe.
import express from 'express';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { createAsk } from './ai.mjs';
import { snapshot } from './backup.mjs';
import { cleanItem, cleanOutfits, itemPrompt, itemSchema, outfitPrompt, outfitSchema } from './catalog.mjs';
import { openDevices } from './devices.mjs';
import { LIMITS, fairQueue, openBudget } from './limits.mjs';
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

// `account` names the host site's signed-in user, if there is one. It is optional.
export function wardrobe({ dataDir, account = () => undefined, ask = createAsk(), cutout, selfTest = false, limits = LIMITS }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const model = join(dataDir, 'models/isnet-general-use.onnx');
  const remove = cutout ?? (async (input, output) => cutoutImage(await ensureModel(model), input, output));
  const stores = new Map();
  const identify = openDevices(dataDir);
  const budget = openBudget(limits);
  const dirOf = id => join(dataDir, 'accounts', createHash('sha256').update(String(id)).digest('hex').slice(0, 24));
  const storeFor = ({ id, trusted }) => {
    const dir = dirOf(id);
    let store = stores.get(dir);
    if (!store) {
      store = Object.assign(openStore(dir), { trusted });
      // Visitors who have saved nothing are not remembered.
      if (existsSync(dir)) stores.set(dir, store);
      // Anything still "processing" was cut off by a restart: queue it again.
      for (const item of store.data.items) if (item.status === 'processing') process_(store, item);
    }
    store.trusted = trusted;
    return store;
  };

  // Cut-outs run one at a time (the server is small); the slower AI calls run two at a time beside them.
  const cpu = fairQueue(1), ai = fairQueue(2);

  function process_(store, item) {
    const alive = () => store.data.items.includes(item);
    const step = name => { item.step = name; store.save(); };
    const stage = job => async () => {
      if (!alive()) return;
      try { await job(); } catch (e) {
        console.error(`wardrobe: processing failed: ${e.message.slice(0, 500)}`);
        if (!alive()) return;
        Object.assign(item, { status: 'error', step: undefined, error: 'Verarbeitung fehlgeschlagen.' });
        store.save();
      }
    };
    cpu(store.dir, stage(async () => {
      step('cutout');
      await remove(store.image(item.id, 'photo'), store.image(item.id, 'cutout'));
      if (!alive()) return;
      step('analyze');
      ai(store.dir, stage(async () => {
        const preview = store.image(item.id, 'preview').replace(/png$/, 'jpg');
        try {
          if (!store.trusted && !budget('ai')) throw new Error('daily AI budget used up');
          await forModel(store.image(item.id, 'cutout'), preview);
          Object.assign(item, cleanItem(await ask({ prompt: itemPrompt, images: [preview], schema: itemSchema, trusted: store.trusted })));
          delete item.warning;
        } catch (e) {
          console.error(`wardrobe: analysis failed: ${e.message.slice(0, 500)}`);
          item.warning = 'Die KI-Analyse ist fehlgeschlagen. Bitte Angaben selbst eintragen oder später neu verarbeiten.';
        } finally { rmSync(preview, { force: true }); }
        if (!alive()) return;
        step('texture');
        await makeTexture(store.image(item.id, 'cutout'), store.image(item.id, 'texture'), item);
        if (!alive()) return;
        Object.assign(item, { status: 'ready', step: undefined, error: undefined, updated: Date.now() });
        store.save();
      }));
    }));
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
  // 2 MB of 3D library: phones may keep it and only ask whether it changed.
  router.use('/vendor', (_req, res, next) => { res.set('Cache-Control', 'no-cache'); next(); });
  router.use('/vendor/three/build', express.static(join(threeRoot, 'build')));
  router.use('/vendor/three/examples/jsm', express.static(join(threeRoot, 'examples/jsm')));
  router.use(express.static(join(root, 'public'), { index: false }));

  const api = express.Router();
  api.use(express.json({ limit: '15mb' }));
  api.use((req, res, next) => {
    req.store = storeFor(identify(req, res, account(req), id => existsSync(dirOf(id))));
    next();
  });
  const find = req => {
    const item = req.store.data.items.find(i => i.id === req.params.id);
    if (!item) throw Object.assign(new Error('Nicht gefunden.'), { status: 404 });
    return item;
  };
  const fail = (message, status = 400) => Object.assign(new Error(message), { status });

  const spend = (req, kind, message) => {
    if (!req.store.trusted && !budget(kind, req.ip)) throw fail(message, 429);
  };
  const spendPhoto = req => spend(req, 'photos', 'Für heute sind es genug Fotos – morgen geht es weiter.');

  api.get('/state', (req, res) => res.json(req.store.data));
  api.post('/items', async (req, res) => {
    const { store } = req;
    if (typeof req.body?.image !== 'string') throw fail('Kein Bild.');
    const room = store.trusted ? 1000 : limits.itemsPerWardrobe;
    if (store.data.items.length >= room) throw fail(`Der Schrank ist voll (${room} Teile).`, 409);
    if (!store.trusted) {
      const disk = statfsSync(dataDir);
      if (disk.bavail * disk.bsize < limits.minFreeBytes) throw fail('Der Server hat gerade keinen Platz mehr.', 507);
      if (!existsSync(store.dir)) spend(req, 'wardrobes', 'Gerade können keine neuen Schränke angelegt werden.');
    }
    spendPhoto(req);
    const id = randomUUID();
    store.ready();
    stores.set(store.dir, store);
    try {
      await sharp(Buffer.from(req.body.image, 'base64'), { limitInputPixels: 40e6 }).rotate()
        .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' })
        .jpeg({ quality: 90 }).toFile(store.image(id, 'photo'));
    } catch { throw fail('Dieses Bildformat kann ich nicht lesen.'); }
    const item = { id, name: 'Neues Teil', category: 'accessory', status: 'processing', step: 'queued', created: Date.now(), updated: Date.now() };
    store.data.items.unshift(item);
    store.save();
    process_(store, item);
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
      spendPhoto(req);
      Object.assign(item, { status: 'processing', step: 'queued', error: undefined, updated: Date.now() });
      req.store.save();
      process_(req.store, item);
    }
    res.status(202).json(item);
  });
  api.delete('/items/:id', (req, res) => {
    const { data, save, image } = req.store;
    const item = find(req);
    data.items.splice(data.items.indexOf(item), 1);
    for (const outfit of data.outfits) outfit.items = outfit.items.filter(id => id !== item.id);
    data.outfits = data.outfits.filter(o => o.items.length);
    for (const kind of ['photo', 'cutout', 'texture', 'thumb']) rmSync(image(item.id, kind), { force: true });
    save();
    res.json({ ok: true });
  });
  // Lists show many pieces at once, so they get a small copy of the cutout, made when first needed.
  const thumb = async (source, target, wanted) => {
    if (existsSync(target) && statSync(target).mtimeMs >= statSync(source).mtimeMs) return;
    const small = await sharp(source).resize(320, 320, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    if (wanted()) writeFileSync(target, small, { mode: 0o600 }); // The piece may have been deleted meanwhile.
  };
  api.get('/items/:id/:kind', async (req, res) => {
    const item = find(req);
    if (req.params.kind === 'thumb' && existsSync(req.store.image(item.id, 'cutout')))
      await thumb(req.store.image(item.id, 'cutout'), req.store.image(item.id, 'thumb'), () => req.store.data.items.includes(item));
    if (!['photo', 'cutout', 'texture', 'thumb'].includes(req.params.kind)) throw fail('Nicht gefunden.', 404);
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
    spend(req, 'suggestions', 'Für heute sind es genug Vorschläge.');
    if (!store.trusted && !budget('ai')) throw fail('Die KI macht für heute Pause.', 429);
    busy.add(store.dir);
    try {
      const wish = String(req.body?.wish ?? '').slice(0, 300);
      const result = await ask({ prompt: outfitPrompt(items.slice(0, 400), wish), schema: outfitSchema, trusted: store.trusted })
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
  if (selfTest) cpu('self-test', async () => {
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

  const backUp = () => { try { snapshot(dataDir); } catch (e) { console.error(`wardrobe: backup failed: ${e.message}`); } };
  backUp();
  setInterval(backUp, 3600000).unref();

  return router;
}
