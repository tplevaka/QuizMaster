import express from 'express';
import { installQuizzes } from './quizzes.mjs';
import { connectDatabase } from './database.mjs';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const derive = promisify(scrypt);
const ttl = 7 * 24 * 60 * 60 * 1000;
const fingerprint = token => createHash('sha256').update(token).digest('hex');
const publicUser = ({ id, name, email, avatar }) => ({ id, name, email, avatar: avatar ?? null });

export async function createApp({ remote, database = ':memory:', secure = false } = {}) {
  const db = await connectDatabase(database, remote);
  await db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL, password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  `);
  if (!(await db.all('PRAGMA table_info(users)')).some(column => column.name === 'avatar')) {
    await db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
  }
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '384kb' }));
  app.use('/api/auth', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['POST', 'PATCH'].includes(req.method) && !req.is('application/json')) {
      return res.status(415).json({ message: 'Expected application/json' });
    }
    next();
  });
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
  const byEmail = email => db.get('SELECT * FROM users WHERE email = ?', email);
  const removeSession = tokenHash => db.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash);

  function tokenFor(req) {
    const match = /(?:^|;\s*)quiz_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie ?? '');
    return match?.[1];
  }

  async function openSession(req, res, user) {
    const previous = tokenFor(req);
    const token = randomBytes(32).toString('base64url');
    await db.run('DELETE FROM sessions WHERE expires_at <= ?', Date.now());
    if (previous) await removeSession(fingerprint(previous));
    await db.run('INSERT INTO sessions VALUES (?, ?, ?)', fingerprint(token), user.id, Date.now() + ttl);
    res.cookie('quiz_session', token, { ...cookieOptions, maxAge: ttl });
  }

  function credentials(body) {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body?.password;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    if (typeof password !== 'string' || password.length < 8 || password.length > 64) return null;
    return { email, password };
  }

  app.get('/api/health', async (_req, res) => {
    await db.get('SELECT 1');
    return res.json({ status: 'ok' });
  });

  app.post('/api/auth/register', async (req, res) => {
    const account = credentials(req.body);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!account || !name || name.length > 32) return res.status(400).json({ message: 'Invalid registration data' });
    const salt = randomBytes(16).toString('hex');
    const hash = await derive(account.password, salt, 64);
    const insert = await db.run('INSERT INTO users (name,email,salt,password_hash) VALUES (?,?,?,?) ON CONFLICT(email) DO NOTHING', name, account.email, salt, hash.toString('hex'));
    if (!insert.changes) {
      return res.status(409).json({ message: 'Email already registered' });
    }
    const user = await byEmail(account.email);
    await openSession(req, res, user);
    return res.status(201).json(publicUser(user));
  });

  app.post('/api/auth/login', async (req, res) => {
    const account = credentials(req.body);
    if (!account) return res.status(400).json({ message: 'Invalid login data' });
    const user = await byEmail(account.email);
    const hash = await derive(account.password, user?.salt ?? 'invalid-account', 64);
    const expected = user ? Buffer.from(user.password_hash, 'hex') : Buffer.alloc(64);
    if (!timingSafeEqual(hash, expected) || !user) return res.status(401).json({ message: 'Invalid email or password' });
    await openSession(req, res, user);
    return res.json(publicUser(user));
  });

  async function currentUser(req) {
    const token = tokenFor(req);
    return token && db.get(
      'SELECT u.id,u.name,u.email,u.avatar FROM sessions AS s JOIN users AS u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?',
      fingerprint(token), Date.now(),
    );
  }

  app.get('/api/auth/me', async (req, res) => {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ message: 'Sign in required' });
    return res.json(publicUser(user));
  });

  app.patch('/api/auth/me', async (req, res) => {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ message: 'Sign in required' });
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const avatar = typeof req.body?.avatar === 'string' ? req.body.avatar.trim() : '';
    if (!name || name.length > 32 || avatar.length > 2048) {
      return res.status(400).json({ message: 'Invalid profile data' });
    }
    if (avatar) {
      try {
        const url = new URL(avatar);
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
      } catch {
        return res.status(400).json({ message: 'Avatar must be a valid HTTPS URL' });
      }
    }
    await db.run('UPDATE users SET name=?, avatar=? WHERE id=?', name, avatar || null, user.id);
    return res.json(publicUser({ ...user, name, avatar:avatar || null }));
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = tokenFor(req);
    if (token) await removeSession(fingerprint(token));
    res.clearCookie('quiz_session', cookieOptions);
    return res.sendStatus(204);
  });

  await installQuizzes(app, db, currentUser);
  app.get('/api/docs', (_req, res) => {
    res.sendFile(fileURLToPath(new URL('../frontend/api-docs.html', import.meta.url)));
  });
  app.use(express.static(fileURLToPath(new URL('../frontend/', import.meta.url))));

  app.use((err, _req, res, _next) => {
    const status = err.status === 400 || err.status === 413 ? err.status : 500;
    return res.status(status).json({ message: status === 500 ? 'Server error' : 'Invalid request body' });
  });
  return { app, close: () => db.close() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { app } = await createApp({
    remote: process.env.TURSO_DATABASE_URL && {
      url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN,
    },
    database: process.env.QUIZ_DATABASE ?? 'quizmaster.sqlite',
    secure: process.env.NODE_ENV === 'production',
  });
  app.listen(Number(process.env.PORT ?? 3000), process.env.QUIZ_HOST ?? '127.0.0.1');
}
