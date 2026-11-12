import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesToHex, checkPassword, checkSession, hashPassword, makeSession, readCookie, safeEqual,
} from '../src/auth.js';

const env = { PASSWORD_SALT: 'aabbcc', SESSION_SECRET: 'x'.repeat(64) };
env.PASSWORD_HASH = bytesToHex(await hashPassword(env.PASSWORD_SALT, 'верный-пароль'));

test('верный пароль принимается, неверный и пустой — нет', async () => {
  assert.equal(await checkPassword('верный-пароль', env), true);
  assert.equal(await checkPassword('неверный', env), false);
  assert.equal(await checkPassword('', env), false);
  assert.equal(await checkPassword(undefined, env), false);
  assert.equal(await checkPassword('x'.repeat(201), env), false);
});

test('без секретов войти нельзя', async () => {
  assert.equal(await checkPassword('верный-пароль', {}), false);
  assert.equal(await checkSession('1.abc', {}, 0), false);
});

test('сессия: своя подходит, просроченная и подделанная — нет', async () => {
  const now = 1_800_000_000;
  const value = await makeSession(env, now);
  assert.equal(await checkSession(value, env, now), true);
  assert.equal(await checkSession(value, env, now + 91 * 86400), false);
  const [exp, sig] = value.split('.');
  assert.equal(await checkSession(`${Number(exp) + 1}.${sig}`, env, now), false);
  assert.equal(await checkSession(value, { SESSION_SECRET: 'y'.repeat(64) }, now), false);
  assert.equal(await checkSession('мусор', env, now), false);
});

test('safeEqual', () => {
  assert.equal(safeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
  assert.equal(safeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3])), false);
  assert.equal(safeEqual(new Uint8Array([1]), new Uint8Array([1, 2])), false);
  assert.equal(safeEqual(new Uint8Array(0), new Uint8Array(0)), false);
});

test('readCookie находит нужную cookie', () => {
  const req = new Request('https://x/', { headers: { Cookie: 'a=1; __Host-s=abc.def; b=2' } });
  assert.equal(readCookie(req, '__Host-s'), 'abc.def');
  assert.equal(readCookie(req, 'нет'), null);
});
