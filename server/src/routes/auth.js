/* ══════════════════════════════════════════════════════════════════
   МАРШРУТЫ АВТОРИЗАЦИИ  (пункты 1, 2, 4, 8, 9)
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const argon2 = require('argon2');
const crypto = require('crypto');

const db = require('../db');
const v = require('../security/validators');
const captcha = require('../security/captcha');
const { registerLimit, registerDailyLimit, captchaLimit,
        loginLimit, hashIp, clientIp, rateLimit } = require('../security/rateLimit');
const { makeReferralCode } = require('../migrations');
const { logger } = require('../security/logger');
const mailer = require('../security/mailer');
const alerts = require('../security/alerts');
const twoFactor = require('../security/twoFactor');
const { parseUserAgent } = require('../lib/userAgent');
const deviceGuard = require('../lib/deviceGuard');
const qrcode = require('qrcode');

const router = express.Router();

/* Реферальный код из формы или из ссылки ?ref=. Приводим к тому же
   виду, в каком коды хранятся, и режем всё лишнее: строка идёт
   в запрос к БД и в журнал. */
function normalizeRefCode(raw) {
  const value = v.asString(raw);
  if (!value) return null;
  const code = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === 8 ? code : null;
}

/* Argon2id — актуальная рекомендация OWASP. bcrypt тоже приемлем,
   но у него потолок пароля 72 байта и нет защиты от GPU-параллелизма. */
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,   // 19 МБ — минимум по OWASP
  timeCost: 2,
  parallelism: 1
};

/* ══════════ CAPTCHA ══════════ */
router.get('/captcha', captchaLimit, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(captcha.issueChallenge());
});

