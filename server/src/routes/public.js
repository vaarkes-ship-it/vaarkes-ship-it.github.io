/* ══════════════════════════════════════════════════════════════════
   ОТКРЫТЫЕ ДАННЫЕ  (для ШАГОВ 20, 21)
   ──────────────────────────────────────────────────────────────────
   Турниры и витрина бонусов видны без входа: это маркетинг, а не
   персональные данные. Всё, что относится к конкретному игроку,
   требует авторизации и живёт в других роутерах.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/requireRole');
const { rateLimit } = require('../security/rateLimit');
const { logger } = require('../security/logger');
const v = require('../security/validators');
const gamesLib = require('../lib/games');

const router = express.Router();

function publicTournament(t) {
  if (!t) return null;
  return {
    id: t.id,
    name: t.name,
    prizePool: t.prize_pool,
    prizePoolFormatted: (t.prize_pool / 100).toFixed(0),
    currency: t.currency,
    startAt: new Date(t.start_at).toISOString(),
    endAt: new Date(t.end_at).toISOString(),
    // Отдаём остаток в миллисекундах: клиенту не нужно доверять
    // своим часам, чтобы правильно показать таймер
    endsInMs: Math.max(0, t.end_at - Date.now())
  };
}


/* Распределение призов топ-3 от фонда. Считаем на сервере: захардкоженные
   в разметке суммы разойдутся с фондом при первом же его изменении.
   Доли лежат в lib/prizes.js — тот же расчёт использует админка. */
const { withPrizes } = require('../lib/prizes');

/** Текущий турнир — источник для таймера вместо хардкода на клиенте. */
router.get('/tournaments/current', (req, res) => {
  const current = db.currentTournament();
  res.json({
    tournament: publicTournament(current),
    leaderboard: current ? withPrizes(db.leaderboard(current.id, 10), current) : [],
    upcoming: db.upcomingTournaments().map(publicTournament)
  });
});

router.get('/tournaments/:id/leaderboard', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: 'BAD_ID' });

  const tournament = db.getTournament(id);
  if (!tournament) return res.status(404).json({ error: 'NOT_FOUND' });

  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);
  res.json({
    tournament: publicTournament(tournament),
    leaderboard: withPrizes(db.leaderboard(id, limit), tournament)
  });
});

/** Витрина активных акций. */
router.get('/bonuses', (req, res) => {
  res.json({
    bonuses: db.activeBonuses().map(b => ({
      id: b.id,
      name: b.name,
      type: b.type,
      amount: b.amount,
      wagering: b.wagering,
      minDeposit: b.min_deposit,
      minDepositFormatted: (b.min_deposit / 100).toFixed(0),
      expiresAt: b.expires_at ? new Date(b.expires_at).toISOString() : null
    }))
  });
});

/** Бонусы конкретного игрока с прогрессом отыгрыша. */
router.get('/user/bonuses', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    bonuses: db.userBonuses(req.user.id).map(b => ({
      id: b.id,
      name: b.name,
      type: b.type,
      amount: b.amount,
      amountFormatted: (b.amount / 100).toFixed(2),
      wagered: b.wagered,
      required: b.required,
      progress: b.required > 0
        ? Math.min(100, Math.round((b.wagered / b.required) * 100))
        : 0,
      status: b.status,
      grantedAt: new Date(b.granted_at).toISOString(),
      expiresAt: b.expires_at ? new Date(b.expires_at).toISOString() : null
    }))
  });
});


/* ══════════════════════════════════════════════
   ПРЕДСТОЯЩИЕ ТУРНИРЫ
   ══════════════════════════════════════════════ */
router.get('/tournaments/upcoming', (req, res) => {
  res.json({ tournaments: db.upcomingTournaments().map(publicTournament) });
});

/* Псевдоним под фронтенд: /tournaments/leaderboard/:id.
   Конфликта с /tournaments/:id/leaderboard нет — у путей разный
   порядок сегментов, и Express различает их однозначно. */
router.get('/tournaments/leaderboard/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: 'BAD_ID' });

  const tournament = db.getTournament(id);
  if (!tournament) return res.status(404).json({ error: 'NOT_FOUND' });

  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);
  res.json({
    tournament: publicTournament(tournament),
    leaderboard: withPrizes(db.leaderboard(id, limit), tournament)
  });
});

/* ══════════════════════════════════════════════
   УЧАСТИЕ В ТУРНИРЕ
   ══════════════════════════════════════════════ */
router.post('/tournaments/:id/join', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id < 1) return res.status(400).json({ error: 'BAD_ID' });

  const tournament = db.getTournament(id);
  if (!tournament || !tournament.active) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Турнир не найден' });
  }

  const now = Date.now();
  if (now < tournament.start_at) {
    return res.status(400).json({
      error: 'NOT_STARTED',
      message: 'Турнир ещё не начался'
    });
  }
  if (now >= tournament.end_at) {
    return res.status(400).json({
      error: 'FINISHED',
      message: 'Турнир уже завершён'
    });
  }

  const result = db.joinTournament(id, req.user.id);
  logger.info('tournament.join', logger.ctx(req, {
    tournamentId: id, already: result.already
  }));

  res.json({
    ok: true,
    already: result.already,
    message: result.already
      ? 'Вы уже участвуете — играйте в слоты, очки начисляются автоматически'
      : 'Вы в турнире. Очки начисляются за ставки в слотах',
    participants: db.participantCount(id)
  });
});

