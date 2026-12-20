// Runs one version on your own computer: node serve.mjs before | after
import { randomBytes } from 'node:crypto';
import { createDb } from './shared/db.js';

const version = process.argv[2] === 'before' ? 'before' : 'after';
const { createApp } = await import(`./${version}/server.js`);
const app = createApp({ db: await createDb(), webDir: `dist/${version}`, webhookSecret: randomBytes(32).toString('hex') });
const port = Number(process.env.PORT || 4310);
app.listen(port, '127.0.0.1', () => console.log(`${version}: http://127.0.0.1:${port}  (maya.hart@example.com or owner@example.com, demo-pass-1)`));