/* ══════════ РЕГИСТРАЦИЯ ══════════ */
router.post('/register', registerLimit, registerDailyLimit, async (req, res) => {
  const body = req.body || {};

  /* 0. Бан устройства. Проверяем первым: если машина в бане,
     тратить Argon2 и обращения к базе незачем. Причину не
     раскрываем — иначе нарушитель поймёт, что менять. */
  const device = deviceGuard.checkDevice(req, body.deviceFingerprint, 'register');
  if (device.blocked) {
    return res.status(403).json({ error: 'Регистрация недоступна' });
  }

  // 1. Сигналы бота — до дорогих операций
  if (!captcha.checkHoneypot(body.website)) {
    logger.security('register.honeypot', logger.ctx(req));
    // Отвечаем как при успехе: не подсказываем боту, что он раскрыт
    return res.status(201).json({ ok: true });
  }
  if (body.formStartedAt && !captcha.checkTiming(body.formStartedAt)) {
    logger.security('register.too_fast', logger.ctx(req));
    return res.status(400).json({ error: 'TOO_FAST', message: 'Форма заполнена слишком быстро' });
  }

  // 2. Валидация полей
  const email = v.validateEmail(body.email);
  const phone = v.validatePhone(body.phone);
  const currency = v.validateCurrency(body.currency);
  const birthdate = v.validateBirthdate(body.birthdate);
  const password = v.validatePassword(body.password, {
    email: email.ok ? email.value : '',
    phone: phone.ok ? phone.value : ''
  });

  const errors = {};
  if (!email.ok) errors.email = email.msg;
  if (!phone.ok) errors.phone = phone.msg;
  if (!currency.ok) errors.currency = currency.msg;
  if (!birthdate.ok) errors.birthdate = birthdate.msg;
  if (!password.ok) errors.password = password.msg;

  if (Object.keys(errors).length) {
    if (birthdate.underage) {
      // Отдельное событие: попытки регистрации детей нужно видеть
      logger.security('register.underage', logger.ctx(req, {}));
    }
    logger.warn('register.validation_failed', logger.ctx(req, { fields: Object.keys(errors) }));
    return res.status(400).json({ error: 'VALIDATION_FAILED', errors });
  }

  // 3. CAPTCHA
  const captchaResult = await captcha.verify({
    token: body.captchaToken,
    answer: typeof body.captchaAnswer === 'string' ? body.captchaAnswer : '',
    providerResponse: body.captchaResponse,
    remoteIp: clientIp(req)
  });
  if (!captchaResult.ok) {
    logger.security('register.captcha_failed', logger.ctx(req, { reason: captchaResult.reason }));
    return res.status(400).json({ error: 'CAPTCHA_FAILED', message: 'Проверка не пройдена' });
  }

  // 4. Создание пользователя
  try {
    const passwordHash = await argon2.hash(password.value, ARGON_OPTIONS);
    const userId = db.createUser({
      email: email.value, phone: phone.value,
      passwordHash, currency: currency.value, birthdate: birthdate.value
    });

    /* Реферальный код новому аккаунту (БЛОК 4). Коллизия по UNIQUE
       возможна, поэтому несколько попыток; провал не отменяет
       регистрацию — код выдастся при первом заходе в раздел. */
    for (let attempt = 0; attempt < 5; attempt++) {
      try { db.setReferralCode(userId, makeReferralCode(userId)); break; }
      catch (e) { /* другой код — пробуем снова */ }
    }

    /* Кто пригласил. Неизвестный или свой же код молча игнорируем:
       сообщение «такого кода нет» превратило бы форму регистрации
       в перебиратель чужих реферальных кодов. */
    const refCode = normalizeRefCode(body.refCode);
    if (refCode) {
      const referrer = db.findUserByRefCode(refCode);
      if (referrer && referrer.id !== userId && referrer.status === 'active') {
        db.setReferrer(userId, referrer.id);
        logger.info('referral.linked', logger.ctx(req, {
          userId, referrerId: referrer.id
        }));
      } else {
        logger.info('referral.unknown_code', logger.ctx(req, { userId }));
      }
    }

    req.session.userId = userId;
    req.session.ua = String(req.get('user-agent') || '').slice(0, 200);
    req.session.createdAt = Date.now();

    /* Связываем устройство с аккаунтом и считаем, сколько их уже.
       Больше порога — помечаем событием, но не блокируем: под одним
       отпечатком легко окажутся два человека с общего компьютера. */
    const deviceInfo = deviceGuard.noteRegistration(req, device.hash, userId);

    // Письмо подтверждения (ШАГ 9). Отправка не блокирует ответ:
    // недоступный SMTP не должен ломать регистрацию.
    issueVerificationEmail(userId, email.value).catch(() => {});

    logger.info('register.success', logger.ctx(req, {
      userId, currency: currency.value,
      // Сколько аккаунтов уже связано с этим устройством и был ли флаг
      deviceAccounts: deviceInfo.accounts,
      multiAccountFlagged: deviceInfo.flagged
    }));
    /* Флаг наружу не отдаём: клиенту незачем знать, что аккаунт
       помечен — иначе подбирать обход станет заметно проще. */
    return res.status(201).json({ ok: true, userId, emailVerificationSent: true });

  } catch (err) {
    // UNIQUE по email. Сообщение намеренно обобщённое: точный ответ
    // «email занят» превращает форму в перечислитель аккаунтов.
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      logger.security('register.duplicate', logger.ctx(req));
      return res.status(409).json({
        error: 'REGISTRATION_FAILED',
        message: 'Не удалось создать аккаунт с этими данными'
      });
    }
    logger.error('register.error', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL', message: 'Внутренняя ошибка' });
  }
});

/* ══════════ ВХОД ══════════ */
const MAX_FAILED = 8;
const LOCK_MS = 30 * 60 * 1000;

