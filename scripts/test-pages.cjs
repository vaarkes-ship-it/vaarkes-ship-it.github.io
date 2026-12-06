/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ СТРАНИЦ БОНУСОВ И ТУРНИРОВ (jsdom)
   Прогоняет pages/bonuses.html и pages/tournaments.html на фейковом
   API: витрина, прогресс вейджера, аккордеон, таймер, лидерборд.
   Запуск:  node scripts/test-pages.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (err) {
  console.log('');
  console.log('  jsdom не установлен — тесты страниц пропущены.');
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
    calls.push({ url: u, method: (opts && opts.method) || 'GET' });
    const json = b => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(b) });
    const fail401 = () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });

    if (u.includes('/api/csrf-token')) return json({ csrfToken: 'TOK' });
    for (const [pattern, handler] of routes) {
      if (u.includes(pattern)) {
        const r = typeof handler === 'function' ? handler(u) : handler;
        return r === 401 ? fail401() : json(r);
      }
    }
    return Promise.reject(new Error('offline'));
  };

  const scripts = ['js/security.js', 'js/page.js', extra];
  for (const f of scripts) {
    try { window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
    catch (e) { errors.push(f + ': ' + e.message); }
  }
  return { dom, window, document: window.document, errors, calls };
}

const PROFILE = {
  id: 7, username: 'player_one', email: 'p@e.com', balance: 500000, currency: 'RUB',
  level: { name: 'Бронза', progress: 20, next: 'Серебро' },
  kycStatus: 'verified', twoFactorEnabled: false, emailVerified: true, role: 'user'
};

const OFFERS = { bonuses: [
  { id: 1, name: 'Приветственный бонус', type: 'deposit', amount: 1000000,
    wagering: 25, minDeposit: 100000, minDepositFormatted: '1000', expiresAt: null },
  { id: 2, name: 'Кешбек по пятницам', type: 'cashback', amount: 0,
    wagering: 1, minDeposit: 0, minDepositFormatted: '0', expiresAt: null },
  { id: 3, name: '50 фриспинов', type: 'freespins', amount: 0,
    wagering: 20, minDeposit: 100000, minDepositFormatted: '1000', expiresAt: null }
] };

const MY_BONUSES = { bonuses: [
  { id: 11, name: 'Приветственный бонус', type: 'deposit', amount: 1000000,
    amountFormatted: '10000.00', wagered: 5000000, required: 25000000,
    wageredFormatted: '50000.00', requiredFormatted: '250000.00',
    progress: 20, status: 'active',
    grantedAt: new Date().toISOString(), expiresAt: null }
] };

