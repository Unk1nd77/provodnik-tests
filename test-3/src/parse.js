// Лёгкий разбор RSS и Atom: только нужные поля, без построения всего дерева.
// Почему так — docs/adr/0002-collect-queue.md (лимит 10 мс CPU на запуск).

export const MAX_ITEMS = 100;
export const SNIPPET_LEN = 300;

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–',
  laquo: '«', raquo: '»', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•',
};

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

// Текст элемента XML: CDATA как есть, остальное — с расшифровкой сущностей.
export function xmlText(raw) {
  if (raw == null) return null;
  let out = '';
  let last = 0;
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let m;
  while ((m = re.exec(raw))) {
    out += decodeEntities(raw.slice(last, m.index)) + m[1];
    last = re.lastIndex;
  }
  return out + decodeEntities(raw.slice(last));
}

// HTML → простой текст.
export function stripTags(html) {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]*>/g, ' '),
  ).replace(/\s+/g, ' ').trim();
}

function escapeTag(tag) {
  return tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const tagRe = new Map();

// Внутренность первого элемента <tag>…</tag> (самозакрытые <tag/> пропускаются).
function inner(block, tag) {
  let re = tagRe.get(tag);
  if (!re) {
    const t = escapeTag(tag);
    re = new RegExp(`<${t}(?:\\s[^>]*?)?(?<!/)>([\\s\\S]*?)</${t}>`, 'i');
    tagRe.set(tag, re);
  }
  const m = re.exec(block);
  return m ? m[1] : null;
}

function attrs(tagText) {
  const out = {};
  const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tagText))) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3]);
  return out;
}

// Ссылка Atom: <link rel="alternate" href="…"/> или <link href="…"/> без rel.
function atomLink(block) {
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(block))) {
    const a = attrs(m[0]);
    if (a.href && (!a.rel || a.rel === 'alternate')) return a.href;
  }
  return null;
}

// Только абсолютные http(s)-ссылки; относительные — от адреса ленты.
export function safeUrl(link, base) {
  if (!link) return null;
  try {
    const u = new URL(link.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function parseDate(raw) {
  if (!raw) return null;
  const ms = Date.parse(xmlText(raw).trim());
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function looksLikeFeed(text) {
  const head = text.slice(0, 2000).replace(/^﻿/, '');
  return /<rss[\s>]/i.test(head) || /<feed[\s>]/i.test(head) || /<rdf:RDF[\s>]/i.test(head);
}

function textField(block, ...tags) {
  for (const tag of tags) {
    const raw = inner(block, tag);
    if (raw != null) return xmlText(raw);
  }
  return null;
}

// → { title, siteUrl, items: [{ key, title, link, snippet, date }] } или null, если это не лента.
export function parseFeed(text, baseUrl) {
  if (!looksLikeFeed(text)) return null;

  const firstItem = text.search(/<(item|entry)[\s>]/i);
  const head = firstItem >= 0 ? text.slice(0, firstItem) : text;
  const feedTitle = stripTags(textField(head, 'title') || '') || new URL(baseUrl).hostname;
  const siteUrl = safeUrl(inner(head, 'link') ? xmlText(inner(head, 'link')) : atomLink(head), baseUrl);

  const items = [];
  const re = /<(item|entry)[\s>][\s\S]*?<\/\1>/gi;
  let m;
  while ((m = re.exec(text)) && items.length < MAX_ITEMS) {
    const b = m[0];
    const guid = textField(b, 'guid', 'id');
    const rawLink = inner(b, 'link') != null ? xmlText(inner(b, 'link')) : atomLink(b);
    let link = safeUrl(rawLink, baseUrl);
    if (!link && guid && /^https?:\/\//i.test(guid.trim())) link = safeUrl(guid, baseUrl);
    const title = stripTags(textField(b, 'title') || '') || '(без заголовка)';
    const date = parseDate(inner(b, 'pubDate') ?? inner(b, 'published') ?? inner(b, 'updated') ?? inner(b, 'dc:date'));
    // Анонсу нужно 300 знаков — чистим от разметки только начало текста (экономит CPU на полных статьях).
    let snippet = stripTags((textField(b, 'description', 'summary', 'content:encoded', 'content') || '').slice(0, 4000));
    if (snippet.length > SNIPPET_LEN) snippet = snippet.slice(0, SNIPPET_LEN - 1).trimEnd() + '…';
    const key = (guid && guid.trim()) || link || `${title}|${date ?? ''}`;
    items.push({ key: key.slice(0, 500), title: title.slice(0, 500), link, snippet, date });
  }
  return { title: feedTitle.slice(0, 200), siteUrl, items };
}

// Какие записи сохранять. items — в порядке документа.
// Первая загрузка — 10 самых свежих; дальше — новее прошлой самой свежей даты,
// а записи без даты — те, что стоят выше прошлой верхней записи.
export function pickNew(items, feed, now, firstLoad = 10, maxNew = 50) {
  const norm = items.map((it, i) => ({ ...it, i, d: it.date == null ? null : Math.min(it.date, now) }));
  const dates = norm.map((x) => x.d).filter((d) => d != null);
  const newestAt = dates.length ? Math.max(...dates) : feed.newest_at ?? null;
  const lastKey = items.length ? items[0].key : feed.last_key ?? null;

  let fresh;
  if (feed.last_key == null && feed.newest_at == null) {
    fresh = [...norm]
      .sort((a, b) => (b.d ?? -Infinity) - (a.d ?? -Infinity) || a.i - b.i)
      .slice(0, firstLoad);
  } else {
    // Записи с датой старше прошлой самой свежей не берём (сознательно, ADR 0002).
    // Без дат: всё, что выше прошлой верхней записи; если её в ленте уже нет — всё подряд,
    // дубли отсечёт UNIQUE(feed_id, key).
    const idx = norm.findIndex((x) => x.key === feed.last_key);
    fresh = norm.filter((x) =>
      x.d != null && feed.newest_at != null ? x.d > feed.newest_at : idx === -1 || x.i < idx,
    ).slice(0, maxNew);
  }
  return {
    fresh: fresh.map(({ key, title, link, snippet, d }) => ({ key, title, link, snippet, publishedAt: d ?? now })),
    lastKey,
    newestAt,
  };
}
