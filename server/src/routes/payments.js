/* ══════════════════════════════════════════════════════════════════
   ПЛАТЕЖИ  (ШАГ 7)
   ──────────────────────────────────────────────────────────────────
   ⚠️  Это ЗАГЛУШКА платёжного контура, а не боевая интеграция.
   Пополнение зачисляется сразу, без обращения к провайдеру и без
   проверки, что деньги действительно пришли. Перед продакшеном
   сюда должен встать реальный провайдер с вебхуками — см. TODO ниже.

   Что здесь уже сделано правильно и переживёт интеграцию:
     • суммы только в минорных единицах;
     • баланс меняется исключительно вместе с записью в transactions;
     • ключ идемпотентности против двойного начисления;
     • вывод списывает деньги сразу, заявка висит в pending.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const crypto = require('crypto');

const db = require('../db');
const v = require('../security/validators');
const { requireAuth, requireVerifiedEmail } = require('../middleware/requireRole');
const { rateLimit, hashIp, clientIp } = require('../security/rateLimit');
const deviceGuard = require('../lib/deviceGuard');
const { logger } = require('../security/logger');
const antiFraud = require('../security/antiFraud');
const alerts = require('../security/alerts');

const router = express.Router();

/* Способы оплаты — белый список. Произвольная строка из запроса
   уехала бы в БД и потом в интерфейс администратора. */
const METHODS = new Set(['card', 'usdt', 'btc', 'eth', 'qiwi', 'yoomoney', 'sbp']);

/* Отыгрыш бонуса по промокоду. Без него бонусные деньги выводятся
   сразу же, и промокод превращается в бесплатную раздачу. */
const PROMO_WAGERING = Number(process.env.PROMO_WAGERING || 20);

/* Отдельный лимит: перебор сумм и методов — типичная разведка
   перед атакой на платёжный контур. */
const paymentLimit = rateLimit({
  name: 'payment', max: 20, windowMs: 10 * 60 * 1000, lockMs: 10 * 60 * 1000
});

function parseMethod(raw) {
  const value = v.asString(raw);
  if (!value || !METHODS.has(value)) return null;
  return value;
}

/* ══════════════════════════════════════════════
   РЕФЕРАЛЬНОЕ ВОЗНАГРАЖДЕНИЕ  (БЛОК 4)
   ══════════════════════════════════════════════ */

/** Доля от первого депозита приглашённого, уходящая пригласившему. */
const REFERRAL_PCT = 5;

/**
 * Начисляет рефереру процент с первого депозита приглашённого.
 * Ошибка начисления не должна ронять сам депозит: деньги игрока
 * уже приняты, и откатывать их из-за неудавшегося бонуса нельзя.
 */
function payReferrerOnFirstDeposit(req, referee, amountMinor, bonusRisk) {
  if (!referee.referred_by) return;

  /* Когда депозит помечен как бонусхантинг, реферальную выплату
     не делаем: пара «пригласил сам себя со второго аккаунта» —
     самая частая схема накрутки рефералов. */
  if (bonusRisk && !bonusRisk.allowed) {
    logger.security('referral.skipped', logger.ctx(req, {
      refereeId: referee.id, reason: bonusRisk.reason
    }));
    return;
  }

  const reward = Math.floor((amountMinor * REFERRAL_PCT) / 100);
  if (reward <= 0) return;

  try {
    const result = db.payReferralTx(referee.referred_by, referee.id, reward, 'first_deposit');
    if (result.ok) {
      logger.info('referral.paid', logger.ctx(req, {
        referrerId: referee.referred_by, refereeId: referee.id, amountMinor: reward
      }));
    }
  } catch (err) {
    logger.error('referral.error', logger.ctx(req, { message: err.message }));
  }
}

/* ══════════════════════════════════════════════
   ПОПОЛНЕНИЕ
   ══════════════════════════════════════════════ */
