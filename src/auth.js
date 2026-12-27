import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { HttpError } from './store.js';

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
// Compared against when the email is unknown, so login timing does not reveal accounts.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

export async function seedAdmin(db, email, password) {
  if (!email || !password) return;
  await db.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,'Admin','admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = $2`,
    [email.trim().toLowerCase(), await bcrypt.hash(password, 10)],
  );
}

export function createAuth(db, secret) {
  const session = async (user) => {
    const id = randomUUID();
    await db.query('DELETE FROM sessions WHERE expires_at <= now()');
    await db.query("INSERT INTO sessions (id,user_id,expires_at) VALUES ($1,$2,now()+interval '1 day')", [
      id,
      user.id,
    ]);
    return {
      token: jwt.sign({ sub: String(user.id), jti: id }, secret, { algorithm: 'HS256', expiresIn: '1d' }),
      user: publicUser(user),
    };
  };

  const credentials = (body) => {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    return { email, password };
  };

  return {
    async signup(body) {
      const { email, password } = credentials(body);
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new HttpError(400, 'Enter a valid email address');
      if (password.length < 8 || Buffer.byteLength(password) > 72)
        throw new HttpError(400, 'Password must be 8 to 72 characters');
      if (!name || name.length > 40) throw new HttpError(400, 'Name must be 1 to 40 characters');
      // Role is never read from the request: everyone who signs up is a fan.
      const { rows } = await db.query(
        `INSERT INTO users (email, password_hash, name) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING *`,
        [email, await bcrypt.hash(password, 10), name],
      );
      if (!rows.length) throw new HttpError(409, 'That email is already registered');
      return session(rows[0]);
    },

    async login(body) {
      const { email, password } = credentials(body);
      const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email]);
      const ok = await bcrypt.compare(password, rows[0]?.password_hash ?? DUMMY_HASH);
      if (!rows.length || !ok) throw new HttpError(401, 'Wrong email or password');
      return session(rows[0]);
    },

    /** Middleware. The role comes from the database, never from the token or client. */
    require(role) {
      return async (req, _res, next) => {
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const token = bearer ?? /(?:^|; *)kb_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
        if (!bearer && token && req.method !== 'GET' && req.get('X-Krikbuzz') !== 'browser')
          throw new HttpError(403, 'Browser request header required');
        let payload;
        try {
          payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
        } catch {
          throw new HttpError(401, 'Please log in');
        }
        if (!payload.jti) throw new HttpError(401, 'Please log in again');
        const { rows } = await db.query(
          'SELECT u.id,u.email,u.name,u.role FROM users u JOIN sessions s ON s.user_id=u.id WHERE u.id=$1 AND s.id=$2 AND s.expires_at>now()',
          [Number(payload.sub), payload.jti],
        );
        req.sessionId = payload.jti;
        if (!rows.length) throw new HttpError(401, 'Please log in');
        if (role && rows[0].role !== role) throw new HttpError(403, `${role} role required`);
        req.user = rows[0];
        next();
      };
    },
  };
}
