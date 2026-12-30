// Turns a flat-lay cutout into a garment texture atlas: left half front, right half back.
import sharp from 'sharp';

export const HALF = 512, HEIGHT = 1024;

// Stretches the opaque span of every row (between x0 and x1) over `width` pixels,
// so the garment outline fills the whole panel and the mesh gives it its shape.
export function fillRows(src, width, height, x0, x1, outWidth) {
  const out = Buffer.alloc(outWidth * height * 3);
  const filled = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    let left = -1, right = -1;
    for (let x = x0; x < x1; x++) if (src[(y * width + x) * 4 + 3] > 127) { if (left < 0) left = x; right = x; }
    if (left < 0 || right - left < 2) continue;
    // Skip the soft, halo-prone edge pixels.
    const inset = Math.min(2, (right - left) >> 2);
    left += inset; right -= inset;
    for (let x = 0; x < outWidth; x++) {
      let at = left + Math.round(x / (outWidth - 1) * (right - left));
      // A gap inside the span (between legs, under an arm): take the nearest opaque pixel.
      for (let d = 1; src[(y * width + at) * 4 + 3] <= 127; d++) {
        if (at - d >= left && src[(y * width + at - d) * 4 + 3] > 127) { at -= d; break; }
        if (at + d <= right && src[(y * width + at + d) * 4 + 3] > 127) { at += d; break; }
      }
      src.copy(out, (y * outWidth + x) * 3, (y * width + at) * 4, (y * width + at) * 4 + 3);
    }
    filled[y] = 1;
  }
  // Empty rows copy their nearest filled neighbour.
  let last = filled.indexOf(1);
  if (last < 0) return out.fill(128);
  for (let y = 0; y < height; y++) {
    if (filled[y]) last = y;
    else out.copy(out, y * outWidth * 3, last * outWidth * 3, (last + 1) * outWidth * 3);
  }
  return out;
}

const raw = (data, width, height) => sharp(data, { raw: { width, height, channels: 3 } });

// A patch of plain fabric from the lower middle of the front, mirrored into seamless tiles.
async function fabric(front) {
  const size = 128;
  const patch = await raw(front, HALF, HEIGHT)
    .extract({ left: (HALF - size) / 2, top: Math.round(HEIGHT * 0.68), width: size, height: size }).png().toBuffer();
  const flop = await sharp(patch).flop().toBuffer();
  const pair = await sharp({ create: { width: size * 2, height: size, channels: 3, background: '#000' } })
    .composite([{ input: patch, left: 0, top: 0 }, { input: flop, left: size, top: 0 }]).png().toBuffer();
  const tile = await sharp({ create: { width: size * 2, height: size * 2, channels: 3, background: '#000' } })
    .composite([{ input: pair, left: 0, top: 0 }, { input: await sharp(pair).flip().toBuffer(), left: 0, top: size }])
    .png().toBuffer();
  return sharp({ create: { width: HALF, height: HEIGHT, channels: 3, background: '#000' } })
    .composite([{ input: tile, tile: true }]).png().toBuffer();
}

export async function makeTexture(cutout, output, { category, body } = {}) {
  const { data, info } = await sharp(cutout).ensureAlpha().resize(HALF * 2, HEIGHT, { fit: 'fill' })
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let front;
  if (category === 'bottom' || category === 'shoes') {
    const half = width / 2;
    const [a, b] = [fillRows(data, width, height, 0, half, HALF / 2), fillRows(data, width, height, half, width, HALF / 2)];
    front = Buffer.alloc(HALF * height * 3);
    for (let y = 0; y < height; y++) {
      a.copy(front, y * HALF * 3, y * HALF / 2 * 3, (y + 1) * HALF / 2 * 3);
      b.copy(front, (y * HALF + HALF / 2) * 3, y * HALF / 2 * 3, (y + 1) * HALF / 2 * 3);
    }
  } else {
    // `body` marks where the torso is, so spread sleeves are not squeezed onto the chest.
    let [from, to] = [body?.left ?? 0, body?.right ?? 1];
    if (!(from >= 0 && to <= 1 && to - from >= 0.3)) [from, to] = [0, 1];
    front = fillRows(data, width, height, Math.round(from * width), Math.round(to * width), HALF);
  }
  await sharp({ create: { width: HALF * 2, height, channels: 3, background: '#888' } })
    .composite([
      { input: await raw(front, HALF, height).png().toBuffer(), left: 0, top: 0 },
      { input: await fabric(front), left: HALF, top: 0 }
    ]).png().toFile(output);
}
