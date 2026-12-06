/* ══════════════════════════════════════════════════════════════════
   FLIXGAME — СЕРВЕР
   ──────────────────────────────────────────────────────────────────
   Собирает вместе всё, что нельзя сделать на клиенте:
     2  rate limiting        7  CSRF
     4  SQL-инъекции         8  логирование
     5  CSP-заголовки        9  CAPTCHA
     6  HTTPS/HSTS          10  ограничение ставок

   ⚠️  Порядок middleware критичен. Он задан снизу вверх по степени
   доверия: сначала то, что отсекает мусор, потом то, что его читает.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);
const path = require('path');
const crypto = require('crypto');

const db = require('../src/db');
const csrf = require('./security/csrf');
const { logger, requestLogger } = require('./security/logger');
const { apiLimit, logLimit, hashIp, clientIp } = require('./security/rateLimit');
const authRoutes = require('./routes/auth');
const betRoutes = require('./routes/bets');
const userRoutes = require('./routes/users');
const paymentRoutes = require('./routes/payments');
const kycRoutes = require('./routes/kyc');
const adminRoutes = require('./routes/admin');
const publicRoutes = require('./routes/public');
const { requireRole } = require('./middleware/requireRole');
const geoBlock = require('./middleware/geoBlock');
const botDetect = require('./middleware/botDetect');
const alerts = require('./security/alerts');
const cashbackJob = require('./jobs/cashback');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const ORIGIN = process.env.APP_ORIGIN || `http://localhost:${PORT}`;
const EXTRA_ORIGINS = (process.env.TRUSTED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

/* ── Обязательные секреты ────────────────────────────────────────
   Падаем на старте, а не втихую работаем с дефолтным ключом:
   «временный» дефолт живёт в проде дольше всего. */
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error('✖ SESSION_SECRET не задан или короче 32 символов.');
  console.error('  Сгенерируйте:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

logger.attachDb(db);

/* ═════════════════════════════════════════════
   1. ДОВЕРИЕ К ПРОКСИ
   ═════════════════════════════════════════════
   Без этого за nginx req.ip будет 127.0.0.1 у всех, и rate limiting
   станет общим счётчиком на весь мир. С другой стороны, включать
   доверие БЕЗ прокси нельзя — тогда X-Forwarded-For подделает кто угодно. */
if (process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

app.disable('x-powered-by');

/* ═════════════════════════════════════════════
   2. ПРИНУДИТЕЛЬНЫЙ HTTPS  (пункт 6)
   ═════════════════════════════════════════════ */
if (IS_PROD) {
app.use((req, res, next) => {
    const proto = req.get('x-forwarded-proto') || req.protocol;
    if (proto !== 'https') {
      return res.redirect(301, 'https://' + req.get('host') + req.originalUrl);
    }
    next();
  });
}

/* ═════════════════════════════════════════════
   3. ЗАГОЛОВКИ БЕЗОПАСНОСТИ  (пункт 5)
   ═════════════════════════════════════════════ */
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],      // работает только как HTTP-заголовок
      formAction: ["'self'"],
      scriptSrc: ["'self'"],           // без unsafe-inline: инлайнового JS нет
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      frameSrc: ["'none'"],
      workerSrc: ["'self'"],
      manifestSrc: ["'self'"],
      upgradeInsecureRequests: IS_PROD ? [] : null,
      reportUri: ['/api/csp-report']
    }
  },
  hsts: IS_PROD ? { maxAge: 63072000, includeSubDomains: true, preload: false } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  crossOriginResourcePolicy: { policy: 'same-origin' },
  frameguard: { action: 'deny' },
  noSniff: true,
  xssFilter: false   // устаревший X-XSS-Protection сам по себе вносил уязвимости
}));

  /* CSP админки. Chart.js грузится с cdnjs, поэтому для /admin нужен
   отдельный script-src. Заголовок переопределяем точечно, чтобы
   основной сайт остался с жёстким script-src 'self'.
   'unsafe-inline' не добавляется ни здесь, ни там. */