router.post('/login', loginLimit, async (req, res) => {
  const body = req.body || {};

  /* Бан устройства проверяем до сверки пароля: заблокированной
     машине нет смысла отвечать даже «неверный пароль». */
  const device = deviceGuard.checkDevice(req, body.deviceFingerprint, 'login');
  if (device.blocked) {
    return res.status(403).json({ error: 'Access denied' });
  }

  if (!captcha.checkHoneypot(body.website)) {
    logger.security('login.honeypot', logger.ctx(req));
    return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Неверный логин или пароль' });
  }

  const identifier = v.asString(body.identifier);
  const password = v.asString(body.password);

  if (!identifier || !password || identifier.length > 254 || password.length > 128) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Укажите логин и пароль' });
  }

  // Логин может быть и email, и телефоном
  const asEmail = v.validateEmail(identifier);
  const asPhone = v.validatePhone(identifier);
  const user = asEmail.ok ? db.findUserByEmail(asEmail.value)
             : asPhone.ok ? db.findUserByPhone(asPhone.value)
             : null;

  /* Постоянное время ответа.
     Если при несуществующем логине отвечать сразу, а при существующем —
     после проверки хеша, разница во времени выдаёт наличие аккаунта.
     Поэтому в «пустой» ветке всё равно считаем хеш-пустышку. */
  const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$' +
    crypto.randomBytes(16).toString('base64').replace(/=+$/, '') +
    '$' + crypto.randomBytes(32).toString('base64').replace(/=+$/, '');

  if (!user) {
    await argon2.verify(DUMMY_HASH, password).catch(() => false);
    logger.security('login.unknown_user', logger.ctx(req));
    return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Неверный логин или пароль' });
  }

  if (user.locked_until && user.locked_until > Date.now()) {
    const retryAfter = Math.ceil((user.locked_until - Date.now()) / 1000);
    logger.security('login.locked', logger.ctx(req, { userId: user.id }));
    return res.status(423).json({
      error: 'ACCOUNT_LOCKED',
      message: 'Аккаунт временно заблокирован из-за неудачных попыток входа',
      retryAfter
    });
  }

  if (user.status !== 'active') {
    logger.security('login.inactive', logger.ctx(req, { userId: user.id, status: user.status }));
    return res.status(403).json({ error: 'ACCOUNT_INACTIVE', message: 'Аккаунт недоступен' });
  }

  let valid = false;
  try {
    valid = await argon2.verify(user.password_hash, password);
  } catch (err) {
    logger.error('login.verify_error', logger.ctx(req, { message: err.message }));
  }

  if (!valid) {
    db.bumpFailedLogins(user.id);
    const failed = (user.failed_logins || 0) + 1;
    if (failed >= MAX_FAILED) {
      db.lockUser(user.id, Date.now() + LOCK_MS);
      logger.security('login.account_locked', logger.ctx(req, { userId: user.id, failed }));
    } else {
      logger.security('login.failed', logger.ctx(req, { userId: user.id, failed }));
    }
    alerts.noteFailedLogin();   // всплеск по платформе уйдёт в Telegram
    return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Неверный логин или пароль' });
  }

  db.resetFailedLogins(user.id);

  /* 2FA (ШАГ 10). Сессию НЕ создаём: пароль — только первый фактор.
     Выдаём короткоживущий подписанный tempToken, по нему завершится
     вход после ввода кода. */
  if (user.two_factor_enabled) {
    logger.info('login.2fa_required', logger.ctx(req, { userId: user.id }));
    return res.json({
      requires2FA: true,
      tempToken: twoFactor.issueTempToken(user.id)
    });
  }

  completeLogin(req, res, user, device.hash);
});

/* ══════════ ЗАВЕРШЕНИЕ ВХОДА ══════════
   Общая часть обычного входа и входа через 2FA. */
