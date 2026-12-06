/* ══════════════════════════════════════════════════════════════════
   ADMIN API  (ШАГ 15)
   ──────────────────────────────────────────────────────────────────
   Роль проверяется на КАЖДОМ запросе чтением из БД, а не из сессии
   (см. middleware/requireRole.js): снятие прав должно действовать
   немедленно, а не после истечения чужой сессии.

   Каждое действие, меняющее данные, попадает в audit_log вместе с id
   администратора. Для игорного оператора это не пожелание, а условие
   разбора спорной ситуации.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const db = require('../db');
const v = require('../security/validators');
const { requireRole } = require('../middleware/requireRole');
const { logger } = require('../security/logger');
// Тот же расчёт призов, что видит игрок на странице турниров
const { withPrizes } = require('../lib/prizes');

const router = express.Router();

// Ниже этой строки всё доступно только администраторам
router.use(requireRole('admin'));

/* Ответы админки не кэшируются никогда: это персональные данные
   игроков и финансовые сведения. */
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/** Пишет действие администратора в журнал. */
function audit(req, event, meta) {
  logger.security('admin.' + event, logger.ctx(req, { adminId: req.user.id, ...meta }));
}

const intParam = (raw, fallback, min, max) => {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};

const parseDate = raw => {
  const str = v.asString(raw);
  if (!str) return null;
  const ts = Date.parse(str);
  return Number.isFinite(ts) ? ts : null;
};

/* Белый список типов бонусов. Свободная строка здесь означала бы,
   что опечатка оператора создаёт бонус, который витрина не покажет. */
const BONUS_TYPES = ['welcome', 'deposit', 'cashback', 'freebet', 'freespins', 'promo'];

/* ══════════════════════════════════════════════
   ДАШБОРД
   ══════════════════════════════════════════════ */
router.get('/stats', (req, res) => {
  const stats = db.adminStats();
  res.json({
    ...stats,
    // Дублируем денежные величины в основных единицах для интерфейса
    formatted: {
      todayDeposits: (stats.todayDeposits / 100).toFixed(2),
      todayWithdrawals: (stats.todayWithdrawals / 100).toFixed(2),
      todayBets: (stats.todayBets / 100).toFixed(2),
      todayGGR: (stats.todayGGR / 100).toFixed(2)
    },
    ggrSeries: db.ggrSeries(7)
  });
});

/* ══════════════════════════════════════════════
   ПОЛЬЗОВАТЕЛИ
   ══════════════════════════════════════════════ */
router.get('/users', (req, res) => {
  const page = intParam(req.query.page, 1, 1, 100000);
  const limit = intParam(req.query.limit, 20, 1, 100);

  const result = db.adminListUsers({
    search: v.asString(req.query.search),
    status: v.asString(req.query.status),
    limit,
    offset: (page - 1) * limit
  });

  res.json({
    users: result.users.map(u => ({
      ...u,
      balanceFormatted: (u.balance / 100).toFixed(2),
      totalDeposited: u.totalDeposited || 0,
      depositedFormatted: ((u.totalDeposited || 0) / 100).toFixed(2),
      createdAt: new Date(u.created_at).toISOString(),
      lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString() : null
    })),
    total: result.total,
    page,
    limit: result.limit,
    pages: Math.max(1, Math.ceil(result.total / result.limit))
  });
});