const ADMIN_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' https://cdnjs.cloudflare.com",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'"
].join('; ');

app.use((req, res, next) => {
  if (req.path === '/admin' || req.path.startsWith('/admin/')) {
    res.set('Content-Security-Policy', ADMIN_CSP);
  }
  next();
});

app.use((req, res, next) => {
  /* API не должно попадать в поисковую выдачу: индексация
     эндпоинтов раскрывает структуру и приводит роботов туда,
     где им делать нечего. Статике заголовок не мешает. */
  if (req.path.startsWith('/api/')) res.set('X-Robots-Tag', 'noindex, nofollow');

  res.set('Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  next();
});

/* ═════════════════════════════════════════════
   3b. ГЕО-БЛОКИРОВКА  (ШАГ 4)
   ═════════════════════════════════════════════
   Стоит до разбора тела и до сессий: тратить ресурсы на запрос из
   закрытой юрисдикции незачем. Но ПОСЛЕ trust proxy — без него
   заголовку страны верить нельзя, его подделает сам клиент. */
app.use(geoBlock);

/* Отсечение явных ботов (БЛОК 2). После гео, до разбора тела:
   заявленному headless-браузеру незачем читать наш JSON. */
app.use(botDetect);

/* ═════════════════════════════════════════════
   4. РАЗБОР ТЕЛА ЗАПРОСА
   ═════════════════════════════════════════════
   Лимит размера обязателен: без него один POST на 500 МБ кладёт процесс. */
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(cookieParser());

// Некорректный JSON не должен ронять сервер стектрейсом наружу
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'BAD_JSON', message: 'Некорректный JSON' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'Запрос слишком большой' });
  }
  next(err);
});

/* ═════════════════════════════════════════════
   5. СЕССИИ
   ═════════════════════════════════════════════ */
app.use(session({
  name: 'fg_sid',                  // не connect.sid: не выдаём стек
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,        // не заводим сессию каждому боту
  rolling: true,
  /* Хранилище на SQLite вместо MemoryStore.
     MemoryStore терял все сессии при рестарте и тёк в памяти —
     он и сам предупреждает, что не предназначен для прода.
     Таблица sessions заводится в основной базе: одна резервная
     копия покрывает и пользователей, и их сессии.
     При нескольких инстансах нужен Redis — SQLite-файл общий
     только в пределах одной машины. */
  store: new SqliteStore({
    client: db.db,
    expired: {
      clear: true,
      intervalMs: 15 * 60 * 1000   // подчистка протухших раз в 15 минут
    }
  }),
  cookie: {
    httpOnly: true,                // JS не читает — XSS не украдёт сессию
    secure: IS_PROD,               // только по HTTPS
    sameSite: 'lax',               // основная защита от CSRF на уровне cookie
    maxAge: 2 * 60 * 60 * 1000,    // 2 часа
    path: '/'
  }
}));

/* ═════════════════════════════════════════════
   6. ЛОГИРОВАНИЕ  (пункт 8)
   ═════════════════════════════════════════════ */
app.use(requestLogger);

/* ═════════════════════════════════════════════
   7. CSRF  (пункт 7)
   ═════════════════════════════════════════════ */
app.use(csrf.ensureSecret(IS_PROD));
app.get('/api/csrf-token', csrf.tokenHandler);

app.use('/api', csrf.verify({
  allowedOrigins: [ORIGIN, ...EXTRA_ORIGINS],
  skip: ['/api/csp-report']   // отчёты CSP шлёт браузер, токена у него нет
}));

/* ═════════════════════════════════════════════
   8. МАРШРУТЫ
   ═════════════════════════════════════════════ */
app.use('/api', apiLimit);
app.use('/api/auth', authRoutes);
app.use('/api', betRoutes);
app.use('/api', userRoutes);
app.use('/api', paymentRoutes);
app.use('/api', kycRoutes);
app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);

