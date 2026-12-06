/* ══════════════════════════════════════════════════════════════════
   ПРОФИЛЬ ПОЛЬЗОВАТЕЛЯ  (ШАГ 5)
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const db = require('../db');
const v = require('../security/validators');
const { requireAuth } = require('../middleware/requireRole');
const { logger } = require('../security/logger');
const vip = require('../lib/vip');
const { makeReferralCode } = require('../migrations');

/* Та же доля, что начисляется в payments.js. Показываем её игроку,
   чтобы обещание на странице и фактическая выплата не разошлись. */
const REFERRAL_PCT = 5;

const router = express.Router();

/**
 * Уровень игрока по обороту.
 *
 * Пороги и названия берём из lib/vip.js, а не держим свои. Раньше
 * здесь был отдельный список (Новичок / Бронза / …) со своими
 * порогами, и после появления VIP-системы страница профиля
 * показывала два разных уровня рядом: «Бронза, 20% до Серебра» в
 * шапке и «Серебро» в VIP-блоке. Для игрока это выглядит как ошибка
 * в его пользу или против — в зависимости от того, какой блок он
 * прочитал первым.
 *
 * Форма ответа сохранена ({name, progress, next}): её ждёт вёрстка
 * шапки профиля.
 */
function levelFor(turnover) {
  const current = vip.levelForWagered(turnover);
  const next = vip.nextLevel(current.level);
  return {
    name: current.name,
    progress: vip.progressToNext(turnover),
    next: next ? next.name : null
  };
}

/* ══════════ ПРОФИЛЬ ══════════ */
router.get('/user/profile', requireAuth, (req, res) => {
  const user = db.findUserFull(req.session.userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });

  /* Оборот берём из users.total_wagered — того же поля, что читает
     VIP-блок. Пересчёт по таблице bets дал бы почти то же число, но
     «почти» здесь недопустимо: два места показывают один уровень. */
  const turnover = Math.max(Number(user.total_wagered) || 0, 0);
  res.set('Cache-Control', 'no-store');

  /* Отдаём поля поимённо, а не весь объект строки: при добавлении
     колонки в users (например, ещё одного секрета) она иначе
     автоматически уедет клиенту. */
  res.json({
    id: user.id,
    username: String(user.email || '').split('@')[0],
    email: user.email,
    phone: user.phone,
    currency: user.currency,
    balance: user.balance,
    balanceFormatted: (user.balance / 100).toFixed(2),
    level: levelFor(turnover),
    kycStatus: user.kyc_status,
    twoFactorEnabled: !!user.two_factor_enabled,
    emailVerified: !!user.email_verified,
    role: user.role,
    createdAt: new Date(user.created_at).toISOString()
  });
});

router.put('/user/profile', requireAuth, (req, res) => {
  const body = req.body || {};
  const userId = req.session.userId;
  const patch = {};
  const errors = {};

  if (body.phone !== undefined) {
    const phone = v.validatePhone(body.phone);
    if (phone.ok) patch.phone = phone.value; else errors.phone = phone.msg;
  }

  if (body.currency !== undefined) {
    const currency = v.validateCurrency(body.currency);
    if (!currency.ok) {
      errors.currency = currency.msg;
    } else {
      /* Валюту нельзя менять с ненулевым балансом: конвертации в
         системе нет, и смена превратила бы 100 рублей в 100 долларов. */
      const user = db.findUserById(userId);
      if (user.balance !== 0 && user.currency !== currency.value) {
        errors.currency = 'Смена валюты возможна только при нулевом балансе';
      } else {
        patch.currency = currency.value;
      }
    }
  }

  if (body.username !== undefined) {
    const username = v.validateUsername(body.username);
    if (username.ok) patch.username = username.value; else errors.username = username.msg;
  }

  if (Object.keys(errors).length) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', errors });
  }
  if (!Object.keys(patch).length) {
    return res.status(400).json({ error: 'NOTHING_TO_UPDATE', message: 'Нет полей для обновления' });
  }

  db.updateProfile(userId, patch);
  logger.info('profile.updated', logger.ctx(req, { fields: Object.keys(patch) }));
  res.json({ ok: true, updated: Object.keys(patch) });
});

/* ══════════ СЕССИИ ══════════
   Список берётся из таблицы sessions, которую ведёт SqliteStore.
   Показываем, откуда и когда вход, чтобы игрок заметил чужой. */