router.get('/users/:id', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const user = db.adminGetUser(id);
  if (!user) return res.status(404).json({ error: 'NOT_FOUND' });

  const totals = db.userTotals(id);

  /* GGR игрока считаем как ставки минус выплаченные выигрыши.
     Это оценка «сверху»: она не учитывает бонусные средства и
     незавершённые раунды, поэтому в интерфейсе помечена как грубая. */
  const playerGgr = totals.totalBets - totals.totalWins;

  res.json({
    user: { ...user, balanceFormatted: (user.balance / 100).toFixed(2) },
    limits: db.getLimits(id) || null,
    bets: db.listBets(id, { limit: 10 }).bets,
    transactions: db.listTransactions(id, { limit: 10 }).transactions,
    kyc: db.latestKyc(id) || null,
    /* Входов за сутки, а не живых сессий: пять входов подряд с
       разных мест — признак переданного пароля, даже если куки
       к этому моменту уже протухли. (БЛОК 5) */
    activeSessions: db.countActiveSessions(id),
    sessions: db.countUserSessions(id),

    // Последние входы с разбором устройства (ЗАДАЧА 1)
    lastSessions: db.userDeviceHistory(id, 5),

    // Финансовые итоги за всю историю (ЗАДАЧА 2)
    totalDeposited: totals.totalDeposited,
    totalWithdrawn: totals.totalWithdrawn,
    totalBets: totals.totalBets,
    totalWins: totals.totalWins,
    playerGgr,
    totalsFormatted: {
      deposited: (totals.totalDeposited / 100).toFixed(2),
      withdrawn: (totals.totalWithdrawn / 100).toFixed(2),
      bets: (totals.totalBets / 100).toFixed(2),
      ggr: (playerGgr / 100).toFixed(2)
    }
  });
});

router.post('/users/:id/block', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const reason = v.asString((req.body || {}).reason);

  if (!reason || reason.trim().length < 3) {
    return res.status(400).json({ error: 'REASON_REQUIRED', message: 'Укажите причину блокировки' });
  }
  const user = db.adminGetUser(id);
  if (!user) return res.status(404).json({ error: 'NOT_FOUND' });

  // Администратор не должен заблокировать сам себя и остаться без доступа
  if (id === req.user.id) {
    return res.status(400).json({ error: 'SELF_BLOCK', message: 'Нельзя заблокировать свой аккаунт' });
  }

  db.setUserStatus(id, 'blocked', reason.trim().slice(0, 300));
  // Гасим все сессии: иначе заблокированный доигрывает текущую
  let closed = 0;
  try { closed = db.trimUserSessions(id, 0); } catch (e) { /* нет таблицы */ }

  audit(req, 'user_blocked', { targetUserId: id, sessionsClosed: closed });
  res.json({ ok: true, sessionsClosed: closed });
});

router.post('/users/:id/unblock', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  if (!db.adminGetUser(id)) return res.status(404).json({ error: 'NOT_FOUND' });

  db.setUserStatus(id, 'active', null);
  audit(req, 'user_unblocked', { targetUserId: id });
  res.json({ ok: true });
});

router.post('/users/:id/adjust-balance', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const body = req.body || {};
  const user = db.adminGetUser(id);
  if (!user) return res.status(404).json({ error: 'NOT_FOUND' });

  const reason = v.asString(body.reason);
  if (!reason || reason.trim().length < 3) {
    return res.status(400).json({ error: 'REASON_REQUIRED', message: 'Укажите причину корректировки' });
  }

  /* Знак разбираем отдельно от суммы: parseAmountToMinor намеренно
     не принимает отрицательные значения, чтобы «-100» не проскочило
     туда, где ждут положительную сумму. */
  const raw = String(body.amount == null ? '' : body.amount).trim();
  const negative = raw.startsWith('-');
  const magnitude = v.parseAmountToMinor(raw.replace(/^[+-]/, ''), user.currency);

  if (magnitude === null || magnitude === 0) {
    return res.status(400).json({ error: 'BAD_AMOUNT', message: 'Некорректная сумма' });
  }
  const delta = negative ? -magnitude : magnitude;

  try {
    const txId = db.adjustBalanceTx(id, delta, user.currency, reason.trim(), req.user.id);
    audit(req, 'balance_adjusted', { targetUserId: id, deltaMinor: delta, txId });
    res.json({
      ok: true, transactionId: txId,
      balance: db.adminGetUser(id).balance
    });
  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') {
      return res.status(400).json({ error: 'INSUFFICIENT_FUNDS', message: 'Недостаточно средств на счёте игрока' });
    }
    logger.error('admin.adjust_failed', logger.ctx(req, { message: err.message }));
    res.status(500).json({ error: 'INTERNAL' });
  }
});