/* Приём клиентских логов (пункт 8) */
app.post('/api/log/client', logLimit, (req, res) => {
  const events = Array.isArray(req.body?.events) ? req.body.events.slice(0, 50) : [];
  const ipHash = hashIp(clientIp(req));

  const entries = events
    .filter(e => e && typeof e.event === 'string')
    .map(e => ({
      ts: Date.now(),                       // время сервера, не клиента:
      time: new Date().toISOString(),       // клиентское подделывается
      level: 'info',
      event: 'client.' + e.event.slice(0, 48),
      userId: req.session?.userId ?? null,
      ipHash,
      sessionId: typeof e.sid === 'string' ? e.sid.slice(0, 64) : null,
      meta: typeof e.meta === 'object' && e.meta !== null ? e.meta : {}
    }));

  if (entries.length) {
    try { db.writeAuditBatch(entries); }
    catch (err) { logger.error('client_log.write_failed', { meta: { message: err.message } }); }
  }
  res.status(204).end();
});

/* Статистика обращений в поддержку (БЛОК 3).
   Пишем только тип нажатой кнопки — ни текста обращения, ни
   персональных данных здесь нет и быть не должно. */
const SUPPORT_TYPES = new Set(['telegram', 'email', 'faq']);

app.post('/api/log/support', logLimit, (req, res) => {
  const type = req.body && typeof req.body.type === 'string' ? req.body.type : '';
  if (!SUPPORT_TYPES.has(type)) {
    return res.status(400).json({ error: 'BAD_TYPE' });
  }

  logger.info('support.' + type, {
    userId: req.session && req.session.userId ? req.session.userId : null,
    ipHash: hashIp(clientIp(req)),
    meta: { path: req.get('referer') ? 'internal' : 'direct' }
  });

  res.status(204).end();
});

/* Приём отчётов о нарушениях CSP — ранний сигнал об XSS или
   о неучтённом ресурсе после релиза */
app.post('/api/csp-report',
  express.json({ type: ['application/csp-report', 'application/json'], limit: '16kb' }),
  (req, res) => {
    const report = req.body?.['csp-report'] || req.body;
    logger.security('csp.violation', {
      ipHash: hashIp(clientIp(req)),
      meta: {
        directive: report?.['violated-directive'],
        blockedUri: report?.['blocked-uri'],
        documentUri: report?.['document-uri']
      }
    });
    res.status(204).end();
  });

app.get('/api/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

/* ═════════════════════════════════════════════
   9. СТАТИКА  (пункт 12)
   ═════════════════════════════════════════════ */
const STATIC_ROOT = path.join(__dirname, '..', '..');

/* Админ-панель — статические файлы, но отдавать их можно только
   администратору. Проверка ОБЯЗАНА стоять до express.static:
   иначе статика отдаст /admin/index.html раньше любой проверки. */
app.use('/admin', (req, res, next) => {
  /* Роль читаем из БД на каждый запрос: снятие прав должно
     действовать сразу, а не после истечения чужой сессии. */
  const userId = req.session && req.session.userId;
  const adminUser = userId ? db.findUserById(userId) : null;

  if (!adminUser || adminUser.role !== 'admin' || adminUser.status === 'blocked') {
    logger.security('admin.page_denied', logger.ctx(req, {
      reason: !adminUser ? 'no_session' : 'not_admin'
    }));
    // Редирект, а не 404: это страница, а не API
    return res.redirect(302, '/');
  }
  next();
});

/* Загруженные документы KYC не раздаются веб-сервером вообще.
   Это паспорта и селфи — доступ к ним только через админ-API
   с проверкой роли, а не по угадываемому URL. */
app.use('/uploads', (req, res) => {
  logger.security('uploads.direct_access', logger.ctx(req));
  res.status(404).json({ error: 'NOT_FOUND' });
});

/* Файлы, которые не должны утечь, даже если окажутся в корне.
   ⚠️  Порядок критичен: этот фильтр обязан стоять ДО express.static.
   Ниже статики он был бы мёртвым кодом — существующий файл раздался
   бы раньше, чем дошла очередь до проверки, и до сюда доходили бы
   только запросы к несуществующим путям. */
const BLOCKED = /\.(env|log|sql|sqlite|db|bak|backup|old|key|pem|crt|sh|ps1|cjs|conf)$|^(package(-lock)?\.json|SECURITY\.md|CLAUDE\.md)$|\.original\.backup\.html$/i;
app.use((req, res, next) => {
  const name = path.basename(req.path);
  if (BLOCKED.test(name) || req.path.startsWith('/server/') || req.path.startsWith('/scripts/')) {
    logger.security('static.blocked', logger.ctx(req));
    return res.status(404).json({ error: 'NOT_FOUND' });
  }
  next();
});

app.use(express.static(STATIC_ROOT, {
  dotfiles: 'deny',           // .env, .git и прочие точечные — не отдаём
  index: 'index.html',
  etag: true,
  maxAge: '30d',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.set('Cache-Control', 'no-cache, must-revalidate');
    }
    res.set('X-Content-Type-Options', 'nosniff');
  }
}));

