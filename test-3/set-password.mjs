// Задаёт пароль читалки. Запускаете вы сами:
//   npm run password         — для читалки в интернете (секреты Cloudflare)
//   npm run password:local   — для проверки на этом компьютере (.dev.vars)
// Пароль придумывает программа и показывает один раз — сохраните его в менеджере паролей.
// Старый пароль и все входы на устройствах после этого перестают работать.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { hashPassword, bytesToHex } from './src/auth.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function randomPassword() {
  const limit = 256 - (256 % ALPHABET.length); // без перекоса
  const out = [];
  while (out.length < 24) {
    for (const b of crypto.getRandomValues(new Uint8Array(64))) {
      if (b < limit && out.length < 24) out.push(ALPHABET[b % ALPHABET.length]);
    }
  }
  return out.join('').match(/.{6}/g).join('-');
}

const randomHex = (n) => bytesToHex(crypto.getRandomValues(new Uint8Array(n)));

const password = randomPassword();
const secrets = {
  PASSWORD_SALT: randomHex(16),
  SESSION_SECRET: randomHex(32),
};
secrets.PASSWORD_HASH = bytesToHex(await hashPassword(secrets.PASSWORD_SALT, password));

if (process.argv.includes('--local')) {
  const lines = [
    `# Только для проверки на этом компьютере. В гит не попадает (.gitignore).`,
    `# Пароль для локальной проверки: ${password}`,
    ...Object.entries(secrets).map(([k, v]) => `${k}=${v}`),
  ];
  fs.writeFileSync('.dev.vars', lines.join('\n') + '\n', { mode: 0o600 });
  console.log('Записано в .dev.vars. Пароль для локальной проверки:', password);
} else {
  for (const [name, value] of Object.entries(secrets)) {
    const r = spawnSync('wrangler', ['secret', 'put', name], {
      input: value,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    if (r.status !== 0) {
      console.error(`Не удалось записать ${name}. Пароль не изменён полностью — запустите ещё раз.`);
      process.exit(1);
    }
  }
  console.log('\nГотово. Ваш пароль (показывается один раз, сохраните его):\n');
  console.log('   ', password, '\n');
}
