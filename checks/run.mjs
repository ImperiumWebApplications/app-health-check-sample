// Runs the same checks against the app as built and the app as fixed, and saves what was seen.
// Usage: npm run check
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { createDb } from '../shared/db.js';

const MAYA = 'maya.hart@example.com';
const OWNER = 'owner@example.com';
const PASSWORD = 'demo-pass-1';
const APP_FOLDER = new URL('..', import.meta.url).href; // left out of the saved results

async function start(version, delayMs = 0) {
  const { createApp } = await import(`../${version}/server.js`);
  const db = await createDb({ delayMs });
  const webhookSecret = randomBytes(32).toString('hex');
  const app = createApp({ db, webDir: `dist/${version}`, webhookSecret, log: () => {} });
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { as, method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(as ?? {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, text, json, cookie: res.headers.get('set-cookie') };
  };
  const signIn = async (email, password = PASSWORD) => {
    const r = await call('/api/sign-in', { method: 'POST', body: { email, password } });
    if (r.status !== 200) return null;
    return r.json.token ? { Authorization: `Bearer ${r.json.token}` } : { Cookie: r.cookie.split(';')[0] };
  };
  return { version, db, call, signIn, webhookSecret, stop: async () => { server.close(); await db.close(); } };
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

// These two depend on how far away the database is: 5 ms per question, as with a hosted one nearby.
const HOSTED_DB = { sellingTheLastPlaceTwice: 5, slowClassPage: 5 };

// Each check returns { safe, seen }: safe is the verdict, seen is what actually happened.
const CHECKS = {
  async otherPeoplesBookings({ call, signIn, db }) {
    const maya = await signIn(MAYA);
    const { rows: [me] } = await db.query('select id from customers where email = $1', [MAYA]);
    const { rows: all } = await db.query('select id, customer_id from bookings order by id');
    const others = all.filter((b) => b.customer_id !== me.id);
    const people = new Set();
    let opened = 0, example = null;
    for (const b of others) {
      const r = await call(`/api/bookings/${b.id}`, { as: maya });
      if (r.status === 200) { opened++; people.add(r.json.email); example ??= { path: `/api/bookings/${b.id}`, ...r.json }; }
    }
    return { safe: opened === 0, seen: { tried: others.length, opened, people: people.size, example } };
  },
  async payingWithoutPaying({ call, signIn, db }) {
    const maya = await signIn(MAYA);
    const { json: b } = await call('/api/bookings', { as: maya, method: 'POST', body: { classId: 2 } });
    const r = await call('/api/webhooks/payment', { method: 'POST', body: { event: 'payment.succeeded', bookingId: b.id } });
    const { rows: [now] } = await db.query('select status from bookings where id = $1', [b.id]);
    return { safe: now.status !== 'paid', seen: { bookingId: b.id, replyStatus: r.status, bookingStatus: now.status } };
  },
  async secretKeyInThePage({ version }) {
    const dir = `dist/${version}/assets`;
    const hits = [];
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const m = /[\w]*secret_key_[a-z0-9]+/i.exec(readFileSync(`${dir}/${f}`, 'utf8'));
      if (m) hits.push({ file: f, key: m[0] });
    }
    return { safe: hits.length === 0, seen: { hits } };
  },
  async ownersPages({ call, signIn }) {
    const r = await call('/api/admin/customers', { as: await signIn(MAYA) });
    return { safe: r.status === 403, seen: { status: r.status, customers: Array.isArray(r.json) ? r.json.length : 0 } };
  },
  async guessingPasswords({ call, signIn, db }) {
    const target = 'owen.hart@example.com';
    let tried = 0, blockedAfter = null;
    for (let i = 0; i < 200; i++) {
      const r = await call('/api/sign-in', { method: 'POST', body: { email: target, password: `guess-${i}` } });
      if (r.status === 429) { blockedAfter = i; break; }
      tried++;
    }
    const maya = await signIn(MAYA);
    await db.query(`update sessions set expires_at = now() - interval '1 minute'`);
    const old = await call('/api/my-bookings', { as: maya });
    return { safe: blockedAfter !== null && old.status === 401, seen: { guessesAllowed: tried, blockedAfter, expiredSignInStillWorks: old.status === 200 } };
  },
  async sellingTheLastPlaceTwice({ call, signIn, db }) {
    const names = ['lena', 'tomas', 'priya', 'jonas', 'ines', 'caleb', 'nora', 'felix'];
    const people = await Promise.all(names.map((n) => signIn(`${n}.keller@example.com`)));
    const replies = await Promise.all(people.map((as) => call('/api/bookings', { as, method: 'POST', body: { classId: 1 } })));
    const { rows: [c] } = await db.query('select capacity, (select count(*)::int from bookings where class_id = 1) as booked from classes where id = 1');
    return { safe: c.booked <= c.capacity, seen: { askedAtOnce: people.length, placesBefore: 1, confirmed: replies.filter((r) => r.status === 201).length, capacity: c.capacity, booked: c.booked } };
  },
  async slowClassPage({ call, db }) {
    await call('/api/classes');
    const before = db.stats.queries;
    const { json } = await call('/api/classes');
    const queries = db.stats.queries - before;
    const ms = [];
    for (let i = 0; i < 30; i++) { const t = performance.now(); await call('/api/classes'); ms.push(performance.now() - t); }
    return { safe: queries <= 3, seen: { classes: json.length, queries, medianMs: Number(median(ms).toFixed(1)) } };
  },
  async errorsThatLeak({ call, signIn }) {
    const r = await call('/api/bookings/abc', { as: await signIn(MAYA) });
    const leaks = /node_modules|\.js:\d+|syntax for type/.test(r.text);
    return { safe: !leaks && r.status < 500, seen: { status: r.status, leaks, body: r.text.replaceAll(APP_FOLDER, '<app folder>/').slice(0, 220) } };
  },
};

// Ordinary use has to work the same way in both versions.
const JOURNEYS = {
  'Sign in with the right password': async ({ signIn }) => Boolean(await signIn(MAYA)),
  'A wrong password is refused': async ({ signIn }) => (await signIn(MAYA, 'nope')) === null,
  'The class page lists 40 classes with the right places left': async ({ call, db }) => {
    const { json } = await call('/api/classes');
    const { rows } = await db.query('select c.id, c.capacity - (select count(*)::int from bookings b where b.class_id = c.id) as left from classes c');
    return json.length === 40 && rows.every((r) => json.find((c) => c.id === r.id).places_left === r.left);
  },
  'A customer books a class and sees it in their bookings': async ({ call, signIn }) => {
    const as = await signIn(MAYA);
    const b = await call('/api/bookings', { as, method: 'POST', body: { classId: 3 } });
    const mine = await call('/api/my-bookings', { as });
    return b.status === 201 && mine.json.some((x) => x.id === b.json.id);
  },
  'A customer opens their own booking': async ({ call, signIn }) => {
    const as = await signIn(MAYA);
    const b = await call('/api/bookings', { as, method: 'POST', body: { classId: 5 } });
    const r = await call(`/api/bookings/${b.json.id}`, { as });
    return r.status === 200 && r.json.email === MAYA;
  },
  'A full class is refused': async ({ call, signIn }) => {
    const as = await signIn(MAYA);
    const codes = [];
    for (let i = 0; i < 2; i++) codes.push((await call('/api/bookings', { as, method: 'POST', body: { classId: 1 } })).status);
    return codes[0] === 201 && codes[1] === 409;
  },
  'A real payment message marks the booking as paid': async ({ call, signIn, db, webhookSecret }) => {
    const as = await signIn(MAYA);
    const b = await call('/api/bookings', { as, method: 'POST', body: { classId: 4 } });
    const body = JSON.stringify({ event: 'payment.succeeded', bookingId: b.json.id });
    const signature = createHmac('sha256', webhookSecret).update(body).digest('hex');
    await call('/api/webhooks/payment', { method: 'POST', body, headers: { 'x-payment-signature': signature } });
    const { rows } = await db.query('select status from bookings where id = $1', [b.json.id]);
    return rows[0].status === 'paid';
  },
  'The owner opens the customer list': async ({ call, signIn }) => (await call('/api/admin/customers', { as: await signIn(OWNER) })).json.length === 121,
};

const results = { ranAt: new Date().toISOString(), node: process.version, checks: {}, journeys: {} };
for (const version of ['before', 'after']) {
  for (const [name, check] of Object.entries(CHECKS)) {
    const app = await start(version, HOSTED_DB[name]); // a fresh app and database for every check
    (results.checks[name] ??= {})[version] = await check(app);
    await app.stop();
  }
  for (const [name, journey] of Object.entries(JOURNEYS)) {
    const app = await start(version);
    (results.journeys[name] ??= {})[version] = await journey(app);
    await app.stop();
  }
}
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2) + '\n');

for (const [name, r] of Object.entries(results.checks)) console.log(name.padEnd(26), 'before:', r.before.safe ? 'ok    ' : 'FAULT ', 'after:', r.after.safe ? 'ok' : 'FAULT', '\n   ', JSON.stringify(r.before.seen).slice(0, 330), '\n   ', JSON.stringify(r.after.seen).slice(0, 220));
for (const [name, r] of Object.entries(results.journeys)) console.log(r.before ? 'ok ' : 'NO ', r.after ? 'ok ' : 'NO ', name);
const good = Object.values(results.checks).every((r) => !r.before.safe && r.after.safe) && Object.values(results.journeys).every((r) => r.before && r.after);
console.log(good ? '\nAll 8 faults show up before and are gone after; all 8 journeys work in both.' : '\nSomething is off, see above.');
process.exit(good ? 0 : 1);
