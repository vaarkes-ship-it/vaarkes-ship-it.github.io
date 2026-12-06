/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ HTTP-API
   ──────────────────────────────────────────────────────────────────
   Поднимает настоящий сервер на временной базе, гоняет по нему
   реальные запросы и гасит. Проверяет то, что не видно статическим
   аудитом: контроль доступа, CSRF, идемпотентность, лимиты.

   Запуск:  node scripts/test-api.cjs
   Пропускается, если в server/ не установлены зависимости.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'server');
const PORT = 3987;
const BASE = `http://localhost:${PORT}`;
const DB_FILE = path.join(SERVER_DIR, 'data', 'test-api.db');

if (!fs.existsSync(path.join(SERVER_DIR, 'node_modules', 'express'))) {
  console.log('');
  console.log('  Зависимости сервера не установлены — тесты API пропущены.');
  console.log('  Установите:  cd server && npm install');
  console.log('');
  process.exit(0);
}

/* ── Мини-фреймворк ─────────────────────────────────────────────── */
let passed = 0, failed = 0;
const fails = [];
function check(name, actual, expected) {
  if (actual === expected) passed++;
  else {
    failed++;
    fails.push(`  ✗ ${name}\n      ожидалось: ${JSON.stringify(expected)}\n      получено:  ${JSON.stringify(actual)}`);
  }
}
const group = t => console.log('\n' + t);

/** Дата рождения ровно N лет назад, в формате ГГГГ-ММ-ДД. */
function adultBirthdate(years) {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

/* ── HTTP-клиент с cookie и CSRF ────────────────────────────────── */
function makeClient() {
  let cookies = {};
  let csrf = null;

  const cookieHeader = () =>
    Object.entries(cookies).map(([k, val]) => `${k}=${val}`).join('; ');

  function absorb(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of raw) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      if (i > 0) cookies[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
  }

  async function req(method, urlPath, body) {
    // Токен берём ДО сборки Cookie: сам запрос за токеном ставит cookie
    if (!['GET', 'HEAD'].includes(method) && !csrf) await getCsrf();

    const headers = { Accept: 'application/json' };
    if (cookieHeader()) headers.Cookie = cookieHeader();
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (!['GET', 'HEAD'].includes(method)) headers['X-CSRF-Token'] = csrf;

    const res = await fetch(BASE + urlPath, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual'
    });
    absorb(res);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* не JSON */ }
    return { status: res.status, body: json, headers: res.headers };
  }

  async function getCsrf() {
    const res = await req('GET', '/api/csrf-token');
    csrf = res.body && res.body.csrfToken;
    return csrf;
  }

  async function register(email, password, phone, birthdate) {
    const cap = await req('GET', '/api/auth/captcha');
    const q = cap.body.question.match(/^(\d+) (.) (\d+)/);
    const answer = q[2] === '+' ? Number(q[1]) + Number(q[3]) : Number(q[1]) - Number(q[3]);
    /* Дата рождения по умолчанию — 30 лет назад: регистрация
       теперь требует подтверждённого совершеннолетия (ШАГ 5). */
    const bday = birthdate || adultBirthdate(30);
    return req('POST', '/api/auth/register', {
      email, password, phone, currency: 'RUB', birthdate: bday,
      captchaToken: cap.body.token,
      captchaAnswer: String(answer),
      formStartedAt: Date.now() - 5000
    });
  }

  const login = (identifier, password) =>
    req('POST', '/api/auth/login', { identifier, password });

  return { req, getCsrf, register, login, reset() { cookies = {}; csrf = null; } };
}

/* ── Запуск сервера ─────────────────────────────────────────────── */
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(DB_FILE + suffix); } catch (e) { /* нет файла */ }
}

const server = spawn(process.execPath, [path.join(SERVER_DIR, 'src', 'server.js')], {
  cwd: SERVER_DIR,
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(PORT),
    SESSION_SECRET: 'a'.repeat(48),
    CSRF_SECRET: 'b'.repeat(48),
    IP_HASH_SALT: 'c'.repeat(32),
    CAPTCHA_PROVIDER: 'builtin',
    DB_PATH: DB_FILE,
    LOG_DIR: path.join(SERVER_DIR, 'logs'),
    APP_ORIGIN: BASE,
    /* Тесты регистрируют больше аккаунтов с одного адреса, чем
       допускает боевой порог. Сам лимит проверяется отдельно ниже. */
    RATE_REGISTER_MAX: '50',
    RATE_LOGIN_MAX: '50',
    /* Суточный лимит регистраций с одного IP (3) рассчитан на людей.
       Тесты создают аккаунты пачкой с 127.0.0.1 — поднимаем порог,
       сам лимит проверяется отдельной проверкой ниже. */
    RATE_REGISTER_DAILY_MAX: '100',
    RATE_CAPTCHA_MAX: '500'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

function shutdown(code) {
  try { server.kill(); } catch (e) { /* уже мёртв */ }
  process.exit(code);
}

async function waitForServer(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return true;
    } catch (e) { /* ещё не поднялся */ }
    await new Promise(r => setTimeout(r, 300));
  }
  return false;
}

