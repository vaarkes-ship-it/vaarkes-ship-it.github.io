/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ ЗАЩИТНЫХ БЛОКОВ
   ──────────────────────────────────────────────────────────────────
   Отпечатки устройств, бонусхантинг, детект ботов и статистика
   безопасности. Работают на временной базе, без HTTP.

   Запуск:  node scripts/test-security-blocks.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server');

if (!fs.existsSync(path.join(SERVER, 'node_modules', 'better-sqlite3'))) {
  console.log('');
  console.log('  Зависимости сервера не установлены — тесты пропущены.');
  console.log('');
  process.exit(0);
}

// Секреты нужны до require: модули безопасности падают без них намеренно
process.env.CSRF_SECRET = 'a'.repeat(64);
process.env.SESSION_SECRET = 'b'.repeat(64);
process.env.IP_HASH_SALT = 'c'.repeat(32);
process.env.CAPTCHA_PROVIDER = 'builtin';
process.env.NODE_ENV = 'test';

const DB_FILE = path.join(SERVER, 'data', 'test-blocks.db');
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(DB_FILE + suffix); } catch (e) { /* нет файла */ }
}
process.env.DB_PATH = DB_FILE;
process.env.LOG_DIR = path.join(SERVER, 'logs');

const db = require(path.join(SERVER, 'src', 'db'));
const antiFraud = require(path.join(SERVER, 'src', 'security', 'antiFraud'));
const botDetect = require(path.join(SERVER, 'src', 'middleware', 'botDetect'));
const deviceGuard = require(path.join(SERVER, 'src', 'lib', 'deviceGuard'));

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

/* Логгер печатает в консоль вне production, а мы намеренно вызываем
   срабатывания защиты — иначе вывод тестов тонет в [security]-строках.
   console.error не глушим: настоящие сбои должны быть видны. */
function quiet(fn) {
  const real = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = real; }
}

/* ══════════ ОТПЕЧАТОК: РАЗБОР ══════════ */
group('1. Разбор отпечатка');
const VALID = 'a'.repeat(64);
check('валидный hex принят', deviceGuard.parseFingerprint(VALID), VALID);
check('верхний регистр нормализован',
  deviceGuard.parseFingerprint('A'.repeat(64)), VALID);
check('короткий отвергнут', deviceGuard.parseFingerprint('abc'), null);
check('не-hex отвергнут', deviceGuard.parseFingerprint('z'.repeat(64)), null);
check('объект отвергнут', deviceGuard.parseFingerprint({ evil: 1 }), null);
check('пустая строка отвергнута', deviceGuard.parseFingerprint(''), null);
check('SQL в поле отвергнут',
  deviceGuard.parseFingerprint("' OR 1=1--"), null);

/* ══════════ УСТРОЙСТВА ══════════ */
group('2. Отпечатки и баны устройств');
const FP_A = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);

const users = [];
for (let i = 1; i <= 4; i++) {
  users.push(db.createUser({
    email: `dev${i}@example.com`, phone: '+7900111220' + i,
    passwordHash: 'x', currency: 'RUB'
  }));
}

for (const u of users) db.touchFingerprint(FP_A, u);
db.touchFingerprint(FP_A, users[0]);   // повтор не должен плодить строки

check('аккаунтов на устройстве', db.accountsOnDevice(FP_A), 4);
check('повтор не создал дубль', db.deviceAccounts(FP_A).length, 4);
check('чужое устройство пустое', db.accountsOnDevice(FP_B), 0);
check('устройство не в бане', db.isDeviceBanned(FP_A), null);

db.banDevice(FP_A, 'мультиаккаунтинг', users[0]);
check('после бана найдено', Boolean(db.isDeviceBanned(FP_A)), true);
check('причина сохранена', db.isDeviceBanned(FP_A).reason, 'мультиаккаунтинг');
check('бан повторно не падает', (() => {
  db.banDevice(FP_A, 'обновлённая причина', users[0]);
  return db.isDeviceBanned(FP_A).reason;
})(), 'обновлённая причина');

check('список всех устройств', db.listDevices({}).total, 1);
check('фильтр suspicious', db.listDevices({ filter: 'suspicious' }).total, 1);
check('фильтр banned', db.listDevices({ filter: 'banned' }).total, 1);
check('инъекция в фильтре игнорируется',
  db.listDevices({ filter: "x' OR '1'='1" }).total, 1);
check('заблокированных устройств', db.bannedDevices().length, 1);

check('разбан', db.unbanDevice(FP_A), true);
check('после разбана чисто', db.isDeviceBanned(FP_A), null);
check('повторный разбан безопасен', db.unbanDevice(FP_A), false);

/* ══════════ БОНУСХАНТИНГ ══════════ */
group('3. Бонусхантинг');
const FP_C = 'c'.repeat(64);
const hunter1 = db.createUser({
  email: 'hunt1@example.com', phone: '+79001113301', passwordHash: 'x', currency: 'RUB'
});
const hunter2 = db.createUser({
  email: 'hunt2@example.com', phone: '+79001113302', passwordHash: 'x', currency: 'RUB'
});