router.put('/users/:id/kyc', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const body = req.body || {};
  const status = v.asString(body.status);

  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'BAD_STATUS', message: 'Статус: approved или rejected' });
  }
  if (status === 'rejected' && !v.asString(body.reason)) {
    return res.status(400).json({ error: 'REASON_REQUIRED', message: 'Укажите причину отказа' });
  }

  const submission = db.latestPendingKyc(id);
  if (!submission) {
    return res.status(404).json({ error: 'NO_PENDING_SUBMISSION', message: 'Нет документа на проверке' });
  }

  db.reviewKycTx(submission.id, id, status, v.asString(body.reason), req.user.id);
  audit(req, 'kyc_reviewed', { targetUserId: id, submissionId: submission.id, status });
  res.json({ ok: true });
});

router.get('/kyc', (req, res) => {
  res.json({
    submissions: db.adminListKyc({
      status: v.asString(req.query.status) || 'pending',
      limit: intParam(req.query.limit, 20, 1, 100),
      offset: (intParam(req.query.page, 1, 1, 100000) - 1) * intParam(req.query.limit, 20, 1, 100)
    })
  });
});

/* ══════════════════════════════════════════════
   ТРАНЗАКЦИИ
   ══════════════════════════════════════════════ */
const TX_TYPES = ['deposit', 'withdrawal', 'bet', 'win', 'bonus', 'adjustment'];
const TX_STATUSES = ['pending', 'completed', 'rejected', 'hold'];

router.get('/transactions', (req, res) => {
  const page = intParam(req.query.page, 1, 1, 100000);
  const limit = intParam(req.query.limit, 20, 1, 100);
  const type = TX_TYPES.includes(req.query.type) ? req.query.type : null;
  const status = TX_STATUSES.includes(req.query.status) ? req.query.status : null;

  const result = db.adminListTransactions({
    type, status,
    from: parseDate(req.query.from),
    to: parseDate(req.query.to),
    limit,
    offset: (page - 1) * limit
  });

  res.json({
    transactions: result.transactions.map(t => ({
      ...t,
      amountFormatted: (t.amount / 100).toFixed(2),
      createdAt: new Date(t.created_at).toISOString()
    })),
    total: result.total, page, limit: result.limit,
    pages: Math.max(1, Math.ceil(result.total / result.limit))
  });
});

router.put('/transactions/:id/approve', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  try {
    const tx = db.approveTransactionTx(id, req.user.id);
    audit(req, 'transaction_approved', { txId: id, type: tx.type, amountMinor: tx.amount });
    res.json({ ok: true });
  } catch (err) {
    const code = err.code === 'NOT_FOUND' ? 404 : 400;
    res.status(code).json({ error: err.code || 'FAILED' });
  }
});

router.put('/transactions/:id/reject', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const reason = v.asString((req.body || {}).reason);
  if (!reason || reason.trim().length < 3) {
    return res.status(400).json({ error: 'REASON_REQUIRED', message: 'Укажите причину отклонения' });
  }
  try {
    const tx = db.rejectWithdrawalTx(id, reason.trim(), req.user.id);
    audit(req, 'transaction_rejected', { txId: id, type: tx.type, refunded: tx.type === 'withdrawal' });
    res.json({ ok: true, refunded: tx.type === 'withdrawal' });
  } catch (err) {
    const code = err.code === 'NOT_FOUND' ? 404 : 400;
    res.status(code).json({ error: err.code || 'FAILED' });
  }
});

/* ══════════════════════════════════════════════
   ЖУРНАЛ АУДИТА
   ══════════════════════════════════════════════ */
