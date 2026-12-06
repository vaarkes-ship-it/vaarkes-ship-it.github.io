/* ══════════════════════════════════════════════════════════════════
   СТАВКИ И ЛИМИТЫ  (пункты 10, 11)
   ──────────────────────────────────────────────────────────────────
   Здесь ограничение ставок становится настоящим: клиент может
   отправить любую сумму через curl, и единственное, что её
   останавливает, — проверки ниже.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const db = require('../db');
const v = require('../security/validators');
const { betLimit, searchLimit } = require('../security/rateLimit');
const { logger } = require('../security/logger');
const { requireAuth, requireVerifiedEmail } = require('../middleware/requireRole');
const antiFraud = require('../security/antiFraud');
const alerts = require('../security/alerts');
const vip = require('../lib/vip');

const router = express.Router();

/* ══════════════════════════════════════════════
   ОБОРОТ, VIP И КЕШБЕК  (БЛОК 3)
   ══════════════════════════════════════════════ */

/**
 * Учитывает ставку в обороте, пересчитывает уровень и копит кешбек.
 *
 * Кешбек начисляем от суммы ставки в момент её размещения, а не от
 * итогового проигрыша: результат раунда приходит позже отдельным
 * вызовом settle, и половина ставок в этой схеме вообще не завершается.
 * Ставка — это уже отданные деньги; если раунд окажется выигрышным,
 * выигрыш придёт сверху и кешбек останется небольшой переплатой.
 * Величина переплаты ограничена процентом уровня.
 */
function applyWagering(req, userId, amountMinor) {
  const before = db.vipRow(userId);
  const previousLevel = before ? before.vip_level : 0;

  db.addWagered(userId, amountMinor);

  const after = db.vipRow(userId);
  const level = vip.levelForWagered(after.total_wagered);

  if (level.level !== previousLevel) {
    db.setVipLevel(userId, level.level);
    logger.info('vip.level_changed', logger.ctx(req, {
      from: previousLevel, to: level.level, totalWageredMinor: after.total_wagered
    }));
  }

  /* Процент берём по НОВОМУ уровню: игрок, перешагнувший порог
     этой же ставкой, справедливо получает повышенную ставку сразу. */
  const cashback = vip.cashbackFor(level.level, amountMinor);
  if (cashback > 0) db.addCashbackPending(userId, cashback);

  return { level: level.level, name: level.name, levelUp: level.level > previousLevel };
}

/* ══════════ РАЗМЕЩЕНИЕ СТАВКИ ══════════ */
router.post('/bets', requireAuth, requireVerifiedEmail, betLimit, (req, res) => {
  const body = req.body || {};
  const userId = req.session.userId;

  const user = db.findUserById(userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });

  // Название игры — из белого списка БД, не из тела запроса напрямую
  const game = v.asString(body.game);
  if (!game || game.length > 64) {
    return res.status(400).json({ error: 'BAD_GAME', message: 'Некорректная игра' });
  }

  /* Валюта берётся из АККАУНТА, а не из запроса.
     Иначе игрок пришлёт currency:'USD' для рублёвого счёта и
     получит лимиты чужой валюты. */
  const currency = user.currency;

  const limits = db.getLimits(userId);
  const spent = db.spentToday(userId);

  const check = v.validateBet({
    amount: body.amount,
    currency,
    userLimits: limits,
    spentToday: spent
  });

  if (!check.ok) {
    logger.info('bet.rejected', logger.ctx(req, { code: check.code, game }));
    return res.status(400).json({ error: check.code, message: check.msg });
  }

  try {
    // Транзакция: списание и запись ставки — атомарно
    const betId = db.placeBetTx(userId, game, check.amount, currency);

    /* Антифрод НЕ блокирует ставку: ложное срабатывание, останавливающее
       честного игрока, обходится дороже пропущенного флага. Помечаем
       ставку и пишем событие — дальше разбирается человек. */
    const fraud = antiFraud.checkBet(userId, check.amount);
    if (fraud.flagged) {
      db.flagBet(betId);
      logger.security('fraud_flag', logger.ctx(req, {
        kind: 'bet', betId, reason: fraud.reason, ...fraud.details
      }));
      alerts.sendAlert('fraud', {
        userId, reason: fraud.reason,
        amount: (check.amount / 100).toFixed(2), currency
      });
    }

    const vipState = applyWagering(req, userId, check.amount);

    logger.info('bet.placed', logger.ctx(req, {
      betId, game, amountMinor: check.amount, currency, flagged: fraud.flagged
    }));
    return res.status(201).json({
      ok: true, betId, flagged: fraud.flagged,
      vip: { level: vipState.level, name: vipState.name, levelUp: vipState.levelUp }
    });

  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') {
      logger.info('bet.insufficient_funds', logger.ctx(req, { game }));
      return res.status(400).json({ error: 'INSUFFICIENT_FUNDS', message: 'Недостаточно средств' });
    }
    logger.error('bet.error', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL' });
  }
});