(async () => {
  /* ══════════ БОНУСЫ: гость ══════════ */
  console.log('── Бонусы: без входа ──');
  {
    const { document: d, errors } = boot('pages/bonuses.html', [
      ['/api/user/profile', 401],
      ['/api/bonuses/active', 401],
      ['/api/bonuses', OFFERS]
    ], 'js/bonuses.js');
    await wait(350);

    ck('ошибок нет', errors.length ? errors.join('|') : 'нет', 'нет');
    ck('баннер для гостя',
      d.body.textContent.includes('Войдите, чтобы увидеть свои бонусы'), true);
    ck('витрина акций видна гостю', d.querySelectorAll('.offer-card').length, 3);
    ck('кнопка зовёт войти',
      d.querySelector('.offer-btn').textContent, 'Войти и получить');
  }

  /* ══════════ БОНУСЫ: игрок ══════════ */
  console.log('── Бонусы: с входом ──');
  {
    const { window: w, document: d, errors, calls } = boot('pages/bonuses.html', [
      ['/api/user/profile', PROFILE],
      ['/api/bonuses/active', MY_BONUSES],
      ['/api/bonuses', OFFERS]
    ], 'js/bonuses.js');
    await wait(350);

    ck('ошибок нет', errors.length ? errors.join('|') : 'нет', 'нет');
    ck('баланс в шапке',
      [...d.getElementById('phBalance').textContent].map(c => c.charCodeAt(0) === 160 ? ' ' : c).join(''),
      '₽5 000,00');
    ck('мой бонус показан', d.querySelectorAll('.bonus-item').length, 1);
    ck('прогресс-бар есть', Boolean(d.querySelector('.pf-bar-fill')), true);
    ck('ширина по прогрессу', d.querySelector('.pf-bar-fill').style.width, '20%');
    ck('суммы отыгрыша видны',
      d.querySelector('.bonus-progress-row').textContent.includes('20%'), true);
    ck('три акции', d.querySelectorAll('.offer-card').length, 3);
    ck('кнопка Получить', d.querySelector('.offer-btn').textContent, 'Получить');
    ck('заголовки акций',
      d.querySelector('.offer-headline').textContent, '+100% до 10 000 ₽');

    // Аккордеон
    const toggle = d.querySelector('[data-action="toggle-bonus-terms"]');
    ck('условия свёрнуты', d.getElementById('bonusTerms').classList.contains('open'), false);
    toggle.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    await wait(80);
    ck('условия раскрылись', d.getElementById('bonusTerms').classList.contains('open'), true);
    ck('aria-expanded обновлён', toggle.getAttribute('aria-expanded'), 'true');
    toggle.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    await wait(80);
    ck('свернулись обратно', d.getElementById('bonusTerms').classList.contains('open'), false);

    // Промокод: неверный формат не должен уходить на сервер
    const before = calls.length;
    d.getElementById('promoInput').value = 'ab';
    d.querySelector('[data-action="apply-promo"]')
      .dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    await wait(120);
    ck('короткий код не ушёл на сервер', calls.length, before);
    ck('показана ошибка', d.getElementById('promoErr').classList.contains('show'), true);

    ck('ссылка на ответственную игру',
      Boolean(d.querySelector('[data-action="goto-responsible"]')), true);
    ck('нет inline onclick', d.querySelectorAll('[onclick]').length, 0);
  }

  /* ══════════ ТУРНИРЫ: активный ══════════ */
  console.log('── Турниры: активный ──');
  {
    const CURRENT = {
      tournament: { id: 1, name: 'FLIXGAME Summer Cup', prizePool: 50000000,
        prizePoolFormatted: '500000', currency: 'RUB',
        startAt: new Date(Date.now() - 86400000).toISOString(),
        endAt: new Date(Date.now() + 3 * 86400000).toISOString(),
        endsInMs: 3 * 86400000 + 3661000 },
      leaderboard: [
        { rank: 1, userId: 5, username: 'DarkHorse', score: 128450, prize: 25000000, prizeFormatted: '250000' },
        { rank: 2, userId: 7, username: 'player_one', score: 98230, prize: 12500000, prizeFormatted: '125000' },
        { rank: 3, userId: 9, username: 'Killer', score: 87400, prize: 6250000, prizeFormatted: '62500' },
        { rank: 4, userId: 11, username: 'Fourth', score: 5000, prize: 0, prizeFormatted: null }
      ],
      upcoming: []
    };
    const UPCOMING = { tournaments: [
      { id: 2, name: 'Осенний марафон', prizePool: 30000000, prizePoolFormatted: '300000',
        currency: 'RUB', startAt: new Date(Date.now() + 5 * 86400000).toISOString(),
        endAt: new Date(Date.now() + 12 * 86400000).toISOString(), endsInMs: 0 }
    ] };

    const { window: w, document: d, errors } = boot('pages/tournaments.html', [
      ['/api/user/profile', PROFILE],
      ['/api/tournaments/current', CURRENT],
      ['/api/tournaments/upcoming', UPCOMING],
      ['/api/tournaments/leaderboard/', { tournament: CURRENT.tournament, leaderboard: CURRENT.leaderboard }]
    ], 'js/tournaments.js');
    await wait(400);

    ck('ошибок нет', errors.length ? errors.join('|') : 'нет', 'нет');
    ck('название турнира', d.querySelector('.tourn-name').textContent, 'FLIXGAME Summer Cup');
    ck('фонд крупно',
      [...d.querySelector('.tourn-prize').textContent].map(c => c.charCodeAt(0) === 160 ? ' ' : c).join(''),
      '₽500 000');

    // Таймер: 3 дня 1 час 1 минута
    ck('дней', d.getElementById('td').textContent, '03');
    ck('часов', d.getElementById('th').textContent, '01');
    ck('минут', d.getElementById('tm').textContent, '01');
    ck('секунды заполнены', /^\d{2}$/.test(d.getElementById('ts').textContent), true);

    // Тикает
    const before = d.getElementById('ts').textContent;
    await wait(1100);
    ck('таймер обновляется', d.getElementById('ts').textContent !== before, true);

    ck('строк лидерборда', d.querySelectorAll('.lb-table tbody tr').length, 4);
    ck('медаль у первого', d.querySelector('.lb-medal').textContent, '🥇');
    ck('номер у четвёртого',
      [...d.querySelectorAll('.lb-num')].map(n => n.textContent).join(','), '4');
    ck('аватар-инициалы', Boolean(d.querySelector('.lb-avatar')), true);
    ck('своя строка подсвечена', d.querySelectorAll('.lb-mine').length, 1);
    ck('метка «вы»', Boolean(d.querySelector('.lb-you')), true);
    ck('приз у топ-3', d.querySelectorAll('.lb-prize').length, 3);

    ck('предстоящий турнир', d.querySelectorAll('.upcoming-card').length, 1);
    ck('название предстоящего',
      d.querySelector('.upcoming-name').textContent, 'Осенний марафон');
    ck('кнопка участия', d.getElementById('joinBtn').textContent, 'Участвовать');
    ck('нет inline onclick', d.querySelectorAll('[onclick]').length, 0);
  }

  /* ══════════ ТУРНИРЫ: турниров нет ══════════ */
  console.log('── Турниры: пусто ──');
  {
    const { document: d, errors } = boot('pages/tournaments.html', [
      ['/api/user/profile', 401],
      ['/api/tournaments/current', { tournament: null, leaderboard: [], upcoming: [] }],
      ['/api/tournaments/upcoming', { tournaments: [] }]
    ], 'js/tournaments.js');
    await wait(350);

    ck('ошибок нет', errors.length ? errors.join('|') : 'нет', 'нет');
    ck('сообщение о новом турнире',
      d.body.textContent.includes('Скоро новый турнир'), true);
    ck('лидерборд скрыт',
      d.getElementById('leaderboardSection').classList.contains('is-hidden'), true);
    ck('нет запланированных',
      d.body.textContent.includes('Новых турниров пока не запланировано'), true);
  }

  console.log('\n  Пройдено: ' + pass + '   Провалено: ' + fail);
  process.exit(fail ? 1 : 0);
})();