function completeLogin(req, res, user, fingerprintHash) {
  // Пересоздаём сессию — иначе возможна фиксация сессии:
  // атакующий заранее подсовывает жертве известный ему id.
  req.session.regenerate(err => {
    if (err) {
      logger.error('login.session_error', logger.ctx(req, { message: err.message }));
      return res.status(500).json({ error: 'INTERNAL' });
    }
    req.session.userId = user.id;
    // Сохраняем в сессии, чтобы игрок видел список входов в профиле
    const device = parseUserAgent(req.get('user-agent'));
    req.session.ua = device.ua.slice(0, 200);
    req.session.device = device.device;
    req.session.browser = device.browser;
    req.session.os = device.os;
    req.session.createdAt = Date.now();

    /* Отметки входа для детекта параллельных сессий (БЛОК 5).
       IP кладём хешем: сырой адрес в хранилище сессий — это PII,
       которую потом придётся объяснять регулятору. */
    req.session.loginAt = Date.now();
    req.session.ip = hashIp(clientIp(req));

    // Обновляем время последнего входа с этого устройства
    deviceGuard.noteLogin(fingerprintHash, user.id);

    req.session.save(() => {
      /* Детект параллельных сессий (ШАГ 12). Лимит настраиваемый;
         лишние закрываем, начиная с самых старых. */
      const maxSessions = Number(db.getSetting('max_sessions_per_user', '3')) || 3;
      let removed = 0;
      try {
        removed = db.trimUserSessions(user.id, maxSessions);
      } catch (e) { /* таблицы сессий может не быть в тестовом контуре */ }

      /* Устройство пишем в журнал: по нему игрок узнает свой вход
         в списке, а поддержка — разберёт спорную ситуацию. */
      logger.info('new_session', logger.ctx(req, {
        userId: user.id,
        sessionsTrimmed: removed,
        active: db.countUserSessions(user.id),
        device: device.device,
        browser: device.browser,
        os: device.os
      }));

      /* Отдельная запись session.created — по ней считаются входы за
         сутки (БЛОК 5). Отдельная, а не new_session: та пишется и при
         продлении, а нам нужен именно факт входа с паролем.
         В meta только первые 8 символов id сессии: полный id — это
         действующий ключ доступа, ему в журнале не место. */
      logger.security('session.created', logger.ctx(req, {
        userId: user.id,
        sessionRef: String(req.sessionID || '').slice(0, 8),
        device: device.device
      }));

      /* Больше трёх входов за сутки — либо переданный пароль, либо
         угнанный аккаунт. Не блокируем: у человека законно бывает
         телефон, ноутбук и рабочая машина. Пишем событие для админки. */
      const CONCURRENT_THRESHOLD = 3;
      let logins24h = 0;
      try { logins24h = db.countActiveSessions(user.id); } catch (e) { /* нет журнала */ }
      if (logins24h > CONCURRENT_THRESHOLD) {
        logger.security('session.concurrent_detected', logger.ctx(req, {
          userId: user.id,
          logins24h,
          threshold: CONCURRENT_THRESHOLD
        }));
      }

      res.json({
        ok: true,
        user: { id: user.id, currency: user.currency, balance: user.balance },
        sessionsClosed: removed
      });
    });
  });
}

/* ══════════ ВЫХОД ══════════ */
router.post('/logout', (req, res) => {
  const userId = req.session.userId;
  req.session.destroy(() => {
    res.clearCookie('fg_sid');
    logger.info('logout', { userId, ipHash: hashIp(clientIp(req)) });
    res.json({ ok: true });
  });
});

/* ══════════ ТЕКУЩИЙ ПОЛЬЗОВАТЕЛЬ ══════════ */
router.get('/me', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'UNAUTHENTICATED' });
  const user = db.findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });
  res.json({ user });
});

/* ══════════════════════════════════════════════════════════════════
   ПОДТВЕРЖДЕНИЕ EMAIL  (ШАГ 9)
   ══════════════════════════════════════════════════════════════════ */

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

/** Токен отдаём пользователю, в БД кладём только его SHA-256. */
function makeToken() {
  const raw = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return { raw, hash };
}

const hashToken = raw =>
  crypto.createHash('sha256').update(String(raw)).digest('hex');

async function issueVerificationEmail(userId, email) {
  const { raw, hash } = makeToken();
  db.createVerifyToken(userId, hash, Date.now() + VERIFY_TTL_MS);
  return mailer.sendEmailVerification(email, raw);
}

router.get('/verify-email', (req, res) => {
  const token = v.asString(req.query.token);
  if (!token) return res.redirect('/pages/verify-result.html?status=invalid');

  const record = db.findVerifyToken(hashToken(token));
  const invalid = !record || record.verified_at || record.expires_at < Date.now();

  if (invalid) {
    logger.security('email.verify_failed', logger.ctx(req, {}));
    return res.redirect('/pages/verify-result.html?status=invalid');
  }

  db.markVerifiedTx(record.id, record.user_id);
  logger.info('email.verified', logger.ctx(req, { userId: record.user_id }));
  return res.redirect('/pages/verify-result.html?status=ok');
});

/* Не чаще одного письма в 5 минут на адрес: иначе форму превращают
   в бесплатный рассыльщик по чужим ящикам. */
const resendLimit = rateLimit({
  name: 'resend_verification', max: 3, windowMs: 60 * 60 * 1000, lockMs: 15 * 60 * 1000,
  keyFn: req => String((req.body && req.body.email) || '').slice(0, 100).toLowerCase()
});