router.get('/audit-log', (req, res) => {
  const page = intParam(req.query.page, 1, 1, 100000);
  const limit = intParam(req.query.limit, 50, 1, 200);

  const result = db.adminListAudit({
    action: v.asString(req.query.action),
    from: parseDate(req.query.from),
    to: parseDate(req.query.to),
    limit,
    offset: (page - 1) * limit
  });

  res.json({
    entries: result.entries.map(e => ({
      id: e.id,
      time: new Date(e.ts).toISOString(),
      level: e.level,
      event: e.event,
      userId: e.user_id,
      ipHash: e.ip_hash ? e.ip_hash.slice(0, 12) : null,
      meta: e.meta ? JSON.parse(e.meta) : null
    })),
    events: result.events,
    total: result.total, page, limit: result.limit,
    pages: Math.max(1, Math.ceil(result.total / result.limit))
  });
});

/* ══════════════════════════════════════════════
   НАСТРОЙКИ
   ══════════════════════════════════════════════ */
router.get('/settings', (req, res) => {
  res.json({ settings: db.allSettings() });
});

/* Ключи — белый список. Иначе через настройки можно записать
   что угодно и куда угодно. */
const SETTING_KEYS = new Set([
  'site_name', 'maintenance_mode', 'min_deposit_minor', 'max_deposit_minor',
  'min_withdrawal_minor', 'withdrawal_requires_kyc', 'registration_open',
  'email_verification_required', 'max_sessions_per_user'
]);

router.put('/settings', (req, res) => {
  const body = req.body || {};
  const key = v.asString(body.key);
  const value = body.value == null ? '' : String(body.value);

  if (!key || !SETTING_KEYS.has(key)) {
    return res.status(400).json({ error: 'UNKNOWN_KEY', message: 'Неизвестный параметр' });
  }
  if (value.length > 500) {
    return res.status(400).json({ error: 'VALUE_TOO_LONG' });
  }

  const previous = db.getSetting(key);
  db.setSetting(key, value, req.user.id);
  audit(req, 'setting_changed', { key, from: previous, to: value });
  res.json({ ok: true, key, value });
});

/* ══════════════════════════════════════════════
   БОНУСЫ
   ══════════════════════════════════════════════ */
function parseBonus(body) {
  const name = v.asString(body.name);
  const type = v.asString(body.type);
  if (!name || name.trim().length < 2) return { ok: false, msg: 'Укажите название' };
  if (!type || !BONUS_TYPES.includes(type)) {
    return { ok: false, msg: 'Неизвестный тип бонуса' };
  }

  const wagering = Math.max(parseInt(body.wagering, 10) || 0, 0);
  if (wagering > 99) return { ok: false, msg: 'Вейджер не может быть выше x99' };

  const validFrom = parseDate(body.validFrom);
  const validTo = parseDate(body.validTo) || parseDate(body.expiresAt);
  if (validFrom && validTo && validTo <= validFrom) {
    return { ok: false, msg: 'Окончание должно быть позже начала' };
  }

  return {
    ok: true,
    value: {
      name: name.trim().slice(0, 120),
      type,
      amount: Math.max(parseInt(body.amount, 10) || 0, 0),
      wagering,
      maxWin: Math.max(parseInt(body.maxWin, 10) || 0, 0),
      minDeposit: Math.max(parseInt(body.minDeposit, 10) || 0, 0),
      promoCode: v.asString(body.promoCode) ? v.asString(body.promoCode).trim().slice(0, 40) : null,
      validFrom,
      expiresAt: validTo,
      active: body.active !== false
    }
  };
}

/** Наружу отдаём status, а не флаг active: в интерфейсе это бейдж. */
function bonusView(row) {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    amount: row.amount,
    amountFormatted: (row.amount / 100).toFixed(2),
    wagering: row.wagering,
    maxWin: row.max_win || 0,
    maxWinFormatted: ((row.max_win || 0) / 100).toFixed(2),
    minDeposit: row.min_deposit,
    promoCode: row.promo_code,
    status: row.active ? 'active' : 'inactive',
    validFrom: row.valid_from,
    validTo: row.expires_at,
    claimedCount: row.claimed_count || 0,
    createdAt: row.created_at
  };
}

