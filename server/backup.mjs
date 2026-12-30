// Daily snapshot of every wardrobe: the list and hard links to the original photos (they never change,
// so this costs no space). Cut-outs and textures can be made again. Same disk, not an off-site copy.
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export function snapshot(dataDir, { day = new Date().toISOString().slice(0, 10), keep = 14 } = {}) {
  const accounts = join(dataDir, 'accounts'), backups = join(dataDir, 'backups');
  if (!existsSync(accounts)) return;
  for (const account of readdirSync(accounts)) {
    const source = join(accounts, account), target = join(backups, day, account);
    if (existsSync(join(target, 'wardrobe.json')) || !existsSync(join(source, 'wardrobe.json'))) continue;
    mkdirSync(join(target, 'images'), { recursive: true, mode: 0o700 });
    for (const name of readdirSync(join(source, 'images'))) {
      if (name.endsWith('-photo.jpg') && !existsSync(join(target, 'images', name))) linkSync(join(source, 'images', name), join(target, 'images', name));
    }
    copyFileSync(join(source, 'wardrobe.json'), join(target, 'wardrobe.json'));
  }
  if (existsSync(backups)) for (const old of readdirSync(backups).sort().slice(0, -keep)) rmSync(join(backups, old), { recursive: true, force: true });
}
