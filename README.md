# Kleiderschrank

A wardrobe app for the phone (German UI). No sign-up: every device gets its own wardrobe.

- **Photograph clothes** – the server removes the background (IS-Net, ONNX, CPU).
- **Analysis** – name, category, colours, material, season, formality and warmth from a vision model.
- **Wearable texture** – each cutout becomes a 1024×1024 atlas (left half front, right half back) for the built-in 3D mannequin; download the texture or the dressed figure as GLB.
- **Outfits** – build them by hand or ask the AI for suggestions for an occasion or the weather.

## Run

    npm ci && npm test && npm start   # http://localhost:4173/kleiderschrank/

The AI uses a signed-in `codex` command line tool (optionally `claude` as the owner's fallback); no API key. The segmentation model (170 MB) is downloaded and checksum-verified on first use.

## Embed

`wardrobe()` is an Express router. It needs no sign-in.

```js
import { createAsk, wardrobe } from 'kleiderschrank';
app.use('/kleiderschrank', wardrobe({ dataDir, account: req => signedInUserId(req), ask: createAsk() }));
```

`/health` is public; with `selfTest: true` it reports whether background removal and the AI work.

## Users and data

- **Shadow users:** a random token in a 400-day cookie (`ks_device`, renewed on each visit) is the key to a wardrobe; the server stores only its hash. Losing the cookie loses access.
- **Optional `account`:** if the host has a signed-in user when a device is first seen (or before it has saved anything), the device is bound to that user's wardrobe and treated as trusted.
- **Backup:** once a day per wardrobe, the list and hard links to the original photos go to `dataDir/backups/<day>/`, kept 14 days (so deleted photos also linger that long). Same disk, not off-site. Restore by copying `wardrobe.json` and the photos back into `accounts/<id>/`, then use "Neu verarbeiten".

## Running it in public

Anyone can use it, so:

- Untrusted prompts go only to Codex with an empty `CODEX_HOME` and every tool switched off. Do not add tools there.
- Claude Code is used only for trusted devices: it tells the model the account's e-mail address and reads `@/path` mentions.
- Untrusted use is limited per address and per day (`server/limits.mjs`). Behind a proxy, set Express `trust proxy`.

## Limits

Back sides are plain fabric taken from the front. The 3D fit is an approximation of the garment's shape, not a simulation. Photograph one piece per picture, laid flat.

This repository is public: never commit personal photos or wardrobe data.