/* ══════════════════════════════════════════════
   БОНУСЫ ИГРОКА
   ══════════════════════════════════════════════ */

/** Псевдоним /user/bonuses под фронтенд страницы бонусов. */
router.get('/bonuses/active', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ bonuses: db.userBonuses(req.user.id).map(publicUserBonus) });
});

function publicUserBonus(b) {
  return {
    id: b.id,
    name: b.name,
    type: b.type,
    amount: b.amount,
    amountFormatted: (b.amount / 100).toFixed(2),
    wagered: b.wagered,
    required: b.required,
    wageredFormatted: (b.wagered / 100).toFixed(2),
    requiredFormatted: (b.required / 100).toFixed(2),
    progress: b.required > 0
      ? Math.min(100, Math.round((b.wagered / b.required) * 100))
      : 0,
    status: b.status,
    grantedAt: new Date(b.granted_at).toISOString(),
    expiresAt: b.expires_at ? new Date(b.expires_at).toISOString() : null
  };
}

/* ══════════════════════════════════════════════
   ПРОМОКОД И АКТИВАЦИЯ
   ══════════════════════════════════════════════ */

/* Отдельный лимит: перебор промокодов — это перебор, и без
   ограничения словарь из тысячи слов прогоняется за минуту. */
const promoLimit = rateLimit({
  name: 'promo', max: 10, windowMs: 10 * 60 * 1000, lockMs: 15 * 60 * 1000
});

router.post('/bonuses/promo', requireAuth, promoLimit, (req, res) => {
  const raw = v.asString((req.body || {}).code);
  const code = raw ? raw.trim().toUpperCase() : '';

  if (!code || !/^[A-Z0-9_-]{3,40}$/.test(code)) {
    return res.status(400).json({
      error: 'BAD_CODE',
      message: 'Промокод: от 3 до 40 символов, буквы, цифры и знаки _ -'
    });
  }

  const bonus = db.findBonusByPromo(code);

  /* Ответ одинаков и для несуществующего кода, и для истёкшего:
     разные сообщения превратили бы форму в способ выяснить,
     какие коды вообще существуют. */
  if (!bonus) {
    logger.info('bonus.promo_miss', logger.ctx(req, { length: code.length }));
    return res.status(404).json({
      error: 'PROMO_NOT_FOUND',
      message: 'Промокод не найден или уже недействителен'
    });
  }

  try {
    const grantedId = db.grantBonusTx(req.user.id, bonus);
    logger.info('bonus.promo_applied', logger.ctx(req, {
      bonusId: bonus.id, grantedId
    }));
    return res.status(201).json({
      ok: true,
      bonus: { name: bonus.name, type: bonus.type,
               amountFormatted: (bonus.amount / 100).toFixed(2),
               wagering: bonus.wagering },
      message: 'Промокод применён'
    });
  } catch (err) {
    if (err.code === 'ALREADY_GRANTED') {
      return res.status(409).json({
        error: 'ALREADY_GRANTED',
        message: 'Этот бонус у вас уже есть'
      });
    }
    logger.error('bonus.promo_failed', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL' });
  }
});

router.post('/bonuses/activate', requireAuth, promoLimit, (req, res) => {
  const bonusId = parseInt((req.body || {}).bonusId, 10);
  if (!Number.isFinite(bonusId) || bonusId < 1) {
    return res.status(400).json({ error: 'BAD_ID', message: 'Некорректная акция' });
  }

  const bonus = db.findActiveBonus(bonusId);
  if (!bonus) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Акция недоступна' });
  }
  if (bonus.expires_at && bonus.expires_at < Date.now()) {
    return res.status(410).json({ error: 'EXPIRED', message: 'Срок акции истёк' });
  }

  try {
    const grantedId = db.grantBonusTx(req.user.id, bonus);
    logger.info('bonus.activated', logger.ctx(req, { bonusId, grantedId }));
    return res.status(201).json({ ok: true, message: 'Бонус активирован' });
  } catch (err) {
    if (err.code === 'ALREADY_GRANTED') {
      return res.status(409).json({
        error: 'ALREADY_GRANTED',
        message: 'Этот бонус у вас уже есть'
      });
    }
    logger.error('bonus.activate_failed', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL' });
  }
});

/* ══════════════════════════════════════════════
   КАТАЛОГ ИГР  (БЛОК 6)
   ══════════════════════════════════════════════ */
router.get('/games', (req, res) => {
  const category = v.asString(req.query.category);
  const games = gamesLib.listGames(category);

  /* Кэш на пять минут: список статический, и гонять его без кэша
     на каждый заход — лишний трафик без единой выгоды. */
  res.set('Cache-Control', 'public, max-age=300');
  res.json({
    games: games.map(g => ({
      slug: g.slug,
      name: g.name,
      category: g.category,
      hasDemo: g.hasDemo,
      thumbnail: g.thumbnail,
      rtp: g.rtp
    })),
    categories: gamesLib.CATEGORIES,
    total: games.length
  });
});

module.exports = router;
