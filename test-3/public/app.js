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

async function start() {
  try {
    await api('/api/me');
    show('reader');
  } catch {
    show('login');
  }
}

start();
