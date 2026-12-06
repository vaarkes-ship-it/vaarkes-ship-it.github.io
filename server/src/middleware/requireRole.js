/* ══════════════════════════════════════════════════════════════════
   ПРОВЕРКА АУТЕНТИФИКАЦИИ И РОЛИ  (ШАГ 14)
   ──────────────────────────────────────────────────────────────────
   Роль читается из БД по каждому запросу, а НЕ из сессии.
   Если роль лежит в сессии, то понижение прав (или блокировка)
   не подействует, пока у человека жива старая сессия — а это ровно
   тот момент, когда права нужно отобрать немедленно.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const db = require('../db');
const { logger } = require('../security/logger');

function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Требуется вход' });
  }

  const user = db.findUserById(req.session.userId);
  if (!user) {
    // Пользователя удалили, а сессия осталась
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'UNAUTHENTICATED' });
  }
  if (user.status === 'blocked') {
    logger.security('access.blocked_user', logger.ctx(req, { userId: user.id }));
    return res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Аккаунт заблокирован' });
  }

  req.user = user;
  next();
}

/** @param {...string} roles — допустимые роли */
function requireRole(...roles) {
  return (req, res, next) => {
    requireAuth(req, res, err => {
      if (err) return next(err);
      if (!roles.includes(req.user.role)) {
        logger.security('access.role_denied', logger.ctx(req, {
          userId: req.user.id, need: roles.join('|'), has: req.user.role
        }));
        // 404, а не 403: существование админки не подтверждаем
        return res.status(404).json({ error: 'NOT_FOUND' });
      }
      next();
    });
  };
}

/**
 * Требует подтверждённый email. Применяется к денежным операциям,
 * но не ко входу: войти можно, тратить — нет (ШАГ 9).
 */
function requireVerifiedEmail(req, res, next) {
  const user = req.user || db.findUserById(req.session && req.session.userId);
  if (!user) return res.status(401).json({ error: 'UNAUTHENTICATED' });

  // Требование можно отключить настройкой платформы
  if (db.getSetting('email_verification_required', '1') !== '1') return next();

  const full = db.findUserFull(user.id);
  if (!full.email_verified) {
    return res.status(403).json({
      error: 'EMAIL_NOT_VERIFIED',
      message: 'Подтвердите email'
    });
  }
  next();
}

module.exports = { requireAuth, requireRole, requireVerifiedEmail };
