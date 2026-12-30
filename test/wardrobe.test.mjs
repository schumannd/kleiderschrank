import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { wardrobe } from '../server/index.mjs';
import { cleanItem, cleanOutfits } from '../server/catalog.mjs';
import { fillRows, makeTexture } from '../server/texture.mjs';
import { parseJson } from '../server/ai.mjs';
import { snapshot } from '../server/backup.mjs';
import { fairQueue, openBudget } from '../server/limits.mjs';
import { openStore } from '../server/store.mjs';

test('anonymous use is bounded and wardrobes take turns', async () => {
  const take = openBudget({ photos: { address: 2, total: 3 } });
  assert.deepEqual(['a', 'a', 'a', 'b', 'c'].map(who => take('photos', who)), [true, true, false, true, false]);
  const queue = fairQueue(1), order = [];
  await new Promise(done => {
    for (const [who, job] of [['a', 1], ['a', 2], ['a', 3], ['b', 4]]) queue(who, () => { order.push(job); if (order.length === 4) done(); });
  });
  assert.deepEqual(order, [1, 2, 4, 3]);
});

test('a daily snapshot keeps deleted photos, for a limited time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'backup-'));
  try {
    const store = openStore(join(dir, 'accounts', 'x'));
    store.save();
    writeFileSync(store.image('one', 'photo'), 'jpg');
    snapshot(dir, { day: '2026-01-01', keep: 2 });
    rmSync(store.image('one', 'photo'));
    assert.equal(readFileSync(join(dir, 'backups/2026-01-01/x/images/one-photo.jpg'), 'utf8'), 'jpg');
    for (const day of ['2026-01-02', '2026-01-03']) snapshot(dir, { day, keep: 2 });
    assert.deepEqual(readdirSync(join(dir, 'backups')), ['2026-01-02', '2026-01-03']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('model output is clamped to known values', () => {
  const item = cleanItem({ category: 'spaceship', warmth: 9, colors: 'blau, rot', seasons: ['winter', 'monsoon'], extra: 1 });
  assert.deepEqual(item, { category: 'accessory', warmth: 5, colors: ['blau', 'rot'], seasons: ['winter'] });
  assert.deepEqual(cleanOutfits({ outfits: [{ title: 't', reason: 'r', items: ['a', 'x', 'a'] }, { title: 'u', reason: '', items: ['x'] }] }, [{ id: 'a' }]),
    [{ title: 't', reason: 'r', items: ['a'] }]);
  assert.deepEqual(parseJson('Sure:\n```json\n{"a":1}\n```'), { a: 1 });
});

test('every texture pixel is filled from the garment, never from the background', async () => {
  const src = Buffer.alloc(8 * 2 * 4);
  for (const x of [2, 3, 4, 5]) src.set([200, 0, 0, 255], x * 4);
  const out = fillRows(src, 8, 2, 0, 8, 6);
  for (let i = 0; i < out.length; i += 3) assert.equal(out[i], 200);
  const dir = mkdtempSync(join(tmpdir(), 'texture-'));
  try {
    await sharp({ create: { width: 300, height: 400, channels: 4, background: '#2244aaff' } }).png().toFile(join(dir, 'c.png'));
    for (const category of ['top', 'bottom']) {
      await makeTexture(join(dir, 'c.png'), join(dir, 't.png'), { category });
      const { width, height } = await sharp(join(dir, 't.png')).metadata();
      assert.deepEqual([width, height], [1024, 1024]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('upload, process, correct, suggest, save and delete; devices stay separate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wardrobe-'));
  const app = express();
  const ask = async ({ prompt }) => prompt.includes('stylist')
    ? { outfits: [{ title: 'Alltag', reason: 'passt', items: JSON.parse(prompt.split('Clothes: ')[1]).map(i => i.id) }] }
    : { name: 'Blaues Shirt', category: 'top', colors: ['blau'], sleeve: 'short' };
  const cutout = async (input, output) => { await sharp(input).ensureAlpha().png().toFile(output); };
  app.use('/w', wardrobe({ dataDir: dir, account: req => req.get('x-user'), ask, cutout }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  const base = `http://127.0.0.1:${server.address().port}/w/`;
  const device = () => ({ cookie: '' });
  const mine = device();
  const get = (path, who = mine) => fetch(base + path, { headers: { cookie: who.cookie } });
  const call = async (path, body, method = body ? 'POST' : 'GET', who = mine, user) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', cookie: who.cookie, ...(user ? { 'x-user': user } : {}) }, body: body && JSON.stringify(body) });
    who.cookie = r.headers.get('set-cookie')?.split(';')[0] ?? who.cookie;
    return { status: r.status, headers: r.headers, data: r.headers.get('content-type')?.includes('json') ? await r.json() : null };
  };
  try {
    const first = await call('api/state');
    assert.match(first.headers.get('set-cookie'), /^ks_device=[\w-]{43}; Path=\/w; Max-Age=\d+; HttpOnly; SameSite=Lax/);
    assert.deepEqual(first.data, { items: [], outfits: [] });
    assert.equal(existsSync(join(dir, 'accounts')), false, 'a visit alone stores nothing');
    assert.equal((await fetch(base.slice(0, -1), { redirect: 'manual' })).headers.get('location'), '/w/');
    const html = await (await fetch(base)).text();
    assert.match(html, /"three":"\.\/vendor/);
    for (const path of ['app.js', 'mannequin.js', 'vendor/three/build/three.module.js', 'vendor/three/examples/jsm/controls/OrbitControls.js'])
      assert.equal((await fetch(base + path)).status, 200, path);
    assert.equal((await call('api/items', { image: Buffer.from('no picture').toString('base64') })).status, 400);
    const image = (await sharp({ create: { width: 200, height: 200, channels: 3, background: '#00f' } }).jpeg().toBuffer()).toString('base64');
    const ids = [];
    for (let i = 0; i < 2; i++) ids.push((await call('api/items', { image })).data.id);
    let items;
    for (let i = 0; i < 100; i++) {
      items = (await call('api/state')).data.items;
      if (items.every(x => x.status !== 'processing')) break;
      await new Promise(done => setTimeout(done, 50));
    }
    assert.deepEqual(items.map(x => [x.status, x.category]), [['ready', 'top'], ['ready', 'top']]);
    for (const kind of ['photo', 'cutout', 'texture', 'thumb']) assert.equal((await get(`api/items/${ids[0]}/${kind}`)).status, 200);
    assert.equal((await call(`api/items/${ids[0]}/texture`, undefined, 'GET', device())).status, 404);
    // Signing in on the host later does not swap a filled anonymous wardrobe away.
    assert.equal((await call('api/state', undefined, 'GET', mine, 'david')).data.items.length, 2);
    assert.equal((await call(`api/items/${ids[0]}`, { category: 'bottom' }, 'PATCH')).data.category, 'bottom');
    const { outfits } = (await call('api/suggest', { wish: 'Büro' })).data;
    assert.equal(outfits[0].items.length, 2);
    assert.equal((await call('api/outfits', outfits[0])).status, 201);
    for (const id of ids) await call(`api/items/${id}`, undefined, 'DELETE');
    assert.deepEqual((await call('api/state')).data, { items: [], outfits: [] });
    assert.deepEqual(readdirSync(join(dir, 'accounts')).flatMap(a => readdirSync(join(dir, 'accounts', a, 'images'))), [], 'deleting leaves no image behind');
    // A device first seen signed in keeps that user's wardrobe after the sign-in ends.
    const phone = device();
    await call('api/state', undefined, 'GET', phone, 'owner');
    await call('api/items', { image }, 'POST', phone, 'owner');
    assert.equal((await call('api/state', undefined, 'GET', phone)).data.items.length, 1);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});