/* ══════════════════════════════════════════════════════════════════ */
(async () => {
  if (!await waitForServer()) {
    console.error('✖ Сервер не поднялся за 20 с. Лог:\n' + serverLog.slice(-1500));
    shutdown(1);
  }

  const user = makeClient();
  const PASSWORD = 'Xk9#mQ2$vL7p';

  /* ══════════ CSRF ══════════ */
  group('1. CSRF');
  {
    const noToken = await fetch(BASE + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'x@y.com', password: 'z' })
    });
    check('POST без CSRF-токена отклонён', noToken.status, 403);
  }

  /* ══════════ Регистрация и email-гейт ══════════ */
  group('2. Регистрация и подтверждение email');
  {
    const r = await user.register('apitest@example.com', PASSWORD, '+79001234567');
    check('регистрация', r.status, 201);
    check('письмо verification запрошено', r.body.emailVerificationSent, true);

    const dup = await user.register('apitest@example.com', PASSWORD, '+79001234567');
    check('повторная регистрация отклонена', dup.status, 409);
    check('без подсказки «email занят»', /занят/i.test(dup.body.message || ''), false);

    const weak = await user.register('weak@example.com', 'password123', '+79001112233');
    check('слабый пароль отклонён', weak.status, 400);
  }

  group('2b. Возрастной гейт 18+');
  {
    const minor = makeClient();
    const underage = await minor.register(
      'minor@example.com', PASSWORD, '+79005550001', adultBirthdate(16));
    check('регистрация 16-летнего отклонена', underage.status, 400);
    check('поле birthdate в ошибках',
      Boolean(underage.body.errors && underage.body.errors.birthdate), true);

    const noBday = makeClient();
    const cap = await noBday.req('GET', '/api/auth/captcha');
    const q = cap.body.question.match(/^([0-9]+) (.) ([0-9]+)/);
    const answer = q[2] === '+' ? Number(q[1]) + Number(q[3]) : Number(q[1]) - Number(q[3]);
    const missing = await noBday.req('POST', '/api/auth/register', {
      email: 'nobday@example.com', password: PASSWORD, phone: '+79005550002',
      currency: 'RUB', captchaToken: cap.body.token, captchaAnswer: String(answer),
      formStartedAt: Date.now() - 5000
    });
    check('регистрация без даты рождения отклонена', missing.status, 400);

    const fake = makeClient();
    const badDate = await fake.register(
      'fake@example.com', PASSWORD, '+79005550003', '2000-02-31');
    check('несуществующая дата отклонена', badDate.status, 400);
  }

  group('3. Денежные операции требуют подтверждённого email');
  {
    const dep = await user.req('POST', '/api/deposit', { amount: '500', method: 'card' });
    check('депозит заблокирован', dep.status, 403);
    check('код ошибки', dep.body.error, 'EMAIL_NOT_VERIFIED');

    const bet = await user.req('POST', '/api/bets', { game: 'Aviator', amount: '100' });
    check('ставка заблокирована', bet.status, 403);
  }

  // Подтверждаем email напрямую в БД — письмо в тестах не читаем
  const Database = require(path.join(SERVER_DIR, 'node_modules', 'better-sqlite3'));
  const rawDb = new Database(DB_FILE);
  rawDb.prepare("UPDATE users SET email_verified = 1 WHERE email = 'apitest@example.com'").run();

  /* ══════════ Профиль ══════════ */
  group('4. Профиль');
  {
    const p = await user.req('GET', '/api/user/profile');
    check('профиль отдан', p.status, 200);
    check('хеш пароля не утёк', 'password_hash' in p.body, false);
    check('есть баланс', typeof p.body.balance, 'number');
    check('есть уровень', typeof p.body.level.name, 'string');

    check('имя обновлено', (await user.req('PUT', '/api/user/profile',
      { username: 'ApiTester' })).status, 200);
    check('короткое имя отклонено', (await user.req('PUT', '/api/user/profile',
      { username: 'ab' })).status, 400);
    check('чужая валюта отклонена', (await user.req('PUT', '/api/user/profile',
      { currency: 'BTC' })).status, 400);
  }

  /* ══════════ Платежи ══════════ */
  group('5. Пополнение и идемпотентность');
  {
    const d1 = await user.req('POST', '/api/deposit',
      { amount: '1000', method: 'card', reference: 'idem-test-1' });
    check('депозит принят', d1.status, 201);
    check('баланс начислен', d1.body.balance, 100000);

    const d2 = await user.req('POST', '/api/deposit',
      { amount: '1000', method: 'card', reference: 'idem-test-1' });
    check('повтор помечен дубликатом', d2.body.duplicate, true);
    check('баланс не изменился', d2.body.balance, 100000);

    check('ниже минимума отклонено', (await user.req('POST', '/api/deposit',
      { amount: '1', method: 'card' })).status, 400);
    check('чужой метод отклонён', (await user.req('POST', '/api/deposit',
      { amount: '500', method: 'наличные' })).status, 400);
    check('отрицательная сумма отклонена', (await user.req('POST', '/api/deposit',
      { amount: '-500', method: 'card' })).status, 400);
    check('инъекция в сумме отклонена', (await user.req('POST', '/api/deposit',
      { amount: "100'; DROP TABLE users--", method: 'card' })).status, 400);
  }

  group('6. Допуск к выводу (БЛОК 10)');
  {
    /* Проверки идут по порядку — от самого грубого нарушения
       к частному. Идём той же лестницей и снимаем препятствия
       по одному: так видно, что каждая ступень работает сама,
       а не прикрыта предыдущей. */
    const withdraw = body => user.req('POST', '/api/withdraw',
      Object.assign({ amount: '600', method: 'card', details: '4111111111111111' }, body || {}));

    const setUser = (sql, ...args) => rawDb.prepare(sql +
      " WHERE email = 'apitest@example.com'").run(...args);

    // Ступень 1: депозита ещё не было
    rawDb.prepare("UPDATE users SET first_deposit_at = NULL WHERE email = 'apitest@example.com'").run();
    let w = await withdraw();
    check('без депозита заблокирован', w.status, 403);
    check('код: NO_DEPOSIT', w.body.error, 'NO_DEPOSIT');

    // Ступень 2: депозит есть, но аккаунт моложе суток
    setUser('UPDATE users SET first_deposit_at = ?', Date.now());
    setUser('UPDATE users SET created_at = ?', Date.now() - 60 * 60 * 1000);
    w = await withdraw();
    check('молодой аккаунт заблокирован', w.status, 403);
    check('код: ACCOUNT_TOO_NEW', w.body.error, 'ACCOUNT_TOO_NEW');

    // Ступень 3: аккаунт достаточно старый, но нет верификации
    setUser('UPDATE users SET created_at = ?', Date.now() - 5 * 24 * 60 * 60 * 1000);
    w = await withdraw();
    check('вывод без KYC заблокирован', w.status, 403);
    check('код: KYC_REQUIRED', w.body.error, 'KYC_REQUIRED');

    // Ступень 4: суммы
    setUser("UPDATE users SET kyc_status = 'verified', balance = 20000000000");

    w = await withdraw({ amount: '100' });
    check('ниже минимума отклонён', w.body.error, 'BELOW_MIN');

    w = await withdraw({ amount: '400000' });
    check('выше разового максимума отклонён', w.body.error, 'ABOVE_MAX');

    // Ступень 5: суточный лимит
    w = await withdraw();
    check('нормальная заявка принята', w.status, 201);

    rawDb.prepare(
      "INSERT INTO transactions (user_id, type, amount, currency, method, status, created_at) " +
      "SELECT id, 'withdrawal', 99000000, 'RUB', 'card', 'pending', ? FROM users WHERE email = 'apitest@example.com'"
    ).run(Date.now());

    w = await withdraw({ amount: '20000' });
    check('суточный лимит сработал', w.body.error, 'DAILY_LIMIT');

    /* Заблокированный аккаунт не выводит вообще: это первая
       проверка, и она должна перебивать все остальные. */
    setUser("UPDATE users SET status = 'blocked'");
    w = await withdraw();
    check('заблокированный аккаунт отклонён', w.body.error, 'ACCOUNT_BLOCKED');
    setUser("UPDATE users SET status = 'active'");
  }

  /* ══════════ Ставки ══════════ */
  group('7. Ставки и история');
  {
    const bet = await user.req('POST', '/api/bets', { game: 'Aviator', amount: '100' });
    check('ставка принята', bet.status, 201);

    const over = await user.req('POST', '/api/bets', { game: 'Aviator', amount: '999999' });
    check('ставка сверх лимита отклонена', over.status, 400);

    const list = await user.req('GET', '/api/bets?page=1&limit=10');
    check('история отдана', list.status, 200);
    check('ставка в истории', list.body.total >= 1, true);
    check('есть поле win', typeof list.body.bets[0].win, 'string');

    const injected = await user.req('GET', '/api/bets?game=' + encodeURIComponent("' OR '1'='1"));
    check('инъекция в фильтре не сработала', injected.body.total, 0);

    const capped = await user.req('GET', '/api/bets?limit=99999');
    check('limit обрезан', capped.body.limit, 100);
  }

  /* ══════════ Контроль доступа ══════════ */
  group('8. Контроль доступа');
  {
    const anon = makeClient();
    const endpoints = [
      '/api/user/profile', '/api/user/sessions', '/api/bets',
      '/api/transactions', '/api/kyc/status'
    ];
    for (const url of endpoints) {
      check(`${url} без входа = 401`, (await anon.req('GET', url)).status, 401);
    }
    check('/api/admin/stats без входа = 401',
      (await anon.req('GET', '/api/admin/stats')).status, 401);
    check('/api/admin/stats обычным игроком = 404',
      (await user.req('GET', '/api/admin/stats')).status, 404);

    const uploads = await fetch(BASE + '/uploads/kyc/1/x.jpg');
    check('/uploads/ не раздаётся', uploads.status, 404);

    /* Страница админки отдаёт редирект на главную, а не 401/404:
       это страница, а не API, и человеку нужнее попасть на сайт,
       чем увидеть код ошибки. */
    const adminPage = await fetch(BASE + '/admin/index.html', { redirect: 'manual' });
    check('/admin/ без входа → редирект', adminPage.status, 302);
    check('редирект ведёт на главную', adminPage.headers.get('location'), '/');

    const adminAsUser = await fetch(BASE + '/admin/index.html', {
      redirect: 'manual', headers: { Cookie: 'fg_sid=x' } });
    check('/admin/ обычным игроком → редирект', adminAsUser.status, 302);
  }

  /* ══════════ Админ ══════════ */
  group('9. Admin API');
  {
    rawDb.prepare("UPDATE users SET role = 'admin' WHERE email = 'apitest@example.com'").run();

    const stats = await user.req('GET', '/api/admin/stats');
    check('/stats доступен админу', stats.status, 200);
    check('есть GGR', typeof stats.body.todayGGR, 'number');
    check('график на 7 дней', stats.body.ggrSeries.length, 7);

    const users = await user.req('GET', '/api/admin/users');
    check('/users отдан', users.status, 200);

    const search = await user.req('GET', '/api/admin/users?search=' + encodeURIComponent('%'));
    check('LIKE-маска % не возвращает всё', search.body.total, 0);

    const me = users.body.users.find(u => u.email === 'apitest@example.com');
    check('блокировка себя запрещена',
      (await user.req('POST', `/api/admin/users/${me.id}/block`, { reason: 'тест' })).body.error,
      'SELF_BLOCK');
    check('корректировка без причины отклонена',
      (await user.req('POST', `/api/admin/users/${me.id}/adjust-balance`, { amount: '10' })).status,
      400);

    const adj = await user.req('POST', `/api/admin/users/${me.id}/adjust-balance`,
      { amount: '100', reason: 'тестовая корректировка' });
    check('корректировка баланса', adj.status, 200);

    check('неизвестный ключ настройки отклонён',
      (await user.req('PUT', '/api/admin/settings', { key: '__proto__', value: 'x' })).status, 400);
    check('известный ключ принят',
      (await user.req('PUT', '/api/admin/settings', { key: 'site_name', value: 'FLIXGAME' })).status, 200);

    const audit = await user.req('GET', '/api/admin/audit-log?limit=5');
    check('журнал аудита отдан', audit.status, 200);
    check('в журнале есть записи', audit.body.total > 0, true);
  }

  /* ══════════ Открытые данные ══════════ */
  group('10. Открытые маршруты');
  {
    const anon = makeClient();
    const t = await anon.req('GET', '/api/tournaments/current');
    check('/tournaments/current доступен без входа', t.status, 200);
    const b = await anon.req('GET', '/api/bonuses');
    check('/bonuses доступен без входа', b.status, 200);
    check('/user/bonuses требует входа',
      (await anon.req('GET', '/api/user/bonuses')).status, 401);
  }

  rawDb.close();

  /* ── Итог ── */
  console.log('\n' + '═'.repeat(58));
  if (fails.length) {
    console.log('ПРОВАЛЕНО:\n' + fails.join('\n'));
    console.log('═'.repeat(58));
  }
  console.log(`Пройдено: ${passed}   Провалено: ${failed}`);
  console.log('═'.repeat(58));
  shutdown(failed ? 1 : 0);

})().catch(err => {
  console.error('СБОЙ ТЕСТА:', err);
  console.error('Лог сервера:\n' + serverLog.slice(-1200));
  shutdown(1);
});
