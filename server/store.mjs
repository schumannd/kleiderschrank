import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// One small JSON file per account; writes are atomic.
export function openStore(dir) {
  // Nothing is created on disk until there is something to keep.
  const ready = () => mkdirSync(join(dir, 'images'), { recursive: true, mode: 0o700 });
  const file = join(dir, 'wardrobe.json');
  let data = { items: [], outfits: [] };
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const save = () => { ready(); writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  return { dir, data, ready, save, image: (id, kind) => join(dir, 'images', `${id}-${kind}.${kind === 'photo' ? 'jpg' : 'png'}`) };
}
