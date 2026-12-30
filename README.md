# Kleiderschrank

A private wardrobe app for the phone (German UI).

- **Photograph clothes** – the server removes the background (IS-Net, ONNX, CPU).
- **Analysis** – name, category, colours, material, season, formality and warmth from a vision model.
- **Wearable texture** – each cutout becomes a 1024×1024 atlas (left half front, right half back) for the built-in 3D mannequin; download the texture or the dressed figure as GLB.
- **Outfits** – build them by hand or ask the AI for suggestions for an occasion or the weather.

## Run

    npm ci && npm test && npm start   # http://localhost:4173/kleiderschrank/

The AI uses a signed-in `codex` or `claude` command line tool; no API key. The segmentation model (170 MB) is downloaded and checksum-verified on first use.

## Embed

`wardrobe()` is an Express router. The host supplies sign-in:

```js
import { createAsk, wardrobe } from 'kleiderschrank';
app.use('/kleiderschrank', wardrobe({ dataDir, account: req => signedInUserId(req), ask: createAsk() }));
```

`account` returns a user id or nothing (401). Data is kept per account under `dataDir`. `/health` is public; with `selfTest: true` it reports whether background removal and the AI work.

## Limits

Back sides are plain fabric taken from the front. The 3D fit is an approximation of the garment's shape, not a simulation. Photograph one piece per picture, laid flat.

This repository is public: never commit personal photos or wardrobe data.
