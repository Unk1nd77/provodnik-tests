// Интерфейс читалки. Все данные — через /api/*, без входа сервер их не отдаёт.

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    credentials: 'same-origin',
  });
  if (res.status === 401 && path !== '/api/login') {
    show('login');
    throw new Error('Нужен вход');
  }
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error((body && body.error) || `Ошибка ${res.status}`);
  return body;
}

function show(id) {
  for (const s of ['login', 'reader']) $(s).hidden = s !== id;
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('password').value }) });
    $('password').value = '';
    await start();
  } catch (err) {
    $('login-error').textContent = err.message;
  }
});

$('logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  show('login');
});

const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// Только текст через textContent — разметка из лент в страницу не попадает.
function articleItem(a) {
  const li = document.createElement('li');
  const title = document.createElement(a.link ? 'a' : 'span');
  title.textContent = a.title;
  if (a.link) {
    title.href = a.link;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
  }
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = `${a.feed_title} · ${dateFmt.format(new Date(a.published_at * 1000))}`;
  li.append(title, meta);
  if (a.snippet) {
    const p = document.createElement('p');
    p.className = 'snippet';
    p.textContent = a.snippet;
    li.append(p);
  }
  return li;
}

async function loadArticles() {
  const { articles } = await api('/api/articles');
  $('articles').replaceChildren(...articles.map(articleItem));
  $('empty').hidden = articles.length > 0;
}

$('add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const status = $('add-status');
  status.className = 'note';
  status.textContent = 'Добавляю…';
  try {
    const r = await api('/api/feeds', { method: 'POST', body: JSON.stringify({ url: $('feed-url').value }) });
    status.textContent = `Добавлено: «${r.title}», статей: ${r.added}.`;
    $('feed-url').value = '';
    await loadArticles();
  } catch (err) {
    status.className = 'note error';
    status.textContent = err.message;
  }
});

async function start() {
  try {
    await api('/api/me');
  } catch {
    show('login');
    return;
  }
  show('reader');
  await loadArticles().catch((err) => {
    $('empty').hidden = false;
    $('empty').textContent = err.message;
  });
}

start();
