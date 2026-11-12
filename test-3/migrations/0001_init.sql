-- Таблицы читалки. Время везде — секунды Unix.

CREATE TABLE feeds (
  id            INTEGER PRIMARY KEY,
  url           TEXT NOT NULL UNIQUE,        -- адрес RSS/Atom-ленты
  site_url      TEXT,                        -- адрес сайта
  title         TEXT NOT NULL,
  next_check_at INTEGER NOT NULL,            -- когда проверить снова
  etag          TEXT,                        -- для ответа 304
  last_modified TEXT,
  last_key      TEXT,                        -- ключ верхней записи при прошлой проверке
  newest_at     INTEGER,                     -- самая свежая дата записи при прошлой проверке
  fail_count    INTEGER NOT NULL DEFAULT 0,  -- ошибок подряд; 3 и больше — пометка
  last_error    TEXT,
  last_ok_at    INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX feeds_due ON feeds(next_check_at);

CREATE TABLE articles (
  id           INTEGER PRIMARY KEY,
  feed_id      INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  key          TEXT NOT NULL,               -- guid, иначе ссылка, иначе заголовок+дата
  title        TEXT NOT NULL,
  link         TEXT,
  snippet      TEXT,                        -- до 300 знаков, без разметки
  published_at INTEGER NOT NULL,
  is_read      INTEGER NOT NULL DEFAULT 0,
  is_starred   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (feed_id, key)
);
CREATE INDEX articles_unread  ON articles(published_at DESC) WHERE is_read = 0;
CREATE INDEX articles_starred ON articles(published_at DESC) WHERE is_starred = 1;

-- Неудачные попытки входа: по адресу и общий счётчик за сутки (ip = '*').
CREATE TABLE login_guard (
  ip           TEXT PRIMARY KEY,
  fails        INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
