/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ АДМИН-ПАНЕЛИ (jsdom)
   ──────────────────────────────────────────────────────────────────
   Все семь разделов на фейковом API: дашборд, пользователи,
   транзакции, устройства, безопасность, аудит, настройки.
   Плюс проверки правил проекта: без onclick, без inline-script,
   CSP без unsafe-inline, Chart.js с integrity.

   Запуск:  node scripts/test-admin.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (err) {
  console.log('');
  console.log('  jsdom не установлен — тесты админ-панели пропущены.');
  console.log('');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');
const errors = [];
const vc = new VirtualConsole();
// Chart.js с CDN в jsdom не грузится — это ожидаемо, не считаем ошибкой
vc.on('jsdomError', e => {
  if (!/Could not load script|Failed to fetch/i.test(e.message)) errors.push(e.message);
});

const html = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  url: 'https://flixgame.example/admin/index.html',
  virtualConsole: vc,
  pretendToBeVisual: true
});
const { window } = dom;
const { document } = window;
window.scrollTo = () => {};

/* ── Фейковые ответы API ── */
const NOW = Date.now();
const FUTURE = NOW + 86400000 * 30;
const PAST = NOW - 86400000 * 30;

const STATS = {
  activeUsers: 42, newRegistrations: 7,
  todayDeposits: 150000, todayWithdrawals: 50000,
  todayBets: 80000, todayWins: 30000, todayGGR: 50000,
  pendingKyc: 2, pendingWithdrawals: 3,
  formatted: { todayDeposits: '1500.00', todayWithdrawals: '500.00',
               todayBets: '800.00', todayGGR: '500.00' },
  ggrSeries: Array.from({ length: 7 }, (_, i) =>
    ({ date: '2026-08-2' + (i + 1), bets: 1000 * i, wins: 500 * i, ggr: 500 * i }))
};

const USERS = { users: [
  { id: 1, username: 'player_one', email: 'p1@e.com', balance: 500000, currency: 'RUB',
    status: 'active', role: 'user', kyc_status: 'verified', email_verified: 1,
    two_factor_enabled: 0, createdAt: new Date().toISOString(), lastLoginAt: null, totalDeposited: 500000 },
  { id: 2, username: 'blocked_guy', email: 'p2@e.com', balance: 0, currency: 'RUB',
    status: 'blocked', role: 'user', kyc_status: 'unverified', email_verified: 0,
    two_factor_enabled: 0, createdAt: new Date().toISOString(), lastLoginAt: null, totalDeposited: 500000 }
], total: 2, page: 1, limit: 20, pages: 1 };

const TXS = { transactions: [
  { id: 4, user_id: 1, email: 'p1@e.com', type: 'withdrawal', amount: 50000,
    currency: 'RUB', status: 'pending', createdAt: new Date().toISOString() },
  { id: 1, user_id: 1, email: 'p1@e.com', type: 'deposit', amount: 150000,
    currency: 'RUB', status: 'completed', createdAt: new Date().toISOString() }
], total: 2, page: 1, limit: 20, pages: 1 };

const AUDIT = { entries: [
  { id: 1, time: new Date().toISOString(), level: 'security',
    event: 'admin.user_blocked', userId: 2, ipHash: 'abc123', meta: { reason: 'тест' } },
  { id: 2, time: new Date().toISOString(), level: 'info',
    event: 'login.success', userId: 1, ipHash: 'def456', meta: null }
], events: ['admin.user_blocked', 'login.success'], total: 2, page: 1, limit: 50, pages: 1 };

const SETTINGS = { settings: [
  { key: 'maintenance_mode', value: '0', updated_at: Date.now() },
  { key: 'min_deposit_minor', value: '10000', updated_at: Date.now() },
  { key: 'site_name', value: 'FLIXGAME', updated_at: Date.now() }
] };

const DEVICES = { devices: [
  { hash: "a".repeat(64), short: "aaaaaaaa", accounts: 4, banned: false,
    suspicious: true, firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString() },
  { hash: "b".repeat(64), short: "bbbbbbbb", accounts: 1, banned: false,
    suspicious: false, firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString() }
], total: 2, page: 1, limit: 20, pages: 1 };

