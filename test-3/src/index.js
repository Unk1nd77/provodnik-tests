// Точка входа Worker'а: запросы страницы к /api/* и запуск по расписанию.

import {
  COOKIE, SESSION_DAYS, checkPassword, checkSession, guardAllows, guardFail, guardSuccess,
  makeSession, readCookie, sessionCookie,
} from './auth.js';
import { FAIL_MARK, FeedError, addFeed, collectDue } from './collect.js';

const nowSec = () => Math.floor(Date.now() / 1000);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, url);
    } catch (err) {
      console.error('api error', err);
      return json({ error: 'Внутренняя ошибка' }, 500);
    }
  },

  async scheduled(event, env) {
    await collectDue(env, nowSec());
  },
};

async function api(request, env, url) {
  const { pathname: path } = url;
  const method = request.method;

  // Изменяющие запросы — только со своей страницы.
  if (method !== 'GET' && method !== 'HEAD' && request.headers.get('Origin') !== url.origin) {
    return json({ error: 'Запрос не с этой страницы' }, 403);
  }

  if (path === '/api/login' && method === 'POST') return login(request, env);
  if (path === '/api/logout' && method === 'POST') {
    return new Response(null, { status: 204, headers: { 'set-cookie': sessionCookie('', 0) } });
  }

  if (!(await checkSession(readCookie(request, COOKIE), env, nowSec()))) {
    return json({ error: 'Нужен вход' }, 401);
  }

  if (path === '/api/me' && method === 'GET') return json({ ok: true });

  if (path === '/api/feeds' && method === 'GET') {
    const { results } = await env.DB
      .prepare('SELECT id, title, url, site_url, fail_count, last_error, last_ok_at FROM feeds ORDER BY title COLLATE NOCASE')
      .all();
    return json({ feeds: results, failMark: FAIL_MARK });
  }

  if (path === '/api/feeds' && method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Неверный запрос' }, 400);
    }
    try {
      return json(await addFeed(env, String(body?.url || ''), nowSec()), 201);
    } catch (err) {
      if (err instanceof FeedError) return json({ error: err.message }, 422);
      throw err;
    }
  }

  if (path === '/api/articles' && method === 'GET') {
    const { results } = await env.DB
      .prepare(
        `SELECT a.id, a.title, a.link, a.snippet, a.published_at, a.is_read, a.is_starred, f.title AS feed_title
         FROM articles a JOIN feeds f ON f.id = a.feed_id
         WHERE a.is_read = 0 ORDER BY a.published_at DESC LIMIT 200`,
      )
      .all();
    return json({ articles: results });
  }

  return json({ error: 'Не найдено' }, 404);
}

async function login(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = nowSec();
  if (!(await guardAllows(env.DB, ip, now))) {
    return json({ error: 'Слишком много неудачных попыток. Попробуйте позже.' }, 429);
  }
  let password;
  try {
    password = (await request.json())?.password;
  } catch {
    return json({ error: 'Неверный запрос' }, 400);
  }
  if (!(await checkPassword(password, env))) {
    await guardFail(env.DB, ip, now);
    return json({ error: 'Неверный пароль' }, 401);
  }
  await guardSuccess(env.DB, ip);
  const value = await makeSession(env, now);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(value, SESSION_DAYS * 86400) });
}
