// Local run without login: npm start, then http://localhost:4173/kleiderschrank/
import express from 'express';
import { createAsk, wardrobe } from './index.mjs';

const app = express();
app.use('/kleiderschrank', wardrobe({ dataDir: process.env.DATA_DIR || 'data', account: () => 'local', ask: createAsk(), selfTest: true }));
app.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => console.log('http://localhost:4173/kleiderschrank/'));