router.get('/bonuses', (req, res) => {
  res.json({ bonuses: db.adminListBonuses().map(bonusView) });
});

router.post('/bonuses', (req, res) => {
  const parsed = parseBonus(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: 'VALIDATION_FAILED', message: parsed.msg });
  const id = db.createBonus(parsed.value);
  db.setBonusExtra(id, parsed.value.maxWin, parsed.value.validFrom);
  audit(req, 'bonus_created', { bonusId: id, name: parsed.value.name, type: parsed.value.type });
  res.status(201).json({ ok: true, id });
});

/* Правка ограничена названием, вейджером и статусом. Сумму и тип
   уже выданного бонуса менять нельзя: у игроков на руках обязательства,
   рассчитанные по старым числам. */
router.put('/bonuses/:id', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const current = db.getBonus(id);
  if (!current) return res.status(404).json({ error: 'NOT_FOUND' });

  const body = req.body || {};
  const name = v.asString(body.name);
  if (!name || name.trim().length < 2) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Укажите название' });
  }
  const wagering = Math.max(parseInt(body.wagering, 10) || 0, 0);
  if (wagering > 99) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Вейджер не может быть выше x99' });
  }
  const status = v.asString(body.status) || 'active';
  if (!['active', 'inactive'].includes(status)) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Неизвестный статус' });
  }

  db.editBonus(id, name.trim().slice(0, 120), wagering, status === 'active');
  audit(req, 'bonus_updated', { bonusId: id, wagering, status });
  res.json({ ok: true });
});

/* Деактивация, а не удаление: выданные бонусы ссылаются на запись,
   и физическое удаление оборвало бы игрокам историю. */
router.delete('/bonuses/:id', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  if (!db.getBonus(id)) return res.status(404).json({ error: 'NOT_FOUND' });
  db.deactivateBonus(id);
  audit(req, 'bonus_deactivated', { bonusId: id });
  res.json({ ok: true });
});

/* ══════════════════════════════════════════════
   ТУРНИРЫ
   ══════════════════════════════════════════════ */
function parseTournament(body) {
  const name = v.asString(body.name);
  if (!name || name.trim().length < 2) return { ok: false, msg: 'Укажите название' };

  const startAt = parseDate(body.startsAt) || parseDate(body.startAt);
  const endAt = parseDate(body.endsAt) || parseDate(body.endAt);
  if (!startAt || !endAt) return { ok: false, msg: 'Укажите даты начала и окончания' };
  if (endAt <= startAt) return { ok: false, msg: 'Окончание должно быть позже начала' };

  /* Типы игр приходят массивом или строкой через запятую; храним
     строкой, потому что фильтровать по ним пока негде. */
  const rawTypes = Array.isArray(body.gameTypes)
    ? body.gameTypes.map(t => v.asString(t)).filter(Boolean)
    : String(v.asString(body.gameTypes) || '').split(',');
  const gameTypes = rawTypes
    .map(t => t.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24))
    .filter(Boolean).slice(0, 10).join(',');

  return {
    ok: true,
    value: {
      name: name.trim().slice(0, 120),
      prizePool: Math.max(parseInt(body.prizePool, 10) || 0, 0),
      currency: v.validateCurrency(body.currency).ok ? String(body.currency).toUpperCase() : 'RUB',
      startAt, endAt,
      gameTypes: gameTypes || null,
      status: db.TOURNAMENT_STATUSES.includes(v.asString(body.status))
        ? v.asString(body.status) : 'draft'
    }
  };
}

function tournamentView(row) {
  return {
    id: row.id,
    name: row.name,
    prizePool: row.prize_pool,
    prizePoolFormatted: (row.prize_pool / 100).toFixed(2),
    currency: row.currency,
    startsAt: row.start_at,
    endsAt: row.end_at,
    status: row.status || (row.active ? 'active' : 'finished'),
    gameTypes: row.game_types ? row.game_types.split(',') : [],
    playersCount: row.players_count || 0,
    createdAt: row.created_at
  };
}