const DEVICE_ACCOUNTS = { hash: "a".repeat(64), short: "aaaaaaaa", banned: false, ban: null,
  accounts: [
    { userId: 1, email: "m1@e.com", username: "m1", status: "active", balance: 5000,
      balanceFormatted: "50.00", currency: "RUB", registeredAt: new Date().toISOString(),
      firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString() },
    { userId: 2, email: "m2@e.com", username: "m2", status: "blocked", balance: 0,
      balanceFormatted: "0.00", currency: "RUB", registeredAt: new Date().toISOString(),
      firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString() }
  ] };

const SEC_STATS = { since: Date.now(), sinceIso: new Date().toISOString(),
  failedLogins: 12, rateLimited: 3, honeypot: 1, bots: 7, geoBlocked: 2,
  bannedDevices: 1, multiAccount: 2 };

const SEC_EVENTS = { events: [
  { id: 1, time: new Date().toISOString(), event: "multi_account_detected", userId: 3,
    email: "multi@e.com", username: "multi", status: "active", ipHash: "abc", meta: { accounts: 4 } },
  { id: 2, time: new Date().toISOString(), event: "fraud_flag", userId: 4,
    email: "fraud@e.com", username: "fr", status: "blocked", ipHash: "def", meta: { kind: "bonus_hunting" } }
] };

const BANNED_DEVICES = { devices: [
  { hash: "c".repeat(64), short: "cccccccc", reason: "мультиаккаунтинг",
    bannedAt: new Date().toISOString(), bannedBy: "admin@e.com", accounts: 3 }
] };

const BONUSES = { bonuses: [
  { id: 1, type: 'welcome', name: 'Приветственный 100%', amount: 500000,
    amountFormatted: '5000.00', wagering: 25, maxWin: 10000000,
    maxWinFormatted: '100000.00', minDeposit: 0, promoCode: null,
    status: 'active', validFrom: null, validTo: FUTURE, claimedCount: 12,
    createdAt: NOW },
  { id: 2, type: 'cashback', name: 'Кешбек выходного дня', amount: 100000,
    amountFormatted: '1000.00', wagering: 0, maxWin: 0, maxWinFormatted: '0.00',
    minDeposit: 0, promoCode: 'WEEKEND', status: 'inactive',
    validFrom: null, validTo: null, claimedCount: 0, createdAt: NOW }
] };

const PROMO = { promo: [
  { id: 1, code: 'SUMMER2026', type: 'bonus_money', value: 50000,
    valueFormatted: '500.00', maxUses: 100, usedCount: 7,
    validUntil: FUTURE, status: 'active', createdAt: NOW },
  { id: 2, code: 'EXPIRED01', type: 'freespins', value: 50,
    valueFormatted: '50', maxUses: 10, usedCount: 10,
    validUntil: PAST, status: 'active', createdAt: NOW },
  { id: 3, code: 'KILLED', type: 'cashback_pct', value: 15,
    valueFormatted: '15%', maxUses: 5, usedCount: 0,
    validUntil: null, status: 'inactive', createdAt: NOW }
] };

const TOURNAMENTS = { tournaments: [
  { id: 1, name: 'Летний марафон', prizePool: 10000000,
    prizePoolFormatted: '100000.00', currency: 'RUB',
    startsAt: PAST, endsAt: FUTURE, status: 'active',
    gameTypes: ['slots', 'crash'], playersCount: 42, createdAt: NOW },
  { id: 2, name: 'Черновик недели', prizePool: 500000,
    prizePoolFormatted: '5000.00', currency: 'RUB',
    startsAt: FUTURE, endsAt: FUTURE, status: 'draft',
    gameTypes: [], playersCount: 0, createdAt: NOW },
  { id: 3, name: 'Весенний кубок', prizePool: 2000000,
    prizePoolFormatted: '20000.00', currency: 'RUB',
    startsAt: PAST, endsAt: PAST, status: 'finished',
    gameTypes: [], playersCount: 130, createdAt: NOW }
] };