router.post('/resend-verification', resendLimit, async (req, res) => {
  const email = v.validateEmail((req.body || {}).email);

  /* Ответ одинаков всегда — иначе форма превращается в проверку,
     зарегистрирован ли адрес. */
  const generic = {
    ok: true,
    message: 'Если адрес зарегистрирован и не подтверждён, письмо отправлено'
  };
  if (!email.ok) return res.json(generic);

  const user = db.findUserByEmail(email.value);
  if (!user || user.email_verified) return res.json(generic);

  const lastSent = db.lastVerifySentAt(user.id);
  if (lastSent && Date.now() - lastSent < 5 * 60 * 1000) {
    logger.info('email.resend_throttled', logger.ctx(req, { userId: user.id }));
    return res.json(generic);
  }

  await issueVerificationEmail(user.id, user.email);
  logger.info('email.verification_resent', logger.ctx(req, { userId: user.id }));
  res.json(generic);
});

/* ══════════════════════════════════════════════════════════════════
   ВОССТАНОВЛЕНИЕ ПАРОЛЯ  (ШАГ 8)
   ══════════════════════════════════════════════════════════════════ */

const forgotLimit = rateLimit({
  name: 'forgot_password', max: 5, windowMs: 60 * 60 * 1000, lockMs: 30 * 60 * 1000,
  keyFn: req => String((req.body && req.body.email) || '').slice(0, 100).toLowerCase()
});

router.post('/forgot-password', forgotLimit, async (req, res) => {
  const email = v.validateEmail((req.body || {}).email);

  /* Ответ ВСЕГДА одинаковый, независимо от наличия аккаунта.
     Разные ответы превратили бы форму в перечислитель пользователей. */
  const generic = {
    ok: true,
    message: 'Если аккаунт с таким адресом существует, письмо отправлено'
  };
  if (!email.ok) return res.json(generic);

  const user = db.findUserByEmail(email.value);
  if (!user) {
    logger.security('password.reset_unknown_email', logger.ctx(req, {}));
    return res.json(generic);
  }

  const { raw, hash } = makeToken();
  db.createResetToken(user.id, hash, Date.now() + RESET_TTL_MS);
  await mailer.sendPasswordReset(user.email, raw);

  logger.security('password.reset_requested', logger.ctx(req, { userId: user.id }));
  res.json(generic);
});

router.post('/reset-password', async (req, res) => {
  const body = req.body || {};
  const token = v.asString(body.token);
  if (!token) return res.status(400).json({ error: 'BAD_TOKEN', message: 'Некорректная ссылка' });

  const record = db.findResetToken(hashToken(token));
  if (!record || record.used || record.expires_at < Date.now()) {
    logger.security('password.reset_invalid_token', logger.ctx(req, {}));
    return res.status(400).json({
      error: 'BAD_TOKEN',
      message: 'Ссылка недействительна или устарела. Запросите новую.'
    });
  }

  const user = db.findUserFull(record.user_id);
  if (!user) return res.status(400).json({ error: 'BAD_TOKEN' });

  const password = v.validatePassword(body.newPassword, {
    email: user.email, phone: user.phone
  });
  if (!password.ok) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', errors: { newPassword: password.msg } });
  }

  const passwordHash = await argon2.hash(password.value, ARGON_OPTIONS);
  db.applyPasswordResetTx(record.id, user.id, passwordHash);

  /* Все сессии пользователя гасим: если пароль меняют из-за угона,
     активная сессия злоумышленника должна умереть вместе с ним. */
  let closed = 0;
  try { closed = db.trimUserSessions(user.id, 0); } catch (e) { /* нет таблицы */ }

  logger.security('password.reset_completed', logger.ctx(req, {
    userId: user.id, sessionsClosed: closed
  }));

  res.json({ ok: true, message: 'Пароль изменён. Войдите с новым паролем.', sessionsClosed: closed });
});

/* ══════════════════════════════════════════════════════════════════
   ДВУХФАКТОРНАЯ АУТЕНТИФИКАЦИЯ  (ШАГ 10)
   ══════════════════════════════════════════════════════════════════ */

function requireSession(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Требуется вход' });
  }
  next();
}