router.get('/tournaments', (req, res) => {
  res.json({ tournaments: db.adminListTournaments().map(tournamentView) });
});

/* Новый турнир создаётся черновиком: пока оператор не нажал
   «Запустить», игроки его не видят и очки не начисляются. */
router.post('/tournaments', (req, res) => {
  const parsed = parseTournament(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: 'VALIDATION_FAILED', message: parsed.msg });

  const value = parsed.value;
  const id = db.createTournament(Object.assign({}, value, { active: value.status === 'active' }));
  db.setTournamentStatus(id, value.status);
  if (value.gameTypes) db.setTournamentGameTypes(id, value.gameTypes);

  audit(req, 'tournament_created', { tournamentId: id, name: value.name, status: value.status });
  res.status(201).json({ ok: true, id });
});

router.put('/tournaments/:id', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const current = db.getTournament(id);
  if (!current) return res.status(404).json({ error: 'NOT_FOUND' });
  const parsed = parseTournament(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: 'VALIDATION_FAILED', message: parsed.msg });

  const keepActive = (current.status || (current.active ? 'active' : 'finished')) === 'active';
  db.updateTournament(id, Object.assign({}, parsed.value, { active: keepActive }));
  if (parsed.value.gameTypes) db.setTournamentGameTypes(id, parsed.value.gameTypes);
  audit(req, 'tournament_updated', { tournamentId: id });
  res.json({ ok: true });
});

/* Переходы жёстко ограничены: draft → active → finished. Вернуть
   завершённый турнир в игру нельзя — призы по нему уже посчитаны. */
const STATUS_FLOW = { draft: ['active'], active: ['finished'], finished: [] };

router.put('/tournaments/:id/status', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const current = db.getTournament(id);
  if (!current) return res.status(404).json({ error: 'NOT_FOUND' });

  const next = v.asString((req.body || {}).status);
  if (!db.TOURNAMENT_STATUSES.includes(next)) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Неизвестный статус' });
  }

  const from = current.status || (current.active ? 'active' : 'finished');
  if (from === next) return res.json({ ok: true, status: next, unchanged: true });
  if (!STATUS_FLOW[from] || !STATUS_FLOW[from].includes(next)) {
    return res.status(409).json({
      error: 'INVALID_TRANSITION',
      message: 'Из состояния «' + from + '» нельзя перейти в «' + next + '»'
    });
  }

  db.setTournamentStatus(id, next);
  audit(req, 'tournament_status', { tournamentId: id, from, to: next });
  res.json({ ok: true, status: next });
});

router.get('/tournaments/:id/leaderboard', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const tournament = db.getTournament(id);
  if (!tournament) return res.status(404).json({ error: 'NOT_FOUND' });
  const limit = intParam(req.query.limit, 20, 1, 100);
  res.json({
    tournament: tournamentView(Object.assign({}, tournament,
      { players_count: db.participantCount(id) })),
    leaderboard: withPrizes(db.tournamentLeaderboard(id, limit), tournament)
  });
});

router.get('/leaderboard/:tournamentId', (req, res) => {
  const id = intParam(req.params.tournamentId, 0, 1, Number.MAX_SAFE_INTEGER);
  const tournament = db.getTournament(id);
  if (!tournament) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({
    tournament,
    leaderboard: db.leaderboard(id, intParam(req.query.limit, 50, 1, 100))
  });
});

/* ══════════════════════════════════════════════
   УСТРОЙСТВА  (БЛОК 1)
   ══════════════════════════════════════════════ */

/** Хеш отпечатка — 64 hex. Всё остальное отвергаем до обращения к БД. */
function parseHash(raw) {
  const value = v.asString(raw);
  if (!value) return null;
  const clean = value.trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(clean) ? clean : null;
}