/* ═════════════════════════════════════════════
   10. ОБРАБОТКА ОШИБОК
   ═════════════════════════════════════════════ */
app.use((req, res) => {
  res.status(404).json({ error: 'NOT_FOUND' });
});

// Обязательно 4 аргумента — иначе Express не считает это обработчиком ошибок
app.use((err, req, res, next) => {
  logger.error('server.error', logger.ctx(req, {
    message: err.message,
    // Стектрейс — только в лог. В ответе он раскрывает структуру проекта.
    stack: IS_PROD ? undefined : err.stack
  }));

  /* Оповещение смены (БЛОК 8). Отправка асинхронная и с проглоченной
     ошибкой: недоступный Telegram не должен превратить одну пятисотку
     в две. Антиспам-кулдаун внутри alerts не даст залить чат при
     повторяющемся сбое. */
  alerts.alertServerError(err, req.path).catch(() => {});

  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: 'Внутренняя ошибка сервера',
    ...(IS_PROD ? {} : { detail: err.message })
  });
});

/* ═════════════════════════════════════════════
   ФОНОВЫЕ ЗАДАЧИ  (БЛОК 8)
   ═════════════════════════════════════════════
   ⚠️  setInterval живёт в памяти процесса: перезапуск сбрасывает
   отсчёт, а при нескольких инстансах задача выполнится столько раз,
   сколько инстансов запущено. Для одного процесса достаточно, для
   продакшена нужен внешний планировщик. */

const HOUR_MS = 60 * 60 * 1000;

/** Всплеск неудачных входов за последний час — подбор паролей. */
function checkFailedLogins() {
  try {
    const count = db.failedLoginsSince(Date.now() - HOUR_MS);
    if (count > alerts.THRESHOLDS.failedLoginsPerHour) {
      logger.security('security.failed_login_spike', { meta: { count, windowMinutes: 60 } });
      alerts.alertHighFailedLogins(count, 60).catch(() => {});
    }
  } catch (err) {
    logger.error('job.failed_logins_error', { meta: { message: err.message } });
  }
}

const failedLoginTimer = setInterval(checkFailedLogins, HOUR_MS);
failedLoginTimer.unref();

// Еженедельная выплата кешбека (БЛОК 3)
cashbackJob.start();

/* ═════════════════════════════════════════════
   ЗАПУСК
   ═════════════════════════════════════════════ */
const server = app.listen(PORT, () => {
  logger.info('server.start', { meta: { port: PORT, env: process.env.NODE_ENV || 'development' } });
  console.log(`\n  FLIXGAME сервер: http://localhost:${PORT}`);
  console.log(`  Режим: ${IS_PROD ? 'production' : 'development'}`);
  if (!IS_PROD) {
    console.log('  ⚠️  Dev-режим: HSTS и secure-cookie выключены\n');
  }
});

// Корректное завершение: дать активным запросам закончиться
function shutdown(signal) {
  logger.info('server.shutdown', { meta: { signal } });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('unhandledRejection', reason => {
  logger.error('unhandled_rejection', { meta: { reason: String(reason).slice(0, 500) } });
});

module.exports = app;