/* ══════════ ИСТОРИЯ СТАВОК  (ШАГ 6) ══════════ */
router.get('/bets', requireAuth, (req, res) => {
  // Клиент нумерует страницы с единицы, БД работает со смещением
  const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);

  const result = db.listBets(req.session.userId, {
    limit,
    offset: (pageNum - 1) * limit,
    game: req.query.game
  });

  res.set('Cache-Control', 'no-store');   // история — приватные данные
  res.json({
    // Суммы отдаём и в минорных единицах, и готовой строкой:
    // клиент не должен угадывать, где копейки, а где рубли.
    bets: result.bets.map(b => ({
      id: b.id,
      game: b.game,
      amountMinor: b.amount,
      amount: (b.amount / 100).toFixed(2),
      winMinor: b.win || 0,
      win: ((b.win || 0) / 100).toFixed(2),
      currency: b.currency,
      status: b.status,
      created_at: new Date(b.created_at).toISOString(),
      settledAt: b.settled_at ? new Date(b.settled_at).toISOString() : null
    })),
    total: result.total,
    page: pageNum,
    limit: result.limit,
    pages: Math.max(1, Math.ceil(result.total / result.limit)),
    games: db.betGames(req.session.userId)   // для выпадающего фильтра
  });
});

/* ══════════ ЛИМИТЫ ИГРОКА ══════════ */

router.get('/limits', requireAuth, (req, res) => {
  const limits = db.getLimits(req.session.userId);
  res.json({
    limits: limits || null,
    platformRules: v.BET_RULES
  });
});

const RAISE_DELAY_MS = 24 * 60 * 60 * 1000;

router.post('/limits', requireAuth, (req, res) => {
  const userId = req.session.userId;
  const incoming = v.normalizeLimits(req.body || {});
  const current = db.getLimits(userId);

  /* Ключевое правило ответственной игры:
     СНИЖЕНИЕ лимита действует немедленно, ПОВЫШЕНИЕ — через 24 часа.
     Иначе лимит бесполезен: в момент срыва игрок просто поднимет его. */
  if (current) {
    const raisesBet = incoming.maxBet > current.max_bet;
    const raisesDaily = incoming.dailyLoss > current.daily_loss;

    if (raisesBet || raisesDaily) {
      const effectiveAt = Date.now() + RAISE_DELAY_MS;
      db.setPendingRaise(userId, incoming, effectiveAt);
      logger.info('limits.raise_pending', logger.ctx(req, { effectiveAt }));

      // Снижения из того же запроса применяем сразу
      db.saveLimits(userId, {
        currency: incoming.currency,
        maxBet: Math.min(incoming.maxBet || current.max_bet, current.max_bet || incoming.maxBet),
        dailyLoss: Math.min(incoming.dailyLoss || current.daily_loss, current.daily_loss || incoming.dailyLoss),
        sessionMinutes: incoming.sessionMinutes
      });

      return res.json({
        ok: true,
        pending: true,
        effectiveAt,
        message: 'Повышение лимита вступит в силу через 24 часа'
      });
    }
  }

  db.saveLimits(userId, incoming);
  logger.info('limits.updated', logger.ctx(req, {
    maxBet: incoming.maxBet, dailyLoss: incoming.dailyLoss
  }));
  res.json({ ok: true, limits: incoming });
});

/* ══════════ ПОИСК ИГР (пункт 11) ══════════ */
router.get('/games/search', searchLimit, (req, res) => {
  const check = v.validateSearch(req.query.q);

  if (!check.ok) {
    if (check.suspicious) {
      // Попытка инъекции — событие для мониторинга, а не рядовая ошибка
      logger.security('search.injection_attempt', logger.ctx(req, {
        length: String(req.query.q || '').length
      }));
    }
    return res.status(400).json({ error: 'BAD_QUERY', message: check.msg });
  }

  if (check.empty) return res.json({ games: [] });

  // Параметризованный запрос + белый список сортировки — см. db.searchGames
  const games = db.searchGames(check.value, {
    sortBy: req.query.sort,
    sortDir: req.query.dir,
    limit: req.query.limit
  });

  res.json({ games, query: check.value });
});

module.exports = router;
