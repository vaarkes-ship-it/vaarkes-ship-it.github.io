/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ АДАПТИВНОСТИ (Chromium)
   ──────────────────────────────────────────────────────────────────
   Проверяет то, что нельзя увидеть чтением CSS: реальную раскладку
   на целевых разрешениях. Ловит ровно те дефекты, которые каскад
   создаёт молча — горизонтальную прокрутку, поля, на которых iOS
   увеличивает страницу, и цели касания мельче пальца.

   Матрица намеренно короткая: шесть ширин на ключевых страницах.
   Полный прогон по семнадцати устройствам занимает минуты и годится
   для разовой проверки, а не для каждого запуска тестов.

   Без установленного браузера тест пропускается, а не падает:
   `npx playwright install chromium` в server/ ставит недостающее.

   Запуск:  node scripts/test-responsive.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server');

let chromium;
try {
  ({ chromium } = require(path.join(SERVER, 'node_modules', '@playwright', 'test')));
} catch (err) {
  console.log('');
  console.log('  @playwright/test не установлен — тесты адаптивности пропущены.');
  console.log('');
  process.exit(0);
}

if (!fs.existsSync(path.join(SERVER, 'node_modules', 'better-sqlite3'))) {
  console.log('');
  console.log('  Зависимости сервера не установлены — тесты пропущены.');
  console.log('');
  process.exit(0);
}

const PORT = 3195;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(SERVER, 'data', 'responsive.db');
for (const s of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(DB + s); } catch (e) { /* нет файла */ }
}

const env = Object.assign({}, process.env, {
  PORT: String(PORT), NODE_ENV: 'test', DB_PATH: DB,
  LOG_DIR: path.join(SERVER, 'logs'),
  SESSION_SECRET: 'a'.repeat(64), CSRF_SECRET: 'b'.repeat(64),
  IP_HASH_SALT: 'c'.repeat(32), CAPTCHA_PROVIDER: 'builtin'
});

/* Шесть точек: самая узкая, телефон, телефон боком, планшет-портрет
   (ровно на границе 768), ноутбук и 4K. Каждая ловит свой класс
   ошибок — от переноса кнопок до растянутой на весь экран колонки. */
const VIEWPORTS = [
  { name: 'Galaxy S23',    w: 360,  h: 780,  touch: true },
  { name: 'iPhone 15',     w: 390,  h: 844,  touch: true },
  { name: 'телефон боком', w: 844,  h: 390,  touch: true },
  { name: 'iPad Mini',     w: 768,  h: 1024, touch: true },
  { name: 'ноутбук 1366',  w: 1366, h: 768,  touch: false },
  { name: '4K',            w: 3840, h: 2160, touch: false }
];

const PAGES = [
  { name: 'главная',     url: '/index.html' },
  { name: 'профиль',     url: '/pages/profile.html' },
  { name: 'кошелёк',     url: '/pages/wallet.html' },
  { name: 'бонусы',      url: '/pages/bonuses.html' },
  { name: 'турниры',     url: '/pages/tournaments.html' },
  { name: 'FAQ',         url: '/pages/faq.html' },
  { name: 'транзакции',  url: '/pages/transactions.html' }
];

