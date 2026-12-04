import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { looksLikeFeed, parseFeed, pickNew, safeUrl, stripTags } from '../src/parse.js';

const rss = fs.readFileSync(new URL('./fixtures/rss.xml', import.meta.url), 'utf8');
const atom = fs.readFileSync(new URL('./fixtures/atom.xml', import.meta.url), 'utf8');
const NOW = Date.parse('2026-11-12T00:00:00Z') / 1000;

test('RSS: заголовки, ссылки, анонс без разметки', () => {
  const f = parseFeed(rss, 'https://blog.example/feed');
  assert.equal(f.title, 'Пробный блог & заметки');
  assert.equal(f.siteUrl, 'https://blog.example/');
  assert.equal(f.items.length, 3);
  assert.deepEqual(
    f.items.map((i) => [i.key, i.title, i.link]),
    [
      ['post-3', 'Третья статья', 'https://blog.example/3'],
      ['post-2', 'Вторая', 'https://blog.example/2'],
      ['Опасная ссылка|' + Date.parse('2026-11-09T10:00:00Z') / 1000, 'Опасная ссылка', null],
    ],
  );
  assert.equal(f.items[0].snippet, 'Текст «третьей» статьи');
  assert.equal(f.items[1].snippet, 'Вторая статья');
});

test('Atom: ссылка alternate, запись без даты', () => {
  const f = parseFeed(atom, 'https://atom.example/feed.xml');
  assert.equal(f.title, 'Atom-блог');
  assert.equal(f.siteUrl, 'https://atom.example/');
  assert.equal(f.items[0].link, 'https://atom.example/b');
  assert.equal(f.items[0].date, null);
  assert.equal(f.items[1].link, 'https://atom.example/a');
  assert.equal(f.items[1].key, 'tag:atom.example,2026:a');
});

test('не лента — null', () => {
  assert.equal(looksLikeFeed('<!doctype html><html><head><title>x</title></head></html>'), false);
  assert.equal(parseFeed('<html></html>', 'https://x.example/'), null);
});

test('safeUrl пропускает только http(s)', () => {
  assert.equal(safeUrl('javascript:alert(1)', 'https://x.example/'), null);
  assert.equal(safeUrl('data:text/html,1', 'https://x.example/'), null);
  assert.equal(safeUrl('/a', 'https://x.example/b/'), 'https://x.example/a');
  assert.equal(safeUrl('не ссылка'), null);
});

test('stripTags убирает скрипты и теги', () => {
  assert.equal(stripTags('<p>a <script>x()</script><b>b</b></p>'), 'a b');
});

const item = (key, date) => ({ key, title: key, link: null, snippet: '', date });

test('первая загрузка — 10 самых свежих', () => {
  const items = Array.from({ length: 30 }, (_, i) => item(`k${i}`, NOW - i * 3600));
  const r = pickNew(items, { last_key: null, newest_at: null }, NOW);
  assert.equal(r.fresh.length, 10);
  assert.equal(r.fresh[0].key, 'k0');
  assert.equal(r.lastKey, 'k0');
  assert.equal(r.newestAt, NOW);
});

test('повторная проверка: только новее прошлой даты', () => {
  const feed = { last_key: 'k0', newest_at: NOW - 100 };
  const items = [item('new', NOW - 10), item('k0', NOW - 100), item('old', NOW - 5000)];
  const r = pickNew(items, feed, NOW);
  assert.deepEqual(r.fresh.map((x) => x.key), ['new']);
});

test('ничего нового — ничего не добавляем', () => {
  const feed = { last_key: 'k0', newest_at: NOW - 100 };
  assert.equal(pickNew([item('k0', NOW - 100), item('k1', NOW - 200)], feed, NOW).fresh.length, 0);
});

test('записи без дат: новыми считаются те, что выше прошлой верхней', () => {
  const feed = { last_key: 'b', newest_at: null };
  const r = pickNew([item('c', null), item('b', null), item('a', null)], feed, NOW);
  assert.deepEqual(r.fresh.map((x) => x.key), ['c']);
  assert.equal(r.fresh[0].publishedAt, NOW);
});

test('дата из будущего не опережает «сейчас»', () => {
  const r = pickNew([item('f', NOW + 86400)], { last_key: null, newest_at: null }, NOW);
  assert.equal(r.fresh[0].publishedAt, NOW);
});

test('записи без дат: прошлой верхней в ленте нет — берём всё (дубли отсечёт база)', () => {
  const feed = { last_key: 'gone', newest_at: null };
  const r = pickNew([item('c', null), item('b', null)], feed, NOW);
  assert.deepEqual(r.fresh.map((x) => x.key), ['c', 'b']);
});
