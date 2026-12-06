/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ ПРОФИЛЯ И КОШЕЛЬКА (jsdom)
   ──────────────────────────────────────────────────────────────────
   VIP-блок и вкладка рефералов в pages/profile.html (БЛОКИ 3-4),
   поле промокода в pages/wallet.html (БЛОК 2).

   Запуск:  node scripts/test-profile-wallet.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (err) {
  console.log('');
  console.log('  jsdom не установлен — тесты пропущены.');
  console.log('');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ck = (n, a, e) => {
  if (a === e) pass++;
  else { fail++; console.log('  ✗ ' + n + ' → ' + JSON.stringify(a) + ' (ждали ' + JSON.stringify(e) + ')'); }
};
const wait = ms => new Promise(r => setTimeout(r, ms));
const group = t => console.log('── ' + t + ' ──');

/* toLocaleString('ru-RU') ставит неразрывный пробел (U+00A0).
   Сравнивать с обычным бесполезно — нормализуем по коду символа. */
const norm = s => String(s).split(String.fromCharCode(160)).join(' ');

function boot(page, routes, extra) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Could not load script/.test(e.message)) errors.push(e.message); });

  const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'https://flixgame.example/' + page,
    virtualConsole: vc, pretendToBeVisual: true
  });
  const { window } = dom;
  window.scrollTo = () => {};
  window.Element.prototype.scrollIntoView = function () {};

  const calls = [];
  window.fetch = (url, opts) => {
    const u = String(url);
    calls.push({ url: u, method: (opts && opts.method) || 'GET', opts });
    const json = b => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(b) });
    const fail401 = () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });

    if (u.includes('/api/csrf-token')) return json({ csrfToken: 'TOK' });
    for (const [pattern, handler] of routes) {
      if (u.includes(pattern)) {
        const r = typeof handler === 'function' ? handler(u, opts) : handler;
        if (r === 401) return fail401();
        if (r && r.__status) {
          return Promise.resolve({
            ok: r.__status < 400, status: r.__status,
            json: () => Promise.resolve(r.body || {})
          });
        }
        return json(r);
      }
    }
    return Promise.reject(new Error('offline'));
  };

  for (const f of ['js/security.js', 'js/page.js', extra]) {
    try { window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
    catch (e) { errors.push(f + ': ' + e.message); }
  }
  return { dom, window, document: window.document, errors, calls };
}

const click = node => node.dispatchEvent(
  new node.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));

const PROFILE = {
  id: 7, username: 'player_one', email: 'p@e.com', balance: 500000, currency: 'RUB',
  level: { name: 'Бронза', progress: 20, next: 'Серебро' },
  kycStatus: 'verified', twoFactorEnabled: false, emailVerified: true, role: 'user'
};

const VIP = {
  level: 2, name: 'Серебро', icon: '🥈', cashbackPct: 5, weeklyLimit: 200000,
  totalWagered: 6000000, totalWageredFormatted: '60000.00',
  progress: 7, currency: 'RUB',
  nextLevel: {
    level: 3, name: 'Золото', icon: '🥇', minWagered: 20000000,
    cashbackPct: 8, remaining: 14000000, remainingFormatted: '140000.00'
  },
  cashbackPending: 45000, cashbackPendingFormatted: '450.00',
  levels: [
    { level: 0, name: 'Стандарт', icon: '•', minWagered: 0, minWageredFormatted: '0', cashbackPct: 0 },
    { level: 1, name: 'Бронза', icon: '🥉', minWagered: 1000000, minWageredFormatted: '10000', cashbackPct: 3 },
    { level: 2, name: 'Серебро', icon: '🥈', minWagered: 5000000, minWageredFormatted: '50000', cashbackPct: 5 },
    { level: 3, name: 'Золото', icon: '🥇', minWagered: 20000000, minWageredFormatted: '200000', cashbackPct: 8 },
    { level: 4, name: 'Платина', icon: '💎', minWagered: 100000000, minWageredFormatted: '1000000', cashbackPct: 12 }
  ],
  history: [
    { id: 1, amountMinor: 30000, amount: '300.00', paidAt: new Date().toISOString() },
    { id: 2, amountMinor: 12000, amount: '120.00', paidAt: new Date().toISOString() }
  ]
};