const TOURN_LEADERBOARD = {
  tournament: TOURNAMENTS.tournaments[0],
  leaderboard: [
    { rank: 1, userId: 5, username: 'lucky_one', score: 9800, prize: 5000000, prizeFormatted: '50000' },
    { rank: 2, userId: 6, username: 'second_best', score: 7100, prize: 2500000, prizeFormatted: '25000' },
    { rank: 3, userId: 7, username: 'bronze_guy', score: 5000, prize: 1250000, prizeFormatted: '12500' },
    { rank: 4, userId: 8, username: 'no_prize', score: 100, prize: 0, prizeFormatted: null }
  ]
};

const calls = [];
window.fetch = (url, opts) => {
  const u = String(url);
  calls.push({ url: u, method: (opts && opts.method) || 'GET', opts });
  const json = b => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(b) });

  if (u.includes('/api/csrf-token')) return json({ csrfToken: 'TOK' });
  if (u.includes('/api/user/profile')) return json({
    id: 9, username: 'admin_user', email: 'a@e.com', balance: 0, currency: 'RUB',
    level: { name: '-', progress: 0, next: null }, kycStatus: 'verified',
    twoFactorEnabled: true, emailVerified: true, role: 'admin' });
  if (u.includes('/api/admin/stats')) return json(STATS);
  // Конкретные пути раньше общих: список не должен перехватить лидерборд
  if (/tournaments[/][0-9]+[/]leaderboard/.test(u)) return json(TOURN_LEADERBOARD);
  if (u.includes('/api/admin/tournaments')) return json(TOURNAMENTS);
  if (u.includes('/api/admin/bonuses')) return json(BONUSES);
  if (u.includes('/api/admin/promo')) return json(PROMO);
  if (/\/devices\/[a-f0-9]+\/accounts/.test(u)) return json(DEVICE_ACCOUNTS);
  if (u.includes('/api/admin/security-stats')) return json(SEC_STATS);
  if (u.includes('/api/admin/security-events')) return json(SEC_EVENTS);
  if (u.includes('/api/admin/banned-devices')) return json(BANNED_DEVICES);
  if (u.includes('/api/admin/devices')) return json(DEVICES);
  if (/\/api\/admin\/users\/\d+/.test(u)) return json({
    user: { ...USERS.users[0], created_at: Date.now(), last_login_at: null,
            blocked_reason: null, phone: '+79001112233' },
    limits: null, bets: [], transactions: [], kyc: null, sessions: 1,
    lastSessions: [
      { device: 'mobile', browser: 'Safari', os: 'iOS', created_at: Date.now() },
      { device: 'desktop', browser: 'Chrome', os: 'Windows', created_at: Date.now() - 3600000 },
      { device: 'tablet', browser: 'Safari', os: 'iOS', created_at: Date.now() - 7200000 }
    ],
    totalDeposited: 500000, totalWithdrawn: 120000,
    totalBets: 140000, totalWins: 150000, playerGgr: -10000,
    totalsFormatted: { deposited: '5000.00', withdrawn: '1200.00',
                       bets: '1400.00', ggr: '-100.00' } });
  if (u.includes('/api/admin/users')) return json(USERS);
  if (u.includes('/api/admin/transactions')) return json(TXS);
  if (u.includes('/api/admin/audit-log')) return json(AUDIT);
  if (u.includes('/api/admin/settings')) return json(SETTINGS);
  return Promise.reject(new Error('offline'));
};

