// The same app after the health check, with all eight faults fixed.
import express from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { hashPassword } from '../shared/db.js';

const SESSION_DAYS = 7;
const MAX_WRONG_PASSWORDS = 5;

const sameText = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const wholeNumber = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);

export function createApp({ db, webDir, webhookSecret, log = console.error }) {
  const app = express();
  app.disable('x-powered-by');
  // Only our own files may run or load, and no other site may show this page inside theirs.
  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  app.use(express.json({ limit: '20kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
  app.use(express.static(webDir));

  const signedIn = async (req, res, next) => {
    const token = /(?:^|; )session=([a-f0-9]{48})/.exec(req.headers.cookie || '')?.[1];
    const { rows } = token
      ? await db.query('select c.id, c.name, c.role from sessions s join customers c on c.id = s.customer_id where s.token = $1 and s.expires_at > now()', [token])
      : { rows: [] };
    if (!rows[0]) return res.status(401).json({ error: 'Please sign in' });
    req.customer = rows[0];
    next();
  };
  const ownerOnly = (req, res, next) => (req.customer.role === 'owner' ? next() : res.status(403).json({ error: 'Only the studio owner can open this' }));

  app.post('/api/sign-in', async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const { rows: [f] } = await db.query(`select count(*)::int as n from failed_sign_ins where email = $1 and at > now() - interval '15 minutes'`, [email]);
    if (f.n >= MAX_WRONG_PASSWORDS) return res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' });
    const { rows: [c] } = await db.query('select * from customers where email = $1', [email]);
    const salt = c ? c.password_hash.split(':')[0] : 'no-such-account';
    const ok = sameText(hashPassword(password, salt), c?.password_hash ?? '');
    if (!ok) {
      await db.query('insert into failed_sign_ins (email) values ($1)', [email]);
      return res.status(401).json({ error: 'Wrong email or password' });
    }
    await db.query('delete from failed_sign_ins where email = $1', [email]);
    const token = randomBytes(24).toString('hex');
    await db.query(`insert into sessions (token, customer_id, expires_at) values ($1,$2, now() + $3 * interval '1 day')`, [token, c.id, SESSION_DAYS]);
    res.cookie('session', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: SESSION_DAYS * 864e5 });
    res.json({ name: c.name, role: c.role });
  });

  app.get('/api/classes', async (req, res) => {
    const { rows } = await db.query(`
      select c.id, c.title, c.starts_at, c.capacity, c.price_cents, t.name as teacher,
             c.capacity - count(b.id)::int as places_left
      from classes c join teachers t on t.id = c.teacher_id left join bookings b on b.class_id = c.id
      group by c.id, t.name order by c.starts_at`);
    res.json(rows);
  });

  app.post('/api/bookings', signedIn, async (req, res) => {
    const classId = wholeNumber(req.body?.classId);
    if (!classId) return res.status(400).json({ error: 'Choose a class first' });
    const result = await db.transaction(async (tx) => {
      // Lock the class row, so two people can't both take the last place.
      const { rows: [c] } = await tx.query('select * from classes where id = $1 for update', [classId]);
      if (!c) return { status: 404, body: { error: 'This class no longer exists' } };
      const { rows: [t] } = await tx.query('select count(*)::int as n from bookings where class_id = $1', [classId]);
      if (t.n >= c.capacity) return { status: 409, body: { error: 'This class is full' } };
      const { rows: [b] } = await tx.query('insert into bookings (customer_id, class_id, amount_cents) values ($1,$2,$3) returning id, status, amount_cents', [req.customer.id, c.id, c.price_cents]);
      return { status: 201, body: b };
    });
    res.status(result.status).json(result.body);
  });

  app.get('/api/my-bookings', signedIn, async (req, res) => {
    const { rows } = await db.query('select b.id, b.status, b.amount_cents, c.title, c.starts_at from bookings b join classes c on c.id = b.class_id where b.customer_id = $1 order by c.starts_at', [req.customer.id]);
    res.json(rows);
  });

  app.get('/api/bookings/:id', signedIn, async (req, res) => {
    const id = wholeNumber(req.params.id);
    const { rows } = id
      ? await db.query(`select b.id, b.status, b.amount_cents, c.title, c.starts_at, u.name, u.email, u.phone from bookings b join classes c on c.id = b.class_id join customers u on u.id = b.customer_id where b.id = $1 and (b.customer_id = $2 or $3 = 'owner')`, [id, req.customer.id, req.customer.role])
      : { rows: [] };
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  });

  // The payment page is opened from here, so the provider's secret key never reaches the browser.
  app.post('/api/bookings/:id/checkout', signedIn, async (req, res) => {
    const id = wholeNumber(req.params.id);
    const { rows } = id ? await db.query('select id from bookings where id = $1 and customer_id = $2', [id, req.customer.id]) : { rows: [] };
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json({ message: 'The payment page opens here in a live app.' });
  });

  app.get('/api/admin/customers', signedIn, ownerOnly, async (req, res) => {
    const { rows } = await db.query('select id, name, email, phone, role from customers order by name');
    res.json(rows);
  });

  app.post('/api/webhooks/payment', async (req, res) => {
    const expected = createHmac('sha256', webhookSecret).update(req.rawBody ?? '').digest('hex');
    if (!sameText(req.headers['x-payment-signature'] ?? '', expected)) return res.status(401).json({ error: 'Not from the payment provider' });
    const id = wholeNumber(req.body?.bookingId);
    if (req.body?.event === 'payment.succeeded' && id) await db.query(`update bookings set status = 'paid' where id = $1`, [id]);
    res.json({ received: true });
  });

  app.use((err, req, res, next) => {
    const ref = randomUUID().slice(0, 8);
    log(ref, err.message);
    res.status(err.status >= 400 && err.status < 500 ? err.status : 500).json({ error: `Something went wrong. Reference: ${ref}` });
  });
  return app;
}
