// Shadow users: no sign-up. A random token in a long-lived cookie is the key to a wardrobe; the server
// keeps only its hash, and nothing is stored until something is saved.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COOKIE = 'ks_device';
const MAX_AGE = 400 * 24 * 3600; // the longest browsers accept; renewed on every visit

export function openDevices(dataDir) {
  const file = join(dataDir, 'devices.json');
  let links = {};
  try { links = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }

  // signedIn: the host site's user, if any. Such a device is bound to that user's wardrobe for good,
  // unless it already filled an anonymous one.
  return (req, res, signedIn, hasData) => {
    let token = req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const fresh = !/^[\w-]{43}$/.test(token ?? '');
    if (fresh) token = randomBytes(32).toString('base64url');
    const key = createHash('sha256').update(token).digest('hex');
    const shadow = `device:${key}`;
    if (!links[key] && signedIn && !hasData(shadow)) {
      links[key] = String(signedIn);
      writeFileSync(`${file}.tmp`, JSON.stringify(links), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    }
    if (fresh || req.path === '/state') {
      const path = req.baseUrl.replace(/\/api$/, '') || '/';
      res.append('Set-Cookie', `${COOKIE}=${token}; Path=${path}; Max-Age=${MAX_AGE}; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}`);
    }
    return links[key] ? { id: links[key], trusted: true } : { id: shadow, trusted: false };
  };
}