router.get('/user/sessions', requireAuth, (req, res) => {
  const sessions = db.listUserSessions(req.session.userId);
  res.set('Cache-Control', 'no-store');
  res.json({
    sessions: sessions.map(s => ({
      id: s.sid,
      current: s.sid === req.sessionID,
      userAgent: s.userAgent || null,
      createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : null,
      expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null
    }))
  });
});

router.delete('/user/sessions/:sessionId', requireAuth, (req, res) => {
  const target = String(req.params.sessionId || '');
  if (!target || target.length > 128) {
    return res.status(400).json({ error: 'BAD_SESSION_ID' });
  }
  if (target === req.sessionID) {
    return res.status(400).json({
      error: 'CANNOT_DELETE_CURRENT',
      message: 'Текущую сессию завершите через выход из аккаунта'
    });
  }

  // Удаляем только свои сессии — иначе можно выкинуть чужого игрока
  const removed = db.deleteUserSession(req.session.userId, target);
  if (!removed) return res.status(404).json({ error: 'SESSION_NOT_FOUND' });

  logger.security('session.revoked', logger.ctx(req, {}));
  res.json({ ok: true });
});

/* ══════════════════════════════════════════════
   VIP-СТАТУС  (БЛОК 3)
   ══════════════════════════════════════════════ */
router.get('/user/vip', requireAuth, (req, res) => {
  const row = db.vipRow(req.session.userId);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });

  res.set('Cache-Control', 'no-store');
  res.json({
    ...vip.vipSummary(row),
    currency: row.currency,
    // Все уровни целиком: витрине нужно показать лестницу, а не только текущую ступень
    levels: vip.VIP_LEVELS.map(l => ({
      level: l.level, name: l.name, icon: l.icon,
      minWagered: l.minWagered,
      minWageredFormatted: (l.minWagered / 100).toFixed(0),
      cashbackPct: l.cashbackPct
    })),
    history: db.cashbackHistory(req.session.userId).map(p => ({
      id: p.id,
      amountMinor: p.amount,
      amount: (p.amount / 100).toFixed(2),
      paidAt: new Date(p.paid_at).toISOString()
    }))
  });
});

/* ══════════════════════════════════════════════
   РЕФЕРАЛЬНАЯ ПРОГРАММА  (БЛОК 4)
   ══════════════════════════════════════════════ */
router.get('/user/referral', requireAuth, (req, res) => {
  const userId = req.session.userId;
  let row = db.referralRow(userId);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });

  /* Код мог не достаться аккаунту, заведённому до этой миграции или
     через админку. Выдаём при первом обращении, а не молчим: без
     кода страница рефералов бессмысленна. */
  if (!row.referral_code) {
    for (let attempt = 0; attempt < 5 && !row.referral_code; attempt++) {
      try {
        db.setReferralCode(userId, makeReferralCode(userId));
        row = db.referralRow(userId);
      } catch (err) {
        // UNIQUE-коллизия — пробуем ещё раз с другой случайной частью
      }
    }
    if (!row.referral_code) {
      logger.error('referral.code_failed', logger.ctx(req, {}));
      return res.status(500).json({ error: 'INTERNAL' });
    }
  }

  const referrals = db.listReferrals(userId);
  const earnings = db.referralEarnings(userId);

  /* Ссылку собираем из настроенного адреса площадки, а не из
     заголовка Host: подставленный Host увёл бы рефералов на чужой
     домен, а игрок бы этого не заметил. */
  const base = (process.env.PUBLIC_URL || 'https://flixgame.com').replace(/\/+$/, '');

  res.set('Cache-Control', 'no-store');
  res.json({
    code: row.referral_code,
    link: base + '/?ref=' + encodeURIComponent(row.referral_code),
    percent: REFERRAL_PCT,
    referrals: referrals.map(r => ({
      userId: r.id,
      username: r.username,
      joinedAt: new Date(r.created_at).toISOString(),
      deposited: r.deposited,
      depositedFormatted: (r.deposited / 100).toFixed(2),
      // Выплата привязана к первому депозиту — по нему и статус
      firstDeposit: Boolean(r.first_deposit_at)
    })),
    total: referrals.length,
    active: referrals.filter(r => r.first_deposit_at).length,
    earnings: earnings.total,
    earningsFormatted: (earnings.total / 100).toFixed(2),
    payouts: earnings.count
  });
});

module.exports = router;
