/* ══════════════════════════════════════════════════════════════════
   ОТСЕЧЕНИЕ ЯВНЫХ БОТОВ  (БЛОК 2)
   ──────────────────────────────────────────────────────────────────
   ⚠️  Это фильтр от ленивых, а не защита. User-Agent задаёт клиент,
   и любой headless-браузер меняет его одной настройкой. Ловим тех,
   кто не потрудился этого сделать — а таких большинство в фоновом
   шуме сканеров.

   Что НЕ делаем намеренно:
   • не блокируем поисковых роботов — сайт должен индексироваться;
   • не проверяем «подозрительные» признаки вроде отсутствия
     Accept-Language: у части реальных браузеров их тоже нет,
     и ложное срабатывание отрежет живого игрока.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const { logger } = require('../security/logger');

/* Признаки средств автоматизации в User-Agent.
   Список намеренно узкий: только то, что прямо себя называет. */
const AUTOMATION_MARKERS = [
  'headlesschrome',
  'phantomjs',
  'selenium',
  'webdriver',
  'puppeteer',
  'playwright',
  'electron/',
  'chrome-lighthouse',
  'python-requests',
  'scrapy',
  'httpclient',
  'go-http-client',
  'okhttp',
  'java/',
  'libwww-perl',
  'wget/'
];

/* Поисковые роботы — пропускаем всегда: без них сайта нет в выдаче.
   Проверяются ДО маркеров автоматизации. */
const SEARCH_BOTS = [
  'googlebot', 'bingbot', 'yandexbot', 'duckduckbot',
  'applebot', 'slurp', 'baiduspider'
];

/* Пути, по которым автоматизация допустима: проверки живости и
   отчёты браузера о нарушениях политики безопасности. */
const ALLOWED_PATHS = new Set(['/api/health', '/api/csp-report']);

function isSearchBot(ua) {
  return SEARCH_BOTS.some(marker => ua.includes(marker));
}

function automationMarker(ua) {
  return AUTOMATION_MARKERS.find(marker => ua.includes(marker)) || null;
}

function botDetect(req, res, next) {
  if (ALLOWED_PATHS.has(req.path)) return next();

  const ua = String(req.get('user-agent') || '').toLowerCase();

  /* Пустой User-Agent не блокируем: его убирают приватные браузеры
     и корпоративные прокси, и это делают живые люди. */
  if (!ua) return next();

  if (isSearchBot(ua)) return next();

  const marker = automationMarker(ua);
  if (!marker) return next();

  req.securityEvent = 'bot.blocked';
  logger.security('bot.blocked', logger.ctx(req, { marker }));

  /* Ответ короткий и одинаковый: подробности подсказали бы,
     что именно менять в заголовке. */
  return res.status(403).json({ error: 'Access denied' });
}

module.exports = botDetect;
module.exports.AUTOMATION_MARKERS = AUTOMATION_MARKERS;
module.exports.SEARCH_BOTS = SEARCH_BOTS;
module.exports.automationMarker = automationMarker;
module.exports.isSearchBot = isSearchBot;