router.post('/2fa/setup', requireSession, async (req, res) => {
  const user = db.findUserFull(req.session.userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });
  if (user.two_factor_enabled) {
    return res.status(400).json({ error: 'ALREADY_ENABLED', message: '2FA уже включена' });
  }

  const secret = twoFactor.generateSecret();
  const uri = twoFactor.buildUri(secret, user.email);

  /* Секрет пока держим в сессии, а не в БД: пользователь ещё не
     доказал, что действительно завёл его в приложении. Запись в
     users происходит только в /2fa/enable. */
  req.session.pending2fa = twoFactor.encryptSecret(secret);

  const qrDataUrl = await qrcode.toDataURL(uri, {
    margin: 1, width: 240,
    color: { dark: '#0d0508', light: '#ffffff' }
  });

  res.set('Cache-Control', 'no-store');
  res.json({
    qr: qrDataUrl,
    secret,              // ручной ввод, если камера недоступна
    issuer: 'FLIXGAME',
    account: user.email
  });
});

router.post('/2fa/enable', requireSession, (req, res) => {
  const user = db.findUserFull(req.session.userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });

  const encrypted = req.session.pending2fa;
  if (!encrypted) {
    return res.status(400).json({ error: 'NO_PENDING_SETUP', message: 'Сначала запросите QR-код' });
  }

  const secret = twoFactor.decryptSecret(encrypted);
  if (!secret || !twoFactor.verifyCode(secret, (req.body || {}).code)) {
    logger.security('2fa.enable_failed', logger.ctx(req, { userId: user.id }));
    return res.status(400).json({ error: 'BAD_CODE', message: 'Неверный код' });
  }

  db.set2fa(user.id, encrypted, true);
  delete req.session.pending2fa;

  logger.security('2fa.enabled', logger.ctx(req, { userId: user.id }));
  res.json({ ok: true, message: 'Двухфакторная аутентификация включена' });
});

router.post('/2fa/disable', requireSession, async (req, res) => {
  const body = req.body || {};
  const user = db.findUserFull(req.session.userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });
  if (!user.two_factor_enabled) {
    return res.status(400).json({ error: 'NOT_ENABLED', message: '2FA не включена' });
  }

  /* Отключение требует и пароль, и код: одной открытой вкладки
     не хватит, чтобы снять защиту. */
  const password = v.asString(body.password);
  if (!password) {
    return res.status(400).json({ error: 'PASSWORD_REQUIRED', message: 'Введите пароль' });
  }

  let valid = false;
  try { valid = await argon2.verify(user.password_hash, password); } catch (e) { valid = false; }
  if (!valid) {
    logger.security('2fa.disable_bad_password', logger.ctx(req, { userId: user.id }));
    return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Неверный пароль' });
  }

  const secret = twoFactor.decryptSecret(user.two_factor_secret);
  if (!twoFactor.verifyCode(secret, body.code)) {
    logger.security('2fa.disable_bad_code', logger.ctx(req, { userId: user.id }));
    return res.status(400).json({ error: 'BAD_CODE', message: 'Неверный код' });
  }

  db.set2fa(user.id, null, false);
  logger.security('2fa.disabled', logger.ctx(req, { userId: user.id }));
  res.json({ ok: true, message: 'Двухфакторная аутентификация отключена' });
});

/* Завершение входа: пароль уже проверен, остался код */
const verify2faLimit = rateLimit({
  name: '2fa_verify', max: 6, windowMs: 5 * 60 * 1000, lockMs: 15 * 60 * 1000
});

router.post('/2fa/verify', verify2faLimit, (req, res) => {
  const body = req.body || {};
  const check = twoFactor.verifyTempToken(body.tempToken);
  if (!check.ok) {
    logger.security('2fa.temp_token_rejected', logger.ctx(req, { reason: check.reason }));
    return res.status(401).json({
      error: 'BAD_TEMP_TOKEN',
      message: 'Сессия входа истекла. Войдите заново.'
    });
  }

  const user = db.findUserFull(check.userId);
  if (!user || !user.two_factor_enabled) {
    return res.status(401).json({ error: 'INVALID_STATE' });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ error: 'ACCOUNT_INACTIVE', message: 'Аккаунт недоступен' });
  }

  const secret = twoFactor.decryptSecret(user.two_factor_secret);
  if (!twoFactor.verifyCode(secret, body.code)) {
    logger.security('2fa.verify_failed', logger.ctx(req, { userId: user.id }));
    return res.status(401).json({ error: 'BAD_CODE', message: 'Неверный код' });
  }

  logger.info('2fa.verify_ok', logger.ctx(req, { userId: user.id }));
  completeLogin(req, res, user);
});

module.exports = router;
