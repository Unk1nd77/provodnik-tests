// Вход: один пароль, подписанная cookie, ограничение попыток.
// Решение — docs/adr/0003-auth.md.

const enc = new TextEncoder();
const DAY = 86400;

export const COOKIE = '__Host-s';
export const SESSION_DAYS = 90;
export const GUARD_WINDOW = 15 * 60; // секунд
export const GUARD_IP_MAX = 5;       // неудач с одного адреса за окно
export const GUARD_DAY_MAX = 20;     // неудач всего за сутки UTC
const GLOBAL = '*';

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string' || !/^([0-9a-f]{2})+$/i.test(hex)) return new Uint8Array(0);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Сравнение за постоянное время для массивов одной длины.
export function safeEqual(a, b) {
  if (a.length !== b.length || a.length === 0) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

export async function hashPassword(salt, password) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${password}`));
  return new Uint8Array(digest);
}

export async function checkPassword(password, env) {
  if (!env.PASSWORD_SALT || !env.PASSWORD_HASH) return false;
  if (typeof password !== 'string' || password.length === 0 || password.length > 200) return false;
  const got = await hashPassword(env.PASSWORD_SALT, password);
  return safeEqual(got, hexToBytes(env.PASSWORD_HASH));
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

// Значение cookie: «срок.подпись». В базу ничего не пишется.
export async function makeSession(env, now) {
  const exp = now + SESSION_DAYS * DAY;
  return `${exp}.${b64url(await hmac(env.SESSION_SECRET, `s.${exp}`))}`;
}

export async function checkSession(value, env, now) {
  if (!value || !env.SESSION_SECRET) return false;
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp < now) return false;
  const expected = b64url(await hmac(env.SESSION_SECRET, `s.${exp}`));
  return safeEqual(enc.encode(expected), enc.encode(m[2]));
}

export function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function sessionCookie(value, maxAgeSeconds) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

// --- ограничение попыток ---

function dayStart(now) {
  return Math.floor(now / DAY) * DAY;
}

// true — вход разрешён.
export async function guardAllows(db, ip, now) {
  const { results } = await db
    .prepare('SELECT ip, fails, window_start FROM login_guard WHERE ip IN (?1, ?2)')
    .bind(ip, GLOBAL)
    .all();
  for (const r of results) {
    if (r.ip === GLOBAL) {
      if (r.window_start === dayStart(now) && r.fails >= GUARD_DAY_MAX) return false;
    } else if (now - r.window_start < GUARD_WINDOW && r.fails >= GUARD_IP_MAX) {
      return false;
    }
  }
  return true;
}

export async function guardFail(db, ip, now) {
  await db.batch([
    db.prepare(
      `INSERT INTO login_guard (ip, fails, window_start) VALUES (?1, 1, ?2)
       ON CONFLICT(ip) DO UPDATE SET
         fails = CASE WHEN ?2 - window_start >= ?3 THEN 1 ELSE fails + 1 END,
         window_start = CASE WHEN ?2 - window_start >= ?3 THEN ?2 ELSE window_start END`,
    ).bind(ip, now, GUARD_WINDOW),
    db.prepare(
      `INSERT INTO login_guard (ip, fails, window_start) VALUES (?1, 1, ?2)
       ON CONFLICT(ip) DO UPDATE SET
         fails = CASE WHEN window_start <> ?2 THEN 1 ELSE fails + 1 END,
         window_start = ?2`,
    ).bind(GLOBAL, dayStart(now)),
  ]);
}

export async function guardSuccess(db, ip) {
  await db.prepare('DELETE FROM login_guard WHERE ip = ?1').bind(ip).run();
}