const first = antiFraud.checkBonusHunting(hunter1, FP_C, 'ip-1', 'deposit');
check('первый бонус разрешён', first.allowed, true);

db.recordBonusClaim(hunter1, 'deposit', FP_C, 'ip-1');

const second = antiFraud.checkBonusHunting(hunter2, FP_C, 'ip-2', 'deposit');
check('второй с того же устройства отклонён', second.allowed, false);
check('причина указана', second.reason, 'bonus_already_claimed_on_device');
check('риск высокий', second.risk, 'high');

const otherType = antiFraud.checkBonusHunting(hunter2, FP_C, 'ip-2', 'cashback');
check('другой тип бонуса разрешён', otherType.allowed, true);

const noFp = antiFraud.checkBonusHunting(hunter2, null, 'ip-2', 'deposit');
check('без отпечатка не отклоняем', noFp.allowed, true);

// Много заявок с одного IP — флаг, но не отказ
for (let i = 0; i < 3; i++) db.recordBonusClaim(hunter1, 'cashback', null, 'ip-crowd');
const crowded = antiFraud.checkBonusHunting(hunter2, null, 'ip-crowd', 'cashback');
check('много заявок с IP: пропущено', crowded.allowed, true);
check('много заявок с IP: помечено', crowded.risk !== 'low', true);

check('счётчик по устройству', db.claimsByFingerprint(FP_C, 'deposit'), 1);
check('счётчик по IP', db.claimsByIp('ip-crowd', 'cashback'), 3);

/* ══════════ ДЕТЕКТ БОТОВ ══════════ */
group('4. Детект ботов');
const mkReq = (ua, p) => ({
  path: p || '/api/tournaments/current',
  method: 'GET',
  get: name => (String(name).toLowerCase() === 'user-agent' ? ua : undefined),
  session: null
});
const mkRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = c => { r.statusCode = c; return r; };
  r.json = b => { r.body = b; return r; };
  r.set = () => r;
  return r;
};

function runBot(ua, p) {
  let passedThrough = false;
  const res = mkRes();
  quiet(() => botDetect(mkReq(ua, p), res, () => { passedThrough = true; }));
  return { passedThrough, status: res.statusCode };
}

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
check('обычный Chrome пропущен', runBot(CHROME).passedThrough, true);
check('HeadlessChrome отсечён',
  runBot('Mozilla/5.0 HeadlessChrome/120.0').status, 403);
check('PhantomJS отсечён', runBot('PhantomJS/2.1.1').status, 403);
check('Selenium отсечён', runBot('selenium/4.0').status, 403);
check('puppeteer отсечён', runBot('puppeteer/21').status, 403);
check('playwright отсечён', runBot('playwright/1.40').status, 403);
check('python-requests отсечён', runBot('python-requests/2.31').status, 403);
check('Googlebot пропущен',
  runBot('Mozilla/5.0 (compatible; Googlebot/2.1)').passedThrough, true);
check('YandexBot пропущен',
  runBot('Mozilla/5.0 (compatible; YandexBot/3.0)').passedThrough, true);
check('пустой UA пропущен', runBot('').passedThrough, true);
check('/api/health открыт даже боту',
  runBot('HeadlessChrome/120', '/api/health').passedThrough, true);

/* ══════════ СТАТИСТИКА ══════════ */
group('5. Статистика безопасности и поддержки');
const now = Date.now();
const raw = db.db;
const insertEvent = raw.prepare(
  'INSERT INTO audit_log (ts, level, event, user_id, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)'
);
insertEvent.run(now, 'security', 'login.failed', null, null, now);
insertEvent.run(now, 'security', 'login.failed', null, null, now);
insertEvent.run(now, 'security', 'bot.blocked', null, '{"marker":"selenium"}', now);
insertEvent.run(now, 'security', 'multi_account_detected', users[0], '{"accounts":4}', now);
insertEvent.run(now, 'info', 'support.telegram', null, null, now);
insertEvent.run(now, 'info', 'support.faq', null, null, now);
insertEvent.run(now, 'info', 'support.telegram', null, null, now);

const stats = db.securityStats();
check('неудачных входов', stats.failedLogins, 2);
check('ботов отсечено', stats.bots, 1);
check('мультиаккаунт', stats.multiAccount, 1);

const events = db.suspiciousEvents({ days: 7 });
check('подозрительных событий', events.length >= 1, true);
check('meta разобран', events.some(e => e.meta && e.meta.accounts === 4), true);

const support = db.supportStats(30);
check('обращений всего', support.total, 3);
check('telegram чаще всего', support.byType[0].type, 'telegram');
check('telegram: 2 обращения', support.byType[0].count, 2);

/* ── Итог ── */
console.log('\n' + '═'.repeat(58));
if (fails.length) {
  console.log('ПРОВАЛЕНО:\n' + fails.join('\n'));
  console.log('═'.repeat(58));
}
console.log(`Пройдено: ${passed}   Провалено: ${failed}`);
console.log('═'.repeat(58));
process.exit(failed ? 1 : 0);
