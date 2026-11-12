// Сбор лент: добавление ленты и проверка по расписанию.
// Устройство — docs/adr/0002-collect-queue.md.

import { parseFeed, pickNew, safeUrl } from './parse.js';

export const PER_RUN = 1;             // лент за один запуск: на Cloudflare одна лента ≈9 мс CPU из 10 (замер вехи 1)
export const INTERVAL = 30 * 60;      // секунд между проверками ленты
export const FAIL_MARK = 3;           // ошибок подряд до пометки
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const FIRST_LOAD = 10;
const ROWS_PER_INSERT = 10;           // 6 параметров на строку; в D1 до 100 параметров на запрос
const UA = 'Chitalka/1.0 (personal RSS reader)';

export class FeedError extends Error {}

function charsetOf(contentType, firstBytes) {
  const fromHeader = /charset="?([\w-]+)/i.exec(contentType || '');
  if (fromHeader) return fromHeader[1];
  const decl = /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(String.fromCharCode(...firstBytes));
  return decl ? decl[1] : 'utf-8';
}

function decode(bytes, contentType) {
  const charset = charsetOf(contentType, bytes.subarray(0, 200));
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

async function readLimited(res) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new FeedError('Лента больше 2 МБ');
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new FeedError('Лента больше 2 МБ');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

// → { notModified: true } или { text, etag, lastModified }
export async function download(url, { etag, lastModified } = {}) {
  const headers = { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' };
  if (etag) headers['if-none-match'] = etag;
  if (lastModified) headers['if-modified-since'] = lastModified;
  let res;
  try {
    res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new FeedError(err && err.name === 'TimeoutError' ? 'Сайт не ответил за 15 секунд' : 'Сайт недоступен');
  }
  if (res.status === 304) return { notModified: true };
  if (!res.ok) {
    await res.body?.cancel();
    throw new FeedError(`Сайт ответил ошибкой ${res.status}`);
  }
  const bytes = await readLimited(res);
  return {
    text: decode(bytes, res.headers.get('content-type')),
    etag: res.headers.get('etag'),
    lastModified: res.headers.get('last-modified'),
  };
}

// Запросы на запись статей; выполняются вместе с обновлением ленты одним batch (всё или ничего).
function articleStatements(db, feedId, articles) {
  const out = [];
  for (let i = 0; i < articles.length; i += ROWS_PER_INSERT) {
    const part = articles.slice(i, i + ROWS_PER_INSERT);
    const values = part.map(() => '(?, ?, ?, ?, ?, ?, 0)').join(', ');
    const params = part.flatMap((a) => [feedId, a.key, a.title, a.link, a.snippet, a.publishedAt]);
    out.push(
      db.prepare(`INSERT OR IGNORE INTO articles (feed_id, key, title, link, snippet, published_at, is_read) VALUES ${values}`)
        .bind(...params),
    );
  }
  return out;
}

// Добавить ленту по прямой ссылке. Ленту по адресу сайта ищет веха 3.
export async function addFeed(env, rawUrl, now) {
  const url = safeUrl(rawUrl);
  if (!url) throw new FeedError('Нужна ссылка, начинающаяся с http:// или https://');
  const existing = await env.DB.prepare('SELECT id FROM feeds WHERE url = ?1').bind(url).first();
  if (existing) throw new FeedError('Эта лента уже добавлена');

  const got = await download(url);
  const feed = parseFeed(got.text, url);
  if (!feed) throw new FeedError('По этой ссылке нет RSS- или Atom-ленты');

  const { fresh, lastKey, newestAt } = pickNew(feed.items, { last_key: null, newest_at: null }, now, FIRST_LOAD);
  // Сначала лента без last_key/newest_at: если статьи не запишутся, следующая проверка снова будет первой загрузкой.
  const row = await env.DB
    .prepare(
      `INSERT INTO feeds (url, site_url, title, next_check_at, etag, last_modified, last_ok_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7) RETURNING id`,
    )
    .bind(url, feed.siteUrl, feed.title, now + INTERVAL, got.etag, got.lastModified, now)
    .first();
  await env.DB.batch([
    ...articleStatements(env.DB, row.id, fresh),
    env.DB.prepare('UPDATE feeds SET last_key = ?2, newest_at = ?3 WHERE id = ?1').bind(row.id, lastKey, newestAt),
  ]);
  return { id: row.id, title: feed.title, added: fresh.length };
}

// Одна лента. Перед запросом — отметка «+1 ошибка, следующая проверка через 30 мин»:
// если запуск прервут по лимиту CPU, ошибка так и останется засчитанной.
export async function checkFeed(env, feed, now) {
  await env.DB
    .prepare('UPDATE feeds SET next_check_at = ?2, fail_count = fail_count + 1 WHERE id = ?1')
    .bind(feed.id, now + INTERVAL)
    .run();
  try {
    const got = await download(feed.url, { etag: feed.etag, lastModified: feed.last_modified });
    if (got.notModified) {
      await env.DB.prepare('UPDATE feeds SET fail_count = 0, last_error = NULL, last_ok_at = ?2 WHERE id = ?1')
        .bind(feed.id, now).run();
      return { id: feed.id, added: 0 };
    }
    const parsed = parseFeed(got.text, feed.url);
    if (!parsed) throw new FeedError('По ссылке больше нет ленты');
    const { fresh, lastKey, newestAt } = pickNew(parsed.items, feed, now, FIRST_LOAD);
    await env.DB.batch([
      ...articleStatements(env.DB, feed.id, fresh),
      env.DB
        .prepare(
          `UPDATE feeds SET fail_count = 0, last_error = NULL, last_ok_at = ?2, etag = ?3, last_modified = ?4,
             last_key = ?5, newest_at = ?6 WHERE id = ?1`,
        )
        .bind(feed.id, now, got.etag, got.lastModified, lastKey, newestAt),
    ]);
    return { id: feed.id, added: fresh.length };
  } catch (err) {
    const message = err instanceof FeedError ? err.message : 'Не удалось разобрать ленту';
    if (!(err instanceof FeedError)) console.error('feed', feed.id, err);
    await env.DB.prepare('UPDATE feeds SET last_error = ?2 WHERE id = ?1').bind(feed.id, message).run();
    return { id: feed.id, error: message };
  }
}

// Запуск по расписанию: самые «просроченные» ленты, по одной.
export async function collectDue(env, now) {
  const { results } = await env.DB
    .prepare('SELECT * FROM feeds WHERE next_check_at <= ?1 ORDER BY next_check_at LIMIT ?2')
    .bind(now, PER_RUN)
    .all();
  const report = [];
  for (const feed of results) {
    try {
      report.push(await checkFeed(env, feed, now));
    } catch (err) {
      // Сбой базы при записи ошибки — не повод бросать остальные ленты запуска.
      console.error('collect', feed.id, err);
      report.push({ id: feed.id, error: 'сбой записи' });
    }
  }
  return report;
}