router.post('/deposit', requireAuth, requireVerifiedEmail, paymentLimit, (req, res) => {
  const body = req.body || {};
  const user = req.user;

  const method = parseMethod(body.method);
  if (!method) {
    return res.status(400).json({ error: 'BAD_METHOD', message: 'Способ оплаты не поддерживается' });
  }

  /* Валюта — из аккаунта, а не из запроса: иначе игрок пришлёт
     currency:'USD' на рублёвый счёт и получит чужие лимиты. */
  const currency = user.currency;
  const amount = v.parseAmountToMinor(body.amount, currency);

  if (amount === null || amount <= 0) {
    return res.status(400).json({ error: 'BAD_AMOUNT', message: 'Некорректная сумма' });
  }

  const min = Number(db.getSetting('min_deposit_minor', '10000'));
  const max = Number(db.getSetting('max_deposit_minor', '50000000'));

  if (amount < min) {
    return res.status(400).json({
      error: 'BELOW_MIN',
      message: `Минимальная сумма пополнения — ${(min / 100).toFixed(2)} ${currency}`
    });
  }
  if (amount > max) {
    return res.status(400).json({
      error: 'ABOVE_MAX',
      message: `Максимальная сумма пополнения — ${(max / 100).toFixed(2)} ${currency}`
    });
  }

  /* Ключ идемпотентности. Клиент может прислать свой; если не прислал,
     генерируем сами — тогда защиты от повтора нет, и это осознанно:
     без ключа мы не отличаем повтор от второго честного пополнения. */
  const clientRef = v.asString(body.reference);
  const reference = clientRef && /^[A-Za-z0-9_-]{8,64}$/.test(clientRef)
    ? `user${user.id}:${clientRef}`
    : `auto:${crypto.randomUUID()}`;

  /* Первый депозит — момент, когда выдают приветственный бонус,
     и ровно тот, ради которого заводят лишние аккаунты. Проверяем
     только его: на десятом пополнении смысла в проверке нет. */
  const full = db.findUserFull(user.id);
  const isFirstDeposit = !full.first_deposit_at;
  let bonusRisk = null;

  if (isFirstDeposit) {
    const fingerprint = deviceGuard.parseFingerprint(body.deviceFingerprint);
    const ipHash = hashIp(clientIp(req));
    bonusRisk = antiFraud.checkBonusHunting(user.id, fingerprint, ipHash, 'deposit');

    if (!bonusRisk.allowed) {
      /* Отказываем только по прямому совпадению устройства.
         Деньги при этом НЕ отвергаем — отказ касается бонуса,
         а не пополнения счёта: не принять депозит игрока
         из-за подозрения было бы хуже любой потери на бонусе. */
      logger.security('fraud_flag', logger.ctx(req, {
        kind: 'bonus_hunting', reason: bonusRisk.reason, ...bonusRisk.details
      }));
    } else if (bonusRisk.risk !== 'low') {
      logger.security('fraud_flag', logger.ctx(req, {
        kind: 'bonus_risk', reason: bonusRisk.reason,
        risk: bonusRisk.risk, ...bonusRisk.details
      }));
    }
  }

  try {
    const result = db.depositTx(user.id, amount, currency, method, reference);

    if (result.duplicate) {
      logger.info('deposit.duplicate', logger.ctx(req, { txId: result.txId }));
      return res.json({ ok: true, duplicate: true, transactionId: result.txId,
                        balance: db.findUserById(user.id).balance });
    }

    if (isFirstDeposit) {
      db.markFirstDeposit(user.id, Date.now());

      /* Фиксируем заявку на бонус вместе с устройством и IP —
         именно по этой записи ловится второй аккаунт с той же машины. */
      const fingerprint = deviceGuard.parseFingerprint(body.deviceFingerprint);
      if (bonusRisk && bonusRisk.allowed) {
        db.recordBonusClaim(user.id, 'deposit', fingerprint, hashIp(clientIp(req)));
        db.setBonusFingerprint(user.id, fingerprint);
      }

      payReferrerOnFirstDeposit(req, full, amount, bonusRisk);
    }

    const balance = db.findUserById(user.id).balance;
    logger.info('deposit.completed', logger.ctx(req, {
      txId: result.txId, amountMinor: amount, method, currency
    }));

    return res.status(201).json({
      ok: true,
      transactionId: result.txId,
      amount: (amount / 100).toFixed(2),
      balance,
      balanceFormatted: (balance / 100).toFixed(2),
      // Честно говорим клиенту, что провайдера в контуре нет
      simulated: true
    });

  } catch (err) {
    logger.error('deposit.error', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL', message: 'Не удалось выполнить пополнение' });
  }
});

/* ══════════════════════════════════════════════
   ВЫВОД
   ══════════════════════════════════════════════ */
router.post('/withdraw', requireAuth, requireVerifiedEmail, paymentLimit, (req, res) => {
  const body = req.body || {};
  const user = req.user;

  const method = parseMethod(body.method);
  if (!method) {
    return res.status(400).json({ error: 'BAD_METHOD', message: 'Способ вывода не поддерживается' });
  }

  const details = v.asString(body.details);
  if (!details || details.trim().length < 4 || details.length > 200) {
    return res.status(400).json({
      error: 'BAD_DETAILS',
      message: 'Укажите реквизиты для вывода'
    });
  }

  /* ── Допуск к выводу (БЛОК 10) ──────────────────────────────
     Порядок проверок от дешёвых к дорогим, но главное — от самых
     грубых нарушений к частным: заблокированному аккаунту незачем
     объяснять, что у него не хватает стажа. */

  const fullUser = db.findUserFull(user.id);

  if (fullUser.status !== 'active') {
    logger.security('withdraw.blocked_account', logger.ctx(req, { status: fullUser.status }));
    return res.status(403).json({
      error: 'ACCOUNT_BLOCKED',
      message: 'Вывод недоступен: аккаунт заблокирован'
    });
  }

  /* Без единого пополнения выводить нечего: остаток мог появиться
     только бонусом или ручной корректировкой, и выпускать такие
     деньги без разбора нельзя. */
  if (!fullUser.first_deposit_at) {
    return res.status(403).json({
      error: 'NO_DEPOSIT',
      message: 'Сначала пополните счёт — вывод доступен после первого депозита'
    });
  }

  const accountAgeMs = Date.now() - fullUser.created_at;
  const DAY_MS = 24 * 60 * 60 * 1000;
  if (accountAgeMs < DAY_MS) {
    logger.security('withdraw.account_too_new', logger.ctx(req, {
      ageHours: Math.round(accountAgeMs / 3600000)
    }));
    return res.status(403).json({
      error: 'ACCOUNT_TOO_NEW',
      message: 'Вывод доступен через 24 часа после регистрации'
    });
  }

  const currency = user.currency;
  const amount = v.parseAmountToMinor(body.amount, currency);
  if (amount === null || amount <= 0) {
    return res.status(400).json({ error: 'BAD_AMOUNT', message: 'Некорректная сумма' });
  }

  const min = Number(db.getSetting('min_withdrawal_minor', '50000'));
  if (amount < min) {
    return res.status(400).json({
      error: 'BELOW_MIN',
      message: `Минимальная сумма вывода — ${(min / 100).toFixed(2)} ${currency}`
    });
  }

  const maxPerTx = Number(db.getSetting('max_withdrawal_minor', '30000000'));
  if (amount > maxPerTx) {
    return res.status(400).json({
      error: 'ABOVE_MAX',
      message: `Максимальная сумма за один вывод — ${(maxPerTx / 100).toFixed(2)} ${currency}`
    });
  }

  /* Суточный лимит считаем вместе с заявками на удержании: иначе
     серией зависших выводов можно вычерпать больше дневного потолка. */
  const maxPerDay = Number(db.getSetting('max_withdrawal_daily_minor', '100000000'));
  const already = db.withdrawalToday(user.id);
  if (already + amount > maxPerDay) {
    logger.security('withdraw.daily_limit', logger.ctx(req, {
      alreadyMinor: already, requestedMinor: amount, limitMinor: maxPerDay
    }));
    return res.status(400).json({
      error: 'DAILY_LIMIT',
      message: `Суточный лимит вывода — ${(maxPerDay / 100).toFixed(2)} ${currency}. ` +
               `Сегодня уже заявлено ${(already / 100).toFixed(2)}`
    });
  }

  /* KYC перед выводом. Без него игровой счёт превращается в
     инструмент отмывания: занёс, чуть покрутил, вывел на другие
     реквизиты.

     Два уровня. Настройка платформы включает верификацию для любой
     суммы — это поведение по умолчанию. Порог KYC_THRESHOLD_MINOR
     действует всегда, даже когда настройку выключили: крупный вывод
     без подтверждённой личности не выпускаем ни при каких настройках. */
  const KYC_THRESHOLD_MINOR = 150000;
  const kycAlways = db.getSetting('withdrawal_requires_kyc', '1') === '1';

  if ((kycAlways || amount > KYC_THRESHOLD_MINOR) && fullUser.kyc_status !== 'verified') {
    logger.security('withdraw.kyc_required', logger.ctx(req, {
      userId: user.id, amountMinor: amount, threshold: !kycAlways
    }));
    return res.status(403).json({
      error: 'KYC_REQUIRED',
      message: kycAlways
        ? 'Для вывода средств нужно пройти верификацию личности'
        : `Для вывода от ${(KYC_THRESHOLD_MINOR / 100).toFixed(0)} ${currency} нужна верификация`
    });
  }

  if (user.balance < amount) {
    return res.status(400).json({ error: 'INSUFFICIENT_FUNDS', message: 'Недостаточно средств' });
  }

  // Антифрод: вывод сразу после депозита — типичная схема отмывания
  const fraud = antiFraud.checkWithdrawal(user.id, amount);

  /* Первый вывод с аккаунта младше 48 часов уходит на ручной
     разбор. Схема «зарегистрировался, занёс, вывел на чужие
     реквизиты» укладывается именно в этот срок. */
  const YOUNG_ACCOUNT_MS = 48 * 60 * 60 * 1000;
  const youngAccount = accountAgeMs < YOUNG_ACCOUNT_MS;

  let status = fraud.hold ? 'hold' : 'pending';
  if (youngAccount) {
    status = 'hold';
    logger.security('fraud_flag', logger.ctx(req, {
      kind: 'young_account_withdrawal',
      accountAgeHours: Math.round(accountAgeMs / 3600000)
    }));
  }

  try {
    const txId = db.withdrawTx(user.id, amount, currency, method,
      `${details.trim().slice(0, 120)}${fraud.hold ? ' | HOLD: ' + fraud.reason : ''}`,
      status);

    if (fraud.hold) {
      logger.security('fraud_flag', logger.ctx(req, {
        kind: 'withdrawal', reason: fraud.reason, txId
      }));
      alerts.sendAlert('fraud', {
        userId: user.id, reason: fraud.reason,
        amount: (amount / 100).toFixed(2), currency
      });
    }

    // Крупный вывод — повод предупредить смену вручную
    alerts.maybeLargeWithdrawal(user.id, amount, currency);
    // Выше порога ручного контроля — отдельный, более настойчивый сигнал
    alerts.alertSuspiciousWithdrawal(user.id, amount, currency);

    /* Запись обязательна для разбора спора о выплате: сумма, способ
       и статус на момент подачи заявки. (БЛОК 10) */
    logger.info('withdrawal.requested', logger.ctx(req, {
      txId, amountMinor: amount, method, status,
      dailyTotalMinor: already + amount
    }));

    return res.status(201).json({
      ok: true,
      transactionId: txId,
      status,
      amount: (amount / 100).toFixed(2),
      balance: db.findUserById(user.id).balance,
      message: youngAccount
        ? 'Заявка принята. Первый вывод с нового аккаунта проходит проверку до 48 часов'
        : (fraud.hold
            ? 'Заявка принята и отправлена на дополнительную проверку'
            : 'Заявка принята и ожидает обработки')
    });

  } catch (err) {
    if (err.code === 'INSUFFICIENT_FUNDS') {
      return res.status(400).json({ error: 'INSUFFICIENT_FUNDS', message: 'Недостаточно средств' });
    }
    logger.error('withdraw.error', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL' });
  }
});

/* ══════════════════════════════════════════════
   ИСТОРИЯ ТРАНЗАКЦИЙ
   ══════════════════════════════════════════════ */
const TX_TYPES = new Set(['deposit', 'withdrawal', 'bet', 'win', 'bonus', 'adjustment']);

router.get('/transactions', requireAuth, (req, res) => {
  const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);

  const typeRaw = v.asString(req.query.type);
  const type = typeRaw && TX_TYPES.has(typeRaw) ? typeRaw : null;

  const parseDate = value => {
    const str = v.asString(value);
    if (!str) return null;
    const ts = Date.parse(str);
    return Number.isFinite(ts) ? ts : null;
  };

  const result = db.listTransactions(req.session.userId, {
    type,
    from: parseDate(req.query.from),
    to: parseDate(req.query.to),
    limit,
    offset: (pageNum - 1) * limit
  });

  res.set('Cache-Control', 'no-store');
  res.json({
    transactions: result.transactions.map(t => ({
      id: t.id,
      type: t.type,
      amountMinor: t.amount,
      amount: (t.amount / 100).toFixed(2),
      currency: t.currency,
      method: t.method,
      status: t.status,
      createdAt: new Date(t.created_at).toISOString()
    })),
    total: result.total,
    page: pageNum,
    limit: result.limit,
    pages: Math.max(1, Math.ceil(result.total / result.limit))
  });
});

/* ══════════════════════════════════════════════
   ПРОМОКОДЫ  (БЛОК 2)
   ══════════════════════════════════════════════ */

/* Отдельный лимит на подбор кода. Промокод — короткая строка, и без
   ограничения его перебирают за вечер. Считаем по игроку, а не по IP:
   у мобильных операторов IP общий на десятки абонентов. */
const promoLimit = rateLimit({
  name: 'promo_apply',
  max: Number(process.env.RATE_PROMO_MAX || 20),
  windowMs: 60 * 60 * 1000,
  lockMs: 60 * 60 * 1000
});

router.post('/promo/apply', requireAuth, requireVerifiedEmail, promoLimit, (req, res) => {
  const user = req.user;
  const raw = v.asString((req.body || {}).code);
  const code = raw ? raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') : '';

  if (code.length < 4 || code.length > 24) {
    return res.status(400).json({ error: 'BAD_CODE', message: 'Введите промокод' });
  }

  const promo = db.findPromoCode(code);

  /* Один и тот же ответ на «нет такого кода», «код выключен» и
     «срок истёк». Разные формулировки превратили бы форму в
     справочник действующих кодов для перебора. */
  const invalid = () => {
    logger.info('promo.rejected', logger.ctx(req, { code }));
    return res.status(404).json({ error: 'INVALID_CODE', message: 'Промокод недействителен' });
  };

  if (!promo) return invalid();
  if (promo.status !== 'active') return invalid();
  if (promo.valid_until && promo.valid_until <= Date.now()) return invalid();
  if (promo.used_count >= promo.max_uses) return invalid();

  if (db.promoUsedBy(promo.id, user.id)) {
    return res.status(409).json({
      error: 'ALREADY_USED',
      message: 'Вы уже активировали этот промокод'
    });
  }

  /* Устройство проверяем до начисления: раздача бонусов по промокоду —
     тот же бонусхантинг, только вход другой. Отказ не молчаливый,
     потому что игрок должен понимать, почему код не сработал. */
  const fingerprint = deviceGuard.parseFingerprint((req.body || {}).deviceFingerprint);
  const ipHash = hashIp(clientIp(req));
  const risk = antiFraud.checkBonusHunting(user.id, fingerprint, ipHash, 'promo:' + promo.type);

  if (!risk.allowed) {
    logger.security('fraud_flag', logger.ctx(req, {
      kind: 'promo_hunting', code, reason: risk.reason, ...risk.details
    }));
    return res.status(403).json({
      error: 'PROMO_UNAVAILABLE',
      message: 'Этот промокод уже использован на данном устройстве'
    });
  }

  let redeemed;
  try {
    redeemed = db.redeemPromoTx(user.id, promo.id);
  } catch (err) {
    if (err.code === 'ALREADY_USED') {
      return res.status(409).json({ error: 'ALREADY_USED', message: 'Вы уже активировали этот промокод' });
    }
    logger.error('promo.error', logger.ctx(req, { message: err.message }));
    return res.status(500).json({ error: 'INTERNAL' });
  }

  // Лимит выбрали между проверкой и погашением — код уже разобрали
  if (!redeemed.ok) return invalid();

  let message;
  try {
    message = grantPromoReward(req, user, promo);
  } catch (err) {
    logger.error('promo.grant_error', logger.ctx(req, { message: err.message, code }));
    return res.status(500).json({ error: 'INTERNAL', message: 'Не удалось начислить бонус' });
  }

  db.recordBonusClaim(user.id, 'promo:' + promo.type, fingerprint, ipHash);
  logger.info('promo.applied', logger.ctx(req, {
    code, promoId: promo.id, type: promo.type, value: promo.value
  }));

  res.json({ ok: true, type: promo.type, value: promo.value, message });
});

/**
 * Начисляет то, что обещает промокод, и возвращает текст для игрока.
 *
 * bonus_money кладём в user_bonuses, а НЕ на баланс: бонусные деньги
 * без отыгрыша выводятся сразу, и промокод превращается в раздачу
 * наличных. Отдельного бонусного кошелька в схеме пока нет, поэтому
 * это учёт обязательства — так же, как в grantBonusTx.
 */
function grantPromoReward(req, user, promo) {
  if (promo.type === 'bonus_money') {
    const bonusId = db.createBonus({
      name: 'Промокод ' + promo.code,
      type: 'promo',
      amount: promo.value,
      wagering: PROMO_WAGERING,
      minDeposit: 0,
      promoCode: promo.code,
      expiresAt: promo.valid_until || null,
      active: true
    });
    db.grantBonusTx(user.id, {
      id: bonusId, amount: promo.value, wagering: PROMO_WAGERING,
      expires_at: promo.valid_until || null
    });
    return `Начислен бонус ${(promo.value / 100).toFixed(2)} ${user.currency}. ` +
           `Отыгрыш x${PROMO_WAGERING}`;
  }

  if (promo.type === 'cashback_pct') {
    /* Повышенный кешбек живёт в настройках игрока, а не в VIP-уровне:
       уровень зарабатывается оборотом, и промокод не должен его
       подменять. Job кешбека читает эту надбавку при расчёте. */
    db.setSetting('user_cashback_bonus:' + user.id, String(promo.value), user.id);
    return `Повышенный кешбек ${promo.value}% активирован`;
  }

  if (promo.type === 'freespins') {
    /* Фриспинов в движке игр пока нет. Записываем обязательство
       бонусом с нулевой суммой и отмечаем количество в названии —
       иначе игрок получит «успех» и ничего за ним. */
    const bonusId = db.createBonus({
      name: `Фриспины ×${promo.value} (${promo.code})`,
      type: 'freespins',
      amount: 0,
      wagering: 0,
      minDeposit: 0,
      promoCode: promo.code,
      expiresAt: promo.valid_until || null,
      active: true
    });
    db.grantBonusTx(user.id, {
      id: bonusId, amount: 0, wagering: 0, expires_at: promo.valid_until || null
    });
    return `Начислено фриспинов: ${promo.value}`;
  }

  throw new Error('UNKNOWN_PROMO_TYPE:' + promo.type);
}

module.exports = router;