for (const f of ['js/security.js', 'admin/admin.js']) {
  try { window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
  catch (e) { errors.push(f + ': ' + e.message); }
}

let pass = 0, fail = 0;
const ck = (n, a, e) => {
  if (a === e) pass++;
  else { fail++; console.log('  ✗ ' + n + ' → ' + JSON.stringify(a) + ' (ждали ' + JSON.stringify(e) + ')'); }
};
const $ = id => document.getElementById(id);
const click = n => n.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await wait(350);

  console.log('── Дашборд ──');
  ck('ошибок нет', errors.length ? errors.join(' | ') : 'нет', 'нет');
  ck('имя админа', $('aMeName').textContent, 'admin_user');
  ck('6 карточек', document.querySelectorAll('.a-stat').length, 6);
  ck('онлайн = 42', document.querySelectorAll('.a-stat-value')[0].textContent, '42');
  ck('карточка GGR есть',
    [...document.querySelectorAll('.a-stat-label')].some(n => n.textContent === 'GGR'), true);
  ck('бейдж заявок в меню', $('navTxBadge').textContent, '3');
  ck('график или запасной вывод',
    Boolean($('ggrChart')) || document.body.textContent.includes('Библиотека графиков'), true);
  ck('заголовок страницы', $('aPageTitle').textContent, 'Дашборд');

  console.log('── Пользователи ──');
  click(document.querySelector('[data-section="users"]'));
  await wait(300);
  ck('заголовок', $('aPageTitle').textContent, 'Пользователи');
  ck('строк в таблице', document.querySelectorAll('#usersBody tbody tr').length, 2);
  ck('колонок', document.querySelectorAll('#usersBody thead th').length, 8);
  ck('колонка Депозиты',
    [...document.querySelectorAll('#usersBody thead th')].some(t => t.textContent === 'Депозиты'), true);
  ck('кнопка Блок', Boolean(document.querySelector('[data-action="block-user"]')), true);
  ck('кнопка Разблок', Boolean(document.querySelector('[data-action="unblock-user"]')), true);
  ck('кнопка Детали', Boolean(document.querySelector('[data-action="user-details"]')), true);
  ck('KYC-бейдж', Boolean(document.querySelector('#usersBody .a-badge.verified')), true);
  ck('поиск есть', Boolean($('userSearch')), true);
  ck('фильтр статуса', Boolean($('userStatus')), true);

  console.log('── Модалка деталей ──');
  click(document.querySelector('[data-action="user-details"]'));
  await wait(300);
  ck('модалка открыта', $('aModalOverlay').classList.contains('open'), true);
  ck('поле суммы', Boolean($('adjAmount')), true);
  ck('поле причины', Boolean($('adjReason')), true);
  ck('кнопка корректировки',
    Boolean(document.querySelector('[data-action="adjust-balance"]')), true);
  ck('деталей профиля >= 10', document.querySelectorAll('.a-detail').length >= 10, true);

  console.log('── Устройства и итоги (новое) ──');
  ck('секция Устройства', document.body.textContent.includes('Устройства'), true);
  ck('строк устройств', document.querySelectorAll('.a-device-icon').length, 3);
  ck('иконка телефона', document.querySelector('.a-device-icon').textContent, '📱');
  ck('оговорка про User-Agent',
    document.body.textContent.includes('подделываются клиентом'), true);
  ck('блок итогов', document.querySelectorAll('.a-money-row').length, 4);
  const moneyRows = [...document.querySelectorAll('.a-money-row')].map(r => r.textContent);
  // toLocaleString ставит неразрывный пробел — сравниваем по коду символа
  const norm = t => [...t].map(c => c.charCodeAt(0) === 160 ? ' ' : c).join('');
  console.log('     строки итогов:', moneyRows.map(norm).join(' | '));
  ck('всего пополнено', norm(moneyRows[0]).includes('5 000,00'), true);
  ck('всего выведено', norm(moneyRows[1]).includes('1 200,00'), true);
  ck('GGR отрицательный красным',
    Boolean(document.querySelector('.a-money-value.a-neg')), true);

  // Корректировка без причины должна ругаться, а не уходить на сервер
  $('adjAmount').value = '500';
  $('adjReason').value = '';
  const before = calls.length;
  click(document.querySelector('[data-action="adjust-balance"]'));
  await wait(150);
  ck('без причины запрос не ушёл', calls.length, before);
  ck('показана ошибка причины', $('adjReasonErr').classList.contains('show'), true);

  click(document.querySelector('[data-action="close-modal"]'));
  await wait(150);
  ck('модалка закрыта', $('aModalOverlay').classList.contains('open'), false);

  console.log('── Транзакции ──');
  click(document.querySelector('[data-section="transactions"]'));
  await wait(300);
  ck('строк', document.querySelectorAll('#txBody tbody tr').length, 2);
  ck('Approve у pending', Boolean(document.querySelector('[data-action="tx-approve"]')), true);
  ck('Reject у pending', Boolean(document.querySelector('[data-action="tx-reject"]')), true);
  ck('у completed кнопок нет', document.querySelectorAll('[data-action="tx-approve"]').length, 1);
  ck('вывод показан красным', Boolean(document.querySelector('#txBody .a-neg')), true);

  console.log('── Аудит лог ──');
  click(document.querySelector('[data-section="audit"]'));
  await wait(300);
  ck('строк', document.querySelectorAll('#auditBody tbody tr').length, 2);
  ck('кнопка CSV', Boolean($('auditCsvBtn')), true);
  ck('фильтр заполнен событиями', $('auditFilter').options.length, 3);
  ck('хеш IP показан', document.body.textContent.includes('abc123'), true);

  console.log('── Настройки ──');
  click(document.querySelector('[data-section="settings"]'));
  await wait(300);
  ck('строк настроек', document.querySelectorAll('.a-setting-row').length, 3);
  ck('maintenance_mode — select', $('set_maintenance_mode').tagName, 'SELECT');
  ck('min_deposit — input', $('set_min_deposit_minor').tagName, 'INPUT');
  ck('кнопок сохранения', document.querySelectorAll('[data-action="save-setting"]').length, 3);

  // Сохранение должно уйти PUT с CSRF-заголовком
  const putBefore = calls.length;
  click(document.querySelector('[data-action="save-setting"]'));
  await wait(200);
  const putCall = calls.slice(putBefore).find(c => c.method === 'PUT');
  ck('сохранение ушло методом PUT', Boolean(putCall), true);
  if (putCall) {
    const h = putCall.opts && putCall.opts.headers;
    const hasCsrf = h && (typeof h.get === 'function'
      ? Boolean(h.get('X-CSRF-Token'))
      : Boolean(h['X-CSRF-Token']));
    ck('в PUT есть CSRF-токен', hasCsrf, true);
  }

  console.log('── Устройства (вкладка) ──');
  click(document.querySelector('[data-section="devices"]'));
  await wait(320);
  ck('заголовок', $('aPageTitle').textContent, 'Устройства');
  ck('строк устройств', document.querySelectorAll('#devicesBody tbody tr').length, 2);
  ck('подозрительное помечено',
    Boolean(document.querySelector('#devicesBody .a-badge.pending')), true);
  ck('чистое помечено',
    Boolean(document.querySelector('#devicesBody .a-badge.active')), true);
  ck('фильтр устройств', Boolean($('devFilter')), true);
  ck('кнопка Аккаунты',
    Boolean(document.querySelector('[data-action="device-accounts"]')), true);
  ck('кнопка Заблокировать',
    Boolean(document.querySelector('[data-action="device-ban"]')), true);
  ck('есть оговорка про подделку отпечатка',
    document.body.textContent.includes('подделывается'), true);

  click(document.querySelector('[data-action="device-accounts"]'));
  await wait(320);
  ck('модалка аккаунтов открыта', $('aModalOverlay').classList.contains('open'), true);
  ck('аккаунтов в модалке', document.querySelectorAll('#aModalBody tbody tr').length, 2);
  ck('оговорка про общий компьютер',
    $('aModalBody').textContent.includes('общий компьютер'), true);
  click(document.querySelector('[data-action="close-modal"]'));
  await wait(140);

  console.log('── Безопасность (вкладка) ──');
  click(document.querySelector('[data-section="security"]'));
  await wait(420);
  ck('заголовок', $('aPageTitle').textContent, 'Безопасность');
  ck('6 карточек атак', document.querySelectorAll('.a-stat').length, 6);
  ck('неверных входов', document.querySelectorAll('.a-stat-value')[0].textContent, '12');
  ck('ботов отсечено', document.querySelectorAll('.a-stat-value')[3].textContent, '7');
  ck('событие мультиаккаунта',
    document.body.textContent.includes('мультиаккаунт'), true);
  ck('кнопка Блок для активного',
    Boolean(document.querySelector('[data-action="block-user"]')), true);
  ck('кнопка Игнорировать',
    Boolean(document.querySelector('[data-action="ignore-event"]')), true);
  ck('заблокированное устройство в списке',
    document.body.textContent.includes('cccccccc'), true);
  ck('кнопка Разблокировать',
    Boolean(document.querySelector('[data-action="device-unban"]')), true);

  console.log('── Бонусы (вкладка) ──');
  click(document.querySelector('[data-section="bonuses"]'));
  await wait(340);
  ck('заголовок', $('aPageTitle').textContent, 'Бонусы');
  ck('строк бонусов', document.querySelectorAll('#bonusesBody tbody tr').length, 2);
  ck('вейджер показан', document.querySelectorAll('#bonusesBody tbody tr')[0].children[3].textContent, 'x25');
  ck('нулевой вейджер прочерком',
    document.querySelectorAll('#bonusesBody tbody tr')[1].children[3].textContent, '—');
  ck('счётчик выдач', document.querySelectorAll('#bonusesBody tbody tr')[0].children[4].textContent, '12');
  ck('активный бонус помечен',
    Boolean(document.querySelector('#bonusesBody .a-badge.active')), true);
  ck('выключенный помечен',
    Boolean(document.querySelector('#bonusesBody .a-badge.blocked')), true);
  ck('у выключенного нет кнопки выключения',
    document.querySelectorAll('#bonusesBody [data-action="bonus-off"]').length, 1);
  ck('оговорка про выданные обязательства',
    $('bonusesBody').textContent.includes('обязательства'), true);

  console.log('── Промокоды (подраздел) ──');
  ck('строк промокодов', document.querySelectorAll('#promoBody tbody tr').length, 3);
  ck('код моноширинным',
    document.querySelector('#promoBody .a-mono').textContent, 'SUMMER2026');
  ck('использовано из максимума',
    document.querySelectorAll('#promoBody tbody tr')[0].children[3].textContent, '7 / 100');
  ck('истёкший помечен',
    Boolean(document.querySelector('#promoBody .a-badge.rejected')), true);
  ck('выключенный промокод приглушён',
    document.querySelectorAll('#promoBody tr.a-dimmed').length, 2);

  console.log('── Форма бонуса ──');
  click(document.querySelector('[data-action="bonus-new"]'));
  await wait(120);
  ck('модалка открыта', $('aModalOverlay').classList.contains('open'), true);
  ck('поле названия', Boolean($('bnName')), true);
  ck('вейджер ограничен сверху', $('bnWager').getAttribute('max'), '99');
  ck('типов в списке', $('bnType').options.length, 4);

  // Пустое название не должно уходить на сервер
  const callsBefore = calls.length;
  click(document.querySelector('[data-action="bonus-create"]'));
  await wait(120);
  ck('запрос не отправлен', calls.length, callsBefore);
  ck('ошибка показана', $('bnNameErr').classList.contains('show'), true);

  $('bnName').value = 'Тестовый бонус';
  $('bnAmount').value = '5000';
  $('bnWager').value = '150';
  click(document.querySelector('[data-action="bonus-create"]'));
  await wait(120);
  ck('вейджер выше x99 не уходит', calls.length, callsBefore);
  ck('ошибка вейджера', $('bnWagerErr').classList.contains('show'), true);

  $('bnWager').value = '25';
  click(document.querySelector('[data-action="bonus-create"]'));
  await wait(200);
  const createCall = calls.filter(c => c.method === 'POST' && c.url.includes('/api/admin/bonuses')).pop();
  ck('POST отправлен', Boolean(createCall), true);
  ck('сумма ушла в копейках', JSON.parse(createCall.opts.body).amount, 500000);
  ck('CSRF на POST', Boolean(createCall.opts.headers.get('X-CSRF-Token')), true);

  console.log('── Форма промокода ──');
  click(document.querySelector('[data-section="bonuses"]'));
  await wait(340);
  click(document.querySelector('[data-action="promo-new"]'));
  await wait(120);
  ck('поле кода', Boolean($('pmCode')), true);
  click(document.querySelector('[data-action="promo-generate"]'));
  ck('код сгенерирован', /^[A-Z]{4}[0-9]{4}$/.test($('pmCode').value), true);

  const promoBefore = calls.length;
  $('pmCode').value = 'AB';
  click(document.querySelector('[data-action="promo-create"]'));
  await wait(120);
  ck('короткий код не уходит', calls.length, promoBefore);

  $('pmCode').value = 'AUTUMN2026';
  $('pmType').value = 'cashback_pct';
  $('pmValue').value = '200';
  click(document.querySelector('[data-action="promo-create"]'));
  await wait(120);
  ck('процент выше 100 не уходит', calls.length, promoBefore);

  $('pmType').value = 'bonus_money';
  $('pmValue').value = '500';
  click(document.querySelector('[data-action="promo-create"]'));
  await wait(200);
  const promoCall = calls.filter(c => c.method === 'POST' && c.url.includes('/api/admin/promo')).pop();
  ck('POST промокода', Boolean(promoCall), true);
  ck('бонусные деньги в копейках', JSON.parse(promoCall.opts.body).value, 50000);

  console.log('── Турниры (вкладка) ──');
  click(document.querySelector('[data-section="tournaments"]'));
  await wait(340);
  ck('заголовок', $('aPageTitle').textContent, 'Турниры');
  ck('строк турниров', document.querySelectorAll('#tournamentsBody tbody tr').length, 3);
  ck('игроков показано',
    document.querySelectorAll('#tournamentsBody tbody tr')[0].children[4].textContent, '42');
  ck('идущий помечен', Boolean(document.querySelector('#tournamentsBody .a-badge.active')), true);
  ck('черновик помечен', Boolean(document.querySelector('#tournamentsBody .a-badge.pending')), true);
  ck('завершённый помечен', Boolean(document.querySelector('#tournamentsBody .a-badge.blocked')), true);
  ck('типы игр показаны', $('tournamentsBody').textContent.includes('slots, crash'), true);

  const runBtns = [...document.querySelectorAll('[data-action="tournament-status"]')];
  ck('кнопка Запустить только у черновика',
    runBtns.filter(b => b.dataset.status === 'active').length, 1);
  ck('кнопка Завершить только у идущего',
    runBtns.filter(b => b.dataset.status === 'finished').length, 1);
  ck('у завершённого кнопок нет',
    document.querySelectorAll('#tournamentsBody tbody tr')[2].children[6].textContent.trim(), 'закрыт');

  console.log('── Лидерборд турнира ──');
  click(document.querySelector('[data-action="tournament-leaderboard"]'));
  await wait(340);
  ck('лидерборд отрисован',
    document.querySelectorAll('#leaderboardPanel tbody tr').length, 4);
  ck('первое место',
    document.querySelectorAll('#leaderboardPanel tbody tr')[0].children[1].textContent, 'lucky_one');
  ck('приз за первое место',
    document.querySelectorAll('#leaderboardPanel tbody tr')[0].children[3].textContent.indexOf('50') >= 0, true);
  ck('вне призов — прочерк',
    document.querySelectorAll('#leaderboardPanel tbody tr')[3].children[3].textContent, '—');
  ck('доли фонда объяснены',
    $('leaderboardPanel').textContent.includes('50%'), true);

  const statusBefore = calls.length;
  click(runBtns.find(b => b.dataset.status === "active"));
  await wait(220);
  const statusCall = calls.filter(c => c.method === 'PUT' && c.url.includes('/status')).pop();
  ck('PUT статуса отправлен', Boolean(statusCall), true);
  ck('новый статус в теле', JSON.parse(statusCall.opts.body).status, 'active');

  console.log('── Соответствие правилам ──');
  ck('нет inline onclick', document.querySelectorAll('[onclick]').length, 0);
  const inlineScripts = [...document.querySelectorAll('script')]
    .filter(s => !s.src && s.textContent.trim());
  ck('нет инлайновых script', inlineScripts.length, 0);
  ck('Chart.js с integrity', html.includes('integrity="sha384-'), true);
  ck('Chart.js с crossorigin', html.includes('crossorigin="anonymous"'), true);
  // Смотрим саму политику, а не весь файл: слово встречается в комментарии
  const cspMeta = (html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || ['',''])[1];
  ck('в CSP нет unsafe-inline', cspMeta.includes('unsafe-inline'), false);
  ck('в CSP разрешён cdnjs', cspMeta.includes('cdnjs.cloudflare.com'), true);
  ck('script-src ограничен', cspMeta.indexOf(String.fromCharCode(115,99,114,105,112,116,45,115,114,99)) >= 0, true);

  console.log('');
  console.log('═'.repeat(58));
  console.log('Пройдено: ' + pass + '   Провалено: ' + fail);
  console.log('═'.repeat(58));
  dom.window.close();
  process.exit(fail ? 1 : 0);
})();