router.get('/devices', (req, res) => {
  const page = intParam(req.query.page, 1, 1, 100000);
  const limit = intParam(req.query.limit, 20, 1, 100);

  const result = db.listDevices({
    filter: v.asString(req.query.filter),
    limit,
    offset: (page - 1) * limit
  });

  res.json({
    devices: result.devices.map(d => ({
      hash: d.fingerprint_hash,
      short: d.fingerprint_hash.slice(0, 8),
      accounts: d.accounts,
      banned: d.banned > 0,
      // Подозрительным считаем больше двух аккаунтов с одной машины
      suspicious: d.accounts > 2,
      firstSeen: new Date(d.firstSeen).toISOString(),
      lastSeen: new Date(d.lastSeen).toISOString()
    })),
    total: result.total,
    page,
    limit: result.limit,
    pages: Math.max(1, Math.ceil(result.total / result.limit))
  });
});

router.get('/devices/:hash/accounts', (req, res) => {
  const hash = parseHash(req.params.hash);
  if (!hash) return res.status(400).json({ error: 'BAD_HASH' });

  const ban = db.isDeviceBanned(hash);
  res.json({
    hash,
    short: hash.slice(0, 8),
    banned: Boolean(ban),
    ban: ban ? { reason: ban.reason, bannedAt: new Date(ban.banned_at).toISOString() } : null,
    accounts: db.deviceAccounts(hash).map(a => ({
      userId: a.user_id,
      email: a.email,
      username: a.username,
      status: a.status,
      balance: a.balance,
      balanceFormatted: (a.balance / 100).toFixed(2),
      currency: a.currency,
      registeredAt: new Date(a.created_at).toISOString(),
      firstSeen: new Date(a.first_seen).toISOString(),
      lastSeen: new Date(a.last_seen).toISOString()
    }))
  });
});

router.post('/devices/:hash/ban', (req, res) => {
  const hash = parseHash(req.params.hash);
  if (!hash) return res.status(400).json({ error: 'BAD_HASH' });

  const reason = v.asString((req.body || {}).reason);
  if (!reason || reason.trim().length < 3) {
    return res.status(400).json({ error: 'REASON_REQUIRED', message: 'Укажите причину' });
  }

  db.banDevice(hash, reason.trim().slice(0, 300), req.user.id);
  audit(req, 'device_banned', {
    device: hash.slice(0, 12),
    accounts: db.accountsOnDevice(hash)
  });

  res.json({ ok: true, accounts: db.accountsOnDevice(hash) });
});

router.delete('/devices/:hash/ban', (req, res) => {
  const hash = parseHash(req.params.hash);
  if (!hash) return res.status(400).json({ error: 'BAD_HASH' });

  if (!db.unbanDevice(hash)) {
    return res.status(404).json({ error: 'NOT_BANNED' });
  }
  audit(req, 'device_unbanned', { device: hash.slice(0, 12) });
  res.json({ ok: true });
});

/* ══════════════════════════════════════════════
   БЕЗОПАСНОСТЬ
   ══════════════════════════════════════════════ */

router.get('/security-stats', (req, res) => {
  const stats = db.securityStats();
  res.json({
    ...stats,
    // Игроков с более чем тремя входами за сутки (БЛОК 5)
    concurrentSessions: db.concurrentSessionUsers(3),
    sinceIso: new Date(stats.since).toISOString()
  });
});

router.get('/security-events', (req, res) => {
  res.json({
    events: db.suspiciousEvents({
      days: intParam(req.query.days, 7, 1, 90),
      limit: intParam(req.query.limit, 50, 1, 200)
    }).map(e => ({
      id: e.id,
      time: new Date(e.ts).toISOString(),
      event: e.event,
      userId: e.user_id,
      email: e.email,
      username: e.username,
      status: e.status,
      ipHash: e.ip_hash ? e.ip_hash.slice(0, 12) : null,
      meta: e.meta
    }))
  });
});

