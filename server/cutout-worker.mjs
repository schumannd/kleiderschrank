// Runs in its own process so the ~1 GB of inference memory is freed after every photo.
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';

const SIZE = 1024;
const [model, input, output] = process.argv.slice(2);

const source = sharp(input).rotate().resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).removeAlpha().toColourspace('srgb');
const { data: rgb, info } = await source.raw().toBuffer({ resolveWithObject: true });
// A second pipeline: on the first one "withoutEnlargement" would still apply and shrink the model input.
const small = await sharp(rgb, { raw: { width: info.width, height: info.height, channels: 3 } })
  .resize(SIZE, SIZE, { fit: 'fill' }).raw().toBuffer();
if (small.length !== 3 * SIZE * SIZE) throw new Error('Unexpected model input size');

let max = 1;
for (const value of small) if (value > max) max = value;
const tensor = new Float32Array(3 * SIZE * SIZE);
for (let i = 0; i < SIZE * SIZE; i++)
  for (let c = 0; c < 3; c++) tensor[c * SIZE * SIZE + i] = small[i * 3 + c] / max - 0.5;

const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'], enableCpuMemArena: false });
const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]) });
const mask = result[session.outputNames[0]].data;

let low = Infinity, high = -Infinity;
for (const value of mask) { if (value < low) low = value; if (value > high) high = value; }
const bytes = Buffer.alloc(SIZE * SIZE);
for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round((mask[i] - low) / (high - low || 1) * 255);

const alpha = await sharp(bytes, { raw: { width: SIZE, height: SIZE, channels: 1 } })
  .resize(info.width, info.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
const rgba = Buffer.alloc(info.width * info.height * 4);
let [x0, y0, x1, y1] = [info.width, info.height, -1, -1];
for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
  const i = y * info.width + x;
  rgb.copy(rgba, i * 4, i * 3, i * 3 + 3);
  const a = alpha[i] < 12 ? 0 : alpha[i];
  rgba[i * 4 + 3] = a;
  if (a > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
}
// A nearly empty mask means nothing was recognised: keep the whole photo instead.
if (x1 < 0 || (x1 - x0) * (y1 - y0) < info.width * info.height * 0.02) {
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  [x0, y0, x1, y1] = [0, 0, info.width - 1, info.height - 1];
}
await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } })
  .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
  .png().toFile(output);