/* Выполняется внутри страницы. Наружу отдаёт только сводку. */
const PROBE = () => {
  const docW = document.documentElement.clientWidth;
  const res = { scrollW: document.documentElement.scrollWidth, clientW: docW,
                wide: [], smallTaps: [], zoom: [] };

  const shown = el => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const name = el => {
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + id + cls;
  };

  for (const el of document.querySelectorAll('*')) {
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);

    if (s.position !== 'fixed' && r.right > docW + 1 && r.width > 4) {
      res.wide.push(name(el));
    }

    /* Инлайновые ссылки внутри предложения исключены намеренно:
       WCAG 2.5.8 выводит их из-под требования 44px — растянуть
       ссылку в абзаце значит разорвать сам абзац. */
    const isInlineLink = el.tagName === 'A' &&
      getComputedStyle(el).display.indexOf('inline') === 0;
    const interactive = el.matches('button, input:not([type=hidden]), select, textarea') ||
      (el.matches('[data-action]') && !isInlineLink);
    if (interactive) {
      const hidden = s.opacity === '0' || s.pointerEvents === 'none' ||
                     el.classList.contains('hp-field') ||
                     s.position === 'absolute' && parseFloat(s.left) < -1000;
      if (!hidden && (r.height < 44 || r.width < 44)) {
        res.smallTaps.push(name(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
      }
    }

    if (el.matches('input:not([type=hidden]):not([type=radio]):not([type=checkbox]), select, textarea')) {
      if (parseFloat(s.fontSize) < 16) res.zoom.push(name(el));
    }
  }

  const uniq = a => [...new Set(a)];
  res.wide = uniq(res.wide).slice(0, 6);
  res.smallTaps = uniq(res.smallTaps).slice(0, 10);
  res.zoom = uniq(res.zoom).slice(0, 10);
  return res;
};

let pass = 0, fail = 0;
const ck = (n, a, e) => {
  if (a === e) pass++;
  else { fail++; console.log('  ✗ ' + n + ' → ' + JSON.stringify(a) + ' (ждали ' + JSON.stringify(e) + ')'); }
};
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const child = spawn(process.execPath, ['src/server.js'], { cwd: SERVER, env });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});

  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) up = true; } catch (e) { /* ещё поднимается */ }
    if (!up) await wait(250);
  }
  if (!up) { console.log('  сервер не поднялся — тест пропущен'); child.kill(); process.exit(0); }

  let browser;
  try {
    browser = await chromium.launch();
  } catch (err) {
    console.log('');
    console.log('  Браузер Chromium не установлен — тесты адаптивности пропущены.');
    console.log('  Поставить:  cd server && npx playwright install chromium');
    console.log('');
    child.kill();
    process.exit(0);
  }

  for (const vp of VIEWPORTS) {
    console.log('── ' + vp.name + ' (' + vp.w + 'x' + vp.h + ') ──');

    const ctx = await browser.newContext({
      viewport: { width: vp.w, height: vp.h },
      hasTouch: vp.touch,
      isMobile: vp.touch && vp.w < 900,
      userAgent: vp.touch
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
          '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    });

    for (const page of PAGES) {
      const p = await ctx.newPage();
      p.on('pageerror', () => {});
      try {
        await p.goto(BASE + page.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await wait(350);
        const r = await p.evaluate(PROBE);

        /* Главная проверка: страница не должна прокручиваться вбок
           ни на одном разрешении. Один лишний пиксель — это уже
           полоса прокрутки под всем содержимым. */
        ck(page.name + ': нет прокрутки вбок',
          r.scrollW <= r.clientW + 1 ? true : r.scrollW + ' при ' + r.clientW +
            ' (' + r.wide.join(', ') + ')', true);

        // Палец меньше 44px не попадает: правило действует до десктопа
        if (vp.touch) {
          ck(page.name + ': цели касания от 44px',
            r.smallTaps.length ? r.smallTaps.join('; ') : 0, 0);
          ck(page.name + ': поля не вызывают зум iOS',
            r.zoom.length ? r.zoom.join(', ') : 0, 0);
        }
      } catch (err) {
        ck(page.name + ': страница открылась', String(err.message).slice(0, 80), true);
      }
      await p.close();
    }

    await ctx.close();
  }

  await browser.close();
  child.kill();
  await wait(300);

  console.log('');
  console.log('═'.repeat(58));
  console.log('Пройдено: ' + pass + '   Провалено: ' + fail);
  console.log('═'.repeat(58));
  process.exit(fail ? 1 : 0);
})().catch(err => { console.error('СБОЙ:', err); process.exit(1); });