const REFERRAL = {
  code: 'A7XK29QP',
  link: 'https://flixgame.com/?ref=A7XK29QP',
  percent: 5,
  referrals: [
    { userId: 11, username: 'invited_one', joinedAt: new Date().toISOString(),
      deposited: 300000, depositedFormatted: '3000.00', firstDeposit: true },
    { userId: 12, username: 'invited_two', joinedAt: new Date().toISOString(),
      deposited: 0, depositedFormatted: '0.00', firstDeposit: false }
  ],
  total: 2, active: 1, earnings: 15000, earningsFormatted: '150.00', payouts: 1
};

(async () => {
  /* ══════════ ПРОФИЛЬ: VIP ══════════ */
  group('Профиль: VIP-блок');
  const p = boot('pages/profile.html', [
    ['/api/user/profile', PROFILE],
    ['/api/user/vip', VIP],
    ['/api/user/referral', REFERRAL],
    ['/api/bets', { bets: [], total: 0, page: 1, pages: 1, games: [] }],
    ['/api/transactions', { transactions: [], total: 0, page: 1, pages: 1 }],
    ['/api/user/sessions', { sessions: [] }]
  ], 'js/profile.js');
  const d = p.document;
  await wait(260);

  ck('без ошибок исполнения', p.errors.length, 0);
  ck('VIP-блок заполнен', d.querySelectorAll('#vipCard .vip-head').length, 1);
  ck('название уровня', d.querySelector('.vip-name').textContent, 'Серебро');
  ck('иконка уровня', d.querySelector('.vip-icon').textContent, '🥈');
  ck('класс уровня для канта',
    d.querySelector('.vip-icon').classList.contains('vip-level-2'), true);
  ck('процент кешбека назван',
    d.querySelector('.vip-sub').textContent.includes('5%'), true);
  ck('ожидаемый кешбек',
    norm(d.querySelector('.vip-pending-value').textContent).includes('450'), true);

  ck('прогресс-бар VIP заполнен на 7%',
    d.querySelector('#vipCard .pf-bar-fill').style.width, '7%');
  ck('следующий уровень назван',
    d.querySelector('.vip-progress-label').textContent.includes('Золото'), true);
  ck('остаток до уровня показан',
    norm(d.querySelector('.vip-progress-value').textContent).includes('140'), true);
  ck('оборот показан',
    norm(d.querySelector('.vip-turnover').textContent).includes('60'), true);

  ck('лестница из пяти ступеней', d.querySelectorAll('.vip-step').length, 5);
  ck('текущая ступень отмечена', d.querySelectorAll('.vip-step.current').length, 1);
  ck('текущая — Серебро',
    d.querySelector('.vip-step.current .vip-step-name').textContent, 'Серебро');
  ck('пройденные ступени отмечены', d.querySelectorAll('.vip-step.passed').length, 2);
  ck('нулевой кешбек прочерком',
    d.querySelectorAll('.vip-step-pct')[0].textContent, '—');

  ck('история выплат показана', d.querySelectorAll('.vip-history-row').length, 2);
  ck('пояснение про еженедельность',
    d.getElementById('vipCard').textContent.includes('раз в неделю'), true);
  ck('пояснение про оборот, а не депозиты',
    d.getElementById('vipCard').textContent.includes('не депозитов'), true);

  /* ══════════ ПРОФИЛЬ: РЕФЕРАЛЫ ══════════ */
  group('Профиль: рефералы');
  const tab = [...d.querySelectorAll('[data-tab]')].find(t => t.dataset.tab === 'referrals');
  ck('вкладка есть', Boolean(tab), true);
  click(tab);
  await wait(260);

  ck('ссылка подставлена', d.getElementById('refLink').value, REFERRAL.link);
  ck('поле только для чтения', d.getElementById('refLink').hasAttribute('readonly'), true);
  ck('код показан', d.querySelector('.ref-code').textContent, 'A7XK29QP');
  ck('процент назван',
    d.getElementById('referralBody').textContent.includes('5%'), true);

  ck('три показателя', d.querySelectorAll('.ref-stat').length, 3);
  ck('приглашено', d.querySelectorAll('.ref-stat-value')[0].textContent, '2');
  ck('с депозитом', d.querySelectorAll('.ref-stat-value')[1].textContent, '1');
  ck('заработано',
    norm(d.querySelectorAll('.ref-stat-value')[2].textContent).includes('150'), true);

  ck('строк приглашённых', d.querySelectorAll('.ref-row').length, 2);
  ck('внёсший депозит помечен',
    Boolean(d.querySelector('.ref-row .p-badge.b-completed')), true);
  ck('ожидающий помечен',
    Boolean(d.querySelector('.ref-row .p-badge.b-pending')), true);

  // Копирование: clipboard в jsdom нет — проверяем запасной путь
  const copyBtn = d.querySelector('[data-action="copy-ref"]');
  ck('кнопка копирования есть', Boolean(copyBtn), true);
  let copyCalled = false;
  p.window.document.execCommand = () => { copyCalled = true; return true; };
  p.window.HTMLInputElement.prototype.select = function () {};
  p.window.HTMLInputElement.prototype.setSelectionRange = function () {};
  click(copyBtn);
  await wait(120);
  ck('запасной путь копирования сработал', copyCalled, true);
  ck('кнопка подтвердила действие', copyBtn.textContent, 'Скопировано');

  ck('нет inline onclick', d.querySelectorAll('[onclick]').length, 0);
  p.dom.window.close();

  /* ══════════ КОШЕЛЁК: ПРОМОКОД ══════════ */
  group('Кошелёк: промокод');
  let promoReply = { ok: true, type: 'bonus_money', value: 50000,
                     message: 'Начислен бонус 500.00 RUB. Отыгрыш x20' };

  const w = boot('pages/wallet.html', [
    ['/api/user/profile', PROFILE],
    ['/api/promo/apply', () => promoReply],
    ['/api/transactions', { transactions: [], total: 0, page: 1, pages: 1 }]
  ], 'js/wallet.js');
  const wd = w.document;
  await wait(220);

  ck('без ошибок исполнения', w.errors.length, 0);
  ck('поле промокода есть', Boolean(wd.getElementById('promoCode')), true);
  ck('кнопка применения есть', Boolean(wd.getElementById('promoBtn')), true);
  ck('сказано про отыгрыш',
    wd.querySelector('.promo-row').parentNode.textContent.includes('отыгрыша'), true);

  // Слишком короткий код не должен уходить на сервер
  const before = w.calls.length;
  wd.getElementById('promoCode').value = 'AB';
  click(wd.getElementById('promoBtn'));
  await wait(120);
  ck('короткий код не отправлен', w.calls.length, before);
  ck('ошибка показана', wd.getElementById('promoCodeErr').classList.contains('show'), true);

  // Кириллица тоже отсекается на клиенте
  wd.getElementById('promoCode').value = 'ЛЕТО2026';
  click(wd.getElementById('promoBtn'));
  await wait(120);
  ck('кириллица не отправлена', w.calls.length, before);

  // Нормальный код
  wd.getElementById('promoCode').value = 'summer-2026';
  click(wd.getElementById('promoBtn'));
  await wait(220);

  const promoCall = w.calls.filter(c => c.url.includes('/api/promo/apply')).pop();
  ck('запрос отправлен', Boolean(promoCall), true);
  ck('метод POST', promoCall.method, 'POST');
  ck('код приведён к верхнему регистру',
    JSON.parse(promoCall.opts.body).code, 'SUMMER-2026');
  ck('CSRF-токен приложен',
    Boolean(promoCall.opts.headers.get('X-CSRF-Token')), true);
  ck('поле очищено после успеха', wd.getElementById('promoCode').value, '');
  ck('кнопка вернулась в исходное', wd.getElementById('promoBtn').textContent, 'Применить');

  // Отказ сервера показывается в поле, а не теряется
  promoReply = { __status: 404, body: { error: 'INVALID_CODE', message: 'Промокод недействителен' } };
  wd.getElementById('promoCode').value = 'NOSUCHCODE';
  click(wd.getElementById('promoBtn'));
  await wait(220);
  ck('ошибка сервера показана',
    wd.getElementById('promoCodeErr').textContent.includes('недействителен'), true);
  ck('кнопка разблокирована', wd.getElementById('promoBtn').disabled, false);

  ck('нет inline onclick', wd.querySelectorAll('[onclick]').length, 0);
  w.dom.window.close();

  console.log('');
  console.log('═'.repeat(58));
  console.log('Пройдено: ' + pass + '   Провалено: ' + fail);
  console.log('═'.repeat(58));
  process.exit(fail ? 1 : 0);
})();