router.get('/banned-devices', (req, res) => {
  res.json({
    devices: db.bannedDevices(intParam(req.query.limit, 50, 1, 200)).map(d => ({
      hash: d.fingerprint_hash,
      short: d.fingerprint_hash.slice(0, 8),
      reason: d.reason,
      bannedAt: new Date(d.banned_at).toISOString(),
      bannedBy: d.bannedByEmail || (d.banned_by ? '#' + d.banned_by : 'система'),
      accounts: d.accounts
    }))
  });
});

/* ══════════════════════════════════════════════
   ПОДДЕРЖКА  (БЛОК 3)
   ══════════════════════════════════════════════ */
router.get('/support-stats', (req, res) => {
  res.json(db.supportStats(intParam(req.query.days, 30, 1, 365)));
});

/* ══════════════════════════════════════════════
   ПРОМОКОДЫ  (БЛОК 2)
   ══════════════════════════════════════════════ */
const PROMO_TYPES = ['bonus_money', 'freespins', 'cashback_pct'];

/* Код нормализуем к верхнему регистру и разрешаем только буквы,
   цифры, дефис и подчёркивание: код попадает в ссылки и в поиск,
   пробелы и кириллица там оборачиваются в мучения для поддержки. */
function normalizePromoCode(raw) {
  const str = v.asString(raw);
  if (!str) return null;
  const code = str.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (code.length < 4 || code.length > 24) return null;
  return code;
}

function promoView(row) {
  return {
    id: row.id,
    code: row.code,
    type: row.type,
    value: row.value,
    // Проценты и копейки — разные величины, форматируем по типу
    valueFormatted: row.type === 'cashback_pct'
      ? row.value + '%'
      : (row.value / 100).toFixed(2),
    maxUses: row.max_uses,
    usedCount: row.used_count,
    validUntil: row.valid_until,
    status: row.status,
    createdAt: row.created_at
  };
}

router.get('/promo', (req, res) => {
  res.json({ promo: db.listPromoCodes().map(promoView) });
});

router.post('/promo', (req, res) => {
  const body = req.body || {};

  const code = normalizePromoCode(body.code);
  if (!code) {
    return res.status(400).json({
      error: 'VALIDATION_FAILED',
      message: 'Код: 4–24 символа, латиница, цифры, дефис или подчёркивание'
    });
  }

  const type = v.asString(body.type);
  if (!PROMO_TYPES.includes(type)) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Неизвестный тип промокода' });
  }

  const value = parseInt(body.value, 10);
  if (!Number.isFinite(value) || value <= 0) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Укажите значение больше нуля' });
  }
  // Кешбек — доля, а не сумма: сотня процентов и выше лишена смысла
  if (type === 'cashback_pct' && value > 100) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Процент не может быть больше 100' });
  }
  if (type !== 'cashback_pct' && value > 100000000) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Слишком крупный номинал' });
  }

  const maxUses = intParam(body.maxUses, 1, 1, 1000000);
  const validUntil = parseDate(body.validUntil);
  if (validUntil && validUntil <= Date.now()) {
    return res.status(400).json({ error: 'VALIDATION_FAILED', message: 'Срок действия уже истёк' });
  }

  if (db.findPromoCode(code)) {
    return res.status(409).json({ error: 'DUPLICATE', message: 'Такой код уже существует' });
  }

  const id = db.createPromoCode({ code, type, value, maxUses, validUntil, createdBy: req.user.id });
  audit(req, 'promo_created', { promoId: id, code, type, value, maxUses });
  res.status(201).json({ ok: true, id, code });
});

router.delete('/promo/:id', (req, res) => {
  const id = intParam(req.params.id, 0, 1, Number.MAX_SAFE_INTEGER);
  const promo = db.getPromoCode(id);
  if (!promo) return res.status(404).json({ error: 'NOT_FOUND' });
  db.deactivatePromoCode(id);
  audit(req, 'promo_deactivated', { promoId: id, code: promo.code });
  res.json({ ok: true });
});

module.exports = router;
