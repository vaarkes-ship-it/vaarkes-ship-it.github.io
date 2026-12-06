/* ══════════════════════════════════════════════════════════════════
   СЛОЙ БАЗЫ ДАННЫХ — ЗАЩИТА ОТ SQL-ИНЪЕКЦИЙ  (пункт 4)
   ──────────────────────────────────────────────────────────────────
   ГЛАВНОЕ ПРАВИЛО: пользовательские данные попадают в запрос ТОЛЬКО
   через плейсхолдеры (?). Никогда — через конкатенацию строк.

   ❌ ТАК НЕЛЬЗЯ (классическая дыра):
        db.prepare("SELECT * FROM users WHERE email = '" + email + "'")
      Ввод  admin' OR '1'='1  превращает условие в always-true и
      отдаёт весь список пользователей.

   ✅ ТАК ПРАВИЛЬНО:
        db.prepare('SELECT * FROM users WHERE email = ?').get(email)
      Драйвер передаёт значение отдельно от текста запроса — оно
      физически не может стать SQL-кодом, какой бы ввод ни пришёл.

   Плейсхолдерами нельзя подставить имя таблицы/колонки и направление
   сортировки — для них используем белые списки (см. searchGames).
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH ||
  path.join(__dirname, '..', 'data', 'flixgame.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// WAL — параллельные чтения не блокируются записью
db.pragma('journal_mode = WAL');
// Внешние ключи в SQLite по умолчанию ВЫКЛЮЧЕНЫ — включаем явно,
// иначе ON DELETE CASCADE молча не сработает.
db.pragma('foreign_keys = ON');

/* ═════════════════════════════════════════════
   СХЕМА
   ═════════════════════════════════════════════ */
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    email          TEXT    NOT NULL UNIQUE,
    phone          TEXT    NOT NULL,
    password_hash  TEXT    NOT NULL,
    currency       TEXT    NOT NULL DEFAULT 'RUB',
    balance        INTEGER NOT NULL DEFAULT 0,   -- в минорных единицах (копейки)
    status         TEXT    NOT NULL DEFAULT 'active',
    failed_logins  INTEGER NOT NULL DEFAULT 0,
    locked_until   INTEGER,
    created_at     INTEGER NOT NULL,
    last_login_at  INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

  CREATE TABLE IF NOT EXISTS user_limits (
    user_id         INTEGER PRIMARY KEY,
    currency        TEXT    NOT NULL DEFAULT 'RUB',
    max_bet         INTEGER NOT NULL DEFAULT 0,
    daily_loss      INTEGER NOT NULL DEFAULT 0,
    session_minutes INTEGER NOT NULL DEFAULT 0,
    -- Повышение лимита вступает в силу отложенно: защита от импульсивных решений
    pending_raise   TEXT,
    pending_at      INTEGER,
    updated_at      INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS bets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    game       TEXT    NOT NULL,
    amount     INTEGER NOT NULL,
    currency   TEXT    NOT NULL,
    status     TEXT    NOT NULL DEFAULT 'placed',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_bets_user_day ON bets(user_id, created_at);

  CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ts         INTEGER NOT NULL,
    level      TEXT    NOT NULL,
    event      TEXT    NOT NULL,
    user_id    INTEGER,
    ip_hash    TEXT,
    session_id TEXT,
    meta       TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_audit_ts    ON audit_log(ts);
  CREATE INDEX IF NOT EXISTS idx_audit_event ON audit_log(event);

  CREATE TABLE IF NOT EXISTS games (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    provider TEXT NOT NULL,
    category TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_games_name ON games(name);
`);

/* Всё, что появилось после первой версии схемы, приезжает миграциями:
   ALTER TABLE нельзя выполнять повторно, а база уже с данными. */
const { migrate } = require('./migrations');
migrate(db, msg => { if (process.env.NODE_ENV !== 'test') console.log(msg); });

/* ═════════════════════════════════════════════
   ПОЛЬЗОВАТЕЛИ
   ═════════════════════════════════════════════ */

const stmtCreateUser = db.prepare(`
  INSERT INTO users (email, phone, password_hash, currency, username, birthdate, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const stmtFindByEmail = db.prepare(`
  SELECT * FROM users WHERE email = ?
`);

const stmtFindByPhone = db.prepare(`
  SELECT * FROM users WHERE phone = ?
`);

/* role и флаги обязаны быть здесь: requireRole читает права именно
   через findUserById, и без колонки role проверка молча проваливалась
   для настоящего администратора. Пароль и TOTP-секрет НЕ выбираем —
   для них есть отдельный findUserFull. */
const stmtFindById = db.prepare(`
  SELECT id, email, username, phone, currency, balance, status, role,
         email_verified, kyc_status, two_factor_enabled
  FROM users WHERE id = ?
`);

const stmtBumpFailed = db.prepare(`
  UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ?
`);

const stmtLockUser = db.prepare(`
  UPDATE users SET locked_until = ? WHERE id = ?
`);

const stmtResetFailed = db.prepare(`
  UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?
`);

function createUser({ email, phone, passwordHash, currency, username, birthdate }) {
  // Имя по умолчанию — часть email до @; игрок сменит его в профиле
  const name = username || String(email).split('@')[0];
  const info = stmtCreateUser.run(email, phone, passwordHash, currency, name,
                                 birthdate || null, Date.now());
  return info.lastInsertRowid;
}

const findUserByEmail = email => stmtFindByEmail.get(email);
const findUserByPhone = phone => stmtFindByPhone.get(phone);
const findUserById = id => stmtFindById.get(id);
const bumpFailedLogins = id => stmtBumpFailed.run(id);
const lockUser = (id, until) => stmtLockUser.run(until, id);
const resetFailedLogins = id => stmtResetFailed.run(Date.now(), id);

/* ═════════════════════════════════════════════
   ЛИМИТЫ ИГРОКА  (пункт 10)
   ═════════════════════════════════════════════ */

const stmtUpsertLimits = db.prepare(`
  INSERT INTO user_limits (user_id, currency, max_bet, daily_loss, session_minutes, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(user_id) DO UPDATE SET
    currency        = excluded.currency,
    max_bet         = excluded.max_bet,
    daily_loss      = excluded.daily_loss,
    session_minutes = excluded.session_minutes,
    updated_at      = excluded.updated_at
`);

const stmtGetLimits = db.prepare(`
  SELECT * FROM user_limits WHERE user_id = ?
`);

const stmtSetPendingRaise = db.prepare(`
  UPDATE user_limits SET pending_raise = ?, pending_at = ? WHERE user_id = ?
`);

function saveLimits(userId, limits) {
  stmtUpsertLimits.run(
    userId, limits.currency, limits.maxBet,
    limits.dailyLoss, limits.sessionMinutes, Date.now()
  );
}

const getLimits = userId => stmtGetLimits.get(userId);
const setPendingRaise = (userId, payload, at) =>
  stmtSetPendingRaise.run(JSON.stringify(payload), at, userId);

/* ═════════════════════════════════════════════
   СТАВКИ  (пункт 10)
   ═════════════════════════════════════════════ */

const stmtInsertBet = db.prepare(`
  INSERT INTO bets (user_id, game, amount, currency, created_at)
  VALUES (?, ?, ?, ?, ?)
`);

const stmtSpentToday = db.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total
  FROM bets
  WHERE user_id = ? AND created_at >= ? AND status != 'cancelled'
`);

const stmtDebitBalance = db.prepare(`
  UPDATE users SET balance = balance - ?
  WHERE id = ? AND balance >= ?
`);

function spentToday(userId) {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  return stmtSpentToday.get(userId, dayStart.getTime()).total;
}

/* История ставок игрока. user_id — всегда из сессии, никогда из запроса:
   иначе подстановка чужого id отдала бы чужую историю. */
/* Фильтр по игре — через плейсхолдер и приём "? IS NULL OR": так
   один подготовленный запрос покрывает и случай с фильтром, и без,
   а имя игры не попадает в текст SQL. */
const stmtListBets = db.prepare(`
  SELECT id, game, amount, win, currency, status, flagged, created_at, settled_at
  FROM bets
  WHERE user_id = ? AND (? IS NULL OR game = ?)
  ORDER BY created_at DESC, id DESC
  LIMIT ? OFFSET ?
`);

const stmtCountBets = db.prepare(`
  SELECT COUNT(*) AS total FROM bets
  WHERE user_id = ? AND (? IS NULL OR game = ?)
`);

const stmtBetGames = db.prepare(`
  SELECT DISTINCT game FROM bets WHERE user_id = ? ORDER BY game
`);

function listBets(userId, { limit = 20, offset = 0, game = null } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const safeGame = typeof game === 'string' && game.trim() ? game.trim().slice(0, 64) : null;
  return {
    bets: stmtListBets.all(userId, safeGame, safeGame, safeLimit, safeOffset),
    total: stmtCountBets.get(userId, safeGame, safeGame).total,
    limit: safeLimit,
    offset: safeOffset
  };
}

/** Список игр, по которым у игрока есть ставки — для выпадающего фильтра. */
const betGames = userId => stmtBetGames.all(userId).map(r => r.game);

/* Завершение ставки: проставляем результат и, если выиграл,
   возвращаем сумму на баланс — одной транзакцией. */
const settleBetTx = db.transaction((betId, userId, winAmount) => {
  const updated = db.prepare(`
    UPDATE bets SET status = ?, win = ?, settled_at = ?
    WHERE id = ? AND user_id = ? AND status = 'placed'
  `).run(winAmount > 0 ? 'won' : 'lost', winAmount, Date.now(), betId, userId);

  if (updated.changes === 0) {
    throw Object.assign(new Error('BET_NOT_SETTLEABLE'), { code: 'BET_NOT_SETTLEABLE' });
  }
  if (winAmount > 0) {
    const bet = db.prepare('SELECT currency FROM bets WHERE id = ?').get(betId);
    stmtCreditBalance.run(winAmount, userId);
    stmtInsertTx.run(userId, 'win', winAmount, bet.currency, 'game',
                     'completed', null, `bet:${betId}`, Date.now());
  }
  return true;
});

const stmtFlagBet = db.prepare(`UPDATE bets SET flagged = 1 WHERE id = ?`);
const flagBet = betId => stmtFlagBet.run(betId);

/* Последние ставки — нужны антифроду для оценки скорости и среднего. */
const stmtRecentBets = db.prepare(`
  SELECT amount, created_at FROM bets
  WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
`);
const recentBets = (userId, limit = 30) => stmtRecentBets.all(userId, limit);

/**
 * Ставка и списание — одной транзакцией.
 * Без неё возможна гонка: два параллельных запроса каждый видят
 * достаточный баланс и оба проходят (классическая дыра «двойной траты»).
 * Условие `balance >= ?` в UPDATE — вторая страховка на уровне СУБД.
 */
const placeBetTx = db.transaction((userId, game, amount, currency) => {
  const debited = stmtDebitBalance.run(amount, userId, amount);
  if (debited.changes === 0) {
    throw Object.assign(new Error('INSUFFICIENT_FUNDS'), { code: 'INSUFFICIENT_FUNDS' });
  }
  const info = stmtInsertBet.run(userId, game, amount, currency, Date.now());
  return info.lastInsertRowid;
});

/* ═════════════════════════════════════════════
   ПОИСК ИГР — плейсхолдеры + белый список сортировки
   ═════════════════════════════════════════════ */

// Имя колонки нельзя передать плейсхолдером, поэтому — только белый список.
// Подстановка сюда пользовательской строки = SQL-инъекция.
const SORT_COLUMNS = { name: 'name', provider: 'provider', category: 'category' };
const SORT_DIRECTIONS = { asc: 'ASC', desc: 'DESC' };

/**
 * @param {string} query   — пользовательский ввод, идёт ТОЛЬКО в плейсхолдер
 * @param {string} sortBy  — ключ из SORT_COLUMNS
 * @param {string} sortDir — 'asc' | 'desc'
 */
function searchGames(query, { sortBy = 'name', sortDir = 'asc', limit = 50 } = {}) {
  const column = SORT_COLUMNS[sortBy] || SORT_COLUMNS.name;
  const direction = SORT_DIRECTIONS[String(sortDir).toLowerCase()] || 'ASC';
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);

  // Экранируем спецсимволы LIKE, иначе ввод "%" вернёт вообще всё,
  // а "_" начнёт работать как маска на один символ.
  const escaped = String(query)
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
  const pattern = '%' + escaped + '%';

  // column/direction — из белого списка; query и limit — плейсхолдеры.
  return db.prepare(`
    SELECT id, name, provider, category
    FROM games
    WHERE name LIKE ? ESCAPE '\\' OR provider LIKE ? ESCAPE '\\'
    ORDER BY ${column} ${direction}
    LIMIT ?
  `).all(pattern, pattern, safeLimit);
}

/* ═════════════════════════════════════════════
   КОШЕЛЁК И ТРАНЗАКЦИИ
   ═════════════════════════════════════════════
   Баланс меняется ТОЛЬКО вместе с записью в transactions и только
   внутри транзакции БД. Отдельного «просто прибавить к балансу»
   в этом модуле нет намеренно: без следа деньги двигаться не должны. */

const stmtInsertTx = db.prepare(`
  INSERT INTO transactions (user_id, type, amount, currency, method, status, reference, note, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const stmtCreditBalance = db.prepare(`
  UPDATE users SET balance = balance + ? WHERE id = ?
`);

const stmtTxByReference = db.prepare(`
  SELECT id FROM transactions WHERE reference = ?
`);

/**
 * Пополнение. reference — ключ идемпотентности: повтор запроса при
 * обрыве связи не должен начислить деньги дважды.
 */
const depositTx = db.transaction((userId, amount, currency, method, reference) => {
  if (reference) {
    const existing = stmtTxByReference.get(reference);
    if (existing) return { txId: existing.id, duplicate: true };
  }
  stmtCreditBalance.run(amount, userId);
  const info = stmtInsertTx.run(userId, 'deposit', amount, currency, method,
                                'completed', reference || null, null, Date.now());
  return { txId: info.lastInsertRowid, duplicate: false };
});

/**
 * Вывод. Деньги списываем сразу и держим заявку в pending:
 * иначе игрок выведет один и тот же баланс несколько раз, пока
 * заявки ждут ручного подтверждения.
 */
const withdrawTx = db.transaction((userId, amount, currency, method, note, status) => {
  const debited = stmtDebitBalance.run(amount, userId, amount);
  if (debited.changes === 0) {
    throw Object.assign(new Error('INSUFFICIENT_FUNDS'), { code: 'INSUFFICIENT_FUNDS' });
  }
  const info = stmtInsertTx.run(userId, 'withdrawal', amount, currency, method,
                                status || 'pending', null, note || null, Date.now());
  return info.lastInsertRowid;
});

/** Корректировка баланса администратором. amount может быть отрицательным. */
const adjustBalanceTx = db.transaction((userId, amount, currency, reason, adminId) => {
  if (amount < 0) {
    const debited = stmtDebitBalance.run(-amount, userId, -amount);
    if (debited.changes === 0) {
      throw Object.assign(new Error('INSUFFICIENT_FUNDS'), { code: 'INSUFFICIENT_FUNDS' });
    }
  } else {
    stmtCreditBalance.run(amount, userId);
  }
  const info = stmtInsertTx.run(userId, 'adjustment', amount, currency, 'admin',
                                'completed', null,
                                `admin:${adminId} ${reason || ''}`.slice(0, 500), Date.now());
  return info.lastInsertRowid;
});

const stmtListTx = db.prepare(`
  SELECT id, type, amount, currency, method, status, note, created_at
  FROM transactions
  WHERE user_id = ?
    AND (? IS NULL OR type = ?)
    AND (? IS NULL OR created_at >= ?)
    AND (? IS NULL OR created_at <= ?)
  ORDER BY created_at DESC, id DESC
  LIMIT ? OFFSET ?
`);

const stmtCountTx = db.prepare(`
  SELECT COUNT(*) AS total FROM transactions
  WHERE user_id = ?
    AND (? IS NULL OR type = ?)
    AND (? IS NULL OR created_at >= ?)
    AND (? IS NULL OR created_at <= ?)
`);

function listTransactions(userId, { type = null, from = null, to = null, limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const args = [userId, type, type, from, from, to, to];
  return {
    transactions: stmtListTx.all(...args, safeLimit, safeOffset),
    total: stmtCountTx.get(...args).total,
    limit: safeLimit,
    offset: safeOffset
  };
}

const stmtLastDeposit = db.prepare(`
  SELECT created_at FROM transactions
  WHERE user_id = ? AND type = 'deposit' AND status = 'completed'
  ORDER BY created_at DESC LIMIT 1
`);
const lastDepositAt = userId => (stmtLastDeposit.get(userId) || {}).created_at || null;

/* ═════════════════════════════════════════════
   ТОКЕНЫ: сброс пароля и подтверждение email
   ═════════════════════════════════════════════
   В базе лежит только хеш токена. Утечка дампа не даёт возможности
   воспользоваться ссылками из писем. */

const stmtInsertReset = db.prepare(`
  INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at)
  VALUES (?, ?, ?, ?)
`);
const stmtFindReset = db.prepare(`
  SELECT * FROM password_reset_tokens WHERE token_hash = ?
`);
const stmtUseReset = db.prepare(`
  UPDATE password_reset_tokens SET used = 1 WHERE id = ?
`);
const stmtInvalidateResets = db.prepare(`
  UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0
`);
const stmtSetPassword = db.prepare(`
  UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?
`);

const createResetToken = (userId, hash, expiresAt) =>
  stmtInsertReset.run(userId, hash, expiresAt, Date.now()).lastInsertRowid;
const findResetToken = hash => stmtFindReset.get(hash);

/** Смена пароля + гашение всех токенов сброса — одной транзакцией. */
const applyPasswordResetTx = db.transaction((tokenId, userId, passwordHash) => {
  stmtSetPassword.run(passwordHash, userId);
  stmtUseReset.run(tokenId);
  stmtInvalidateResets.run(userId);
});

const stmtInsertVerify = db.prepare(`
  INSERT INTO email_verifications (user_id, token_hash, expires_at, created_at)
  VALUES (?, ?, ?, ?)
`);
const stmtFindVerify = db.prepare(`
  SELECT * FROM email_verifications WHERE token_hash = ?
`);
const stmtLastVerifySent = db.prepare(`
  SELECT created_at FROM email_verifications
  WHERE user_id = ? ORDER BY created_at DESC LIMIT 1
`);

const createVerifyToken = (userId, hash, expiresAt) =>
  stmtInsertVerify.run(userId, hash, expiresAt, Date.now()).lastInsertRowid;
const findVerifyToken = hash => stmtFindVerify.get(hash);
const lastVerifySentAt = userId => (stmtLastVerifySent.get(userId) || {}).created_at || null;

const markVerifiedTx = db.transaction((tokenId, userId) => {
  db.prepare('UPDATE email_verifications SET verified_at = ? WHERE id = ?')
    .run(Date.now(), tokenId);
  db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(userId);
});

/* ═════════════════════════════════════════════
   2FA
   ═════════════════════════════════════════════ */
const stmtSet2fa = db.prepare(`
  UPDATE users SET two_factor_secret = ?, two_factor_enabled = ? WHERE id = ?
`);
const stmtGetUserFull = db.prepare(`SELECT * FROM users WHERE id = ?`);

const set2fa = (userId, secret, enabled) => stmtSet2fa.run(secret, enabled ? 1 : 0, userId);
const findUserFull = id => stmtGetUserFull.get(id);

/* ═════════════════════════════════════════════
   KYC
   ═════════════════════════════════════════════ */
const stmtInsertKyc = db.prepare(`
  INSERT INTO kyc_submissions (user_id, doc_type, file_path, file_hash, created_at)
  VALUES (?, ?, ?, ?, ?)
`);
const stmtKycLatest = db.prepare(`
  SELECT id, doc_type, status, reason, created_at, reviewed_at
  FROM kyc_submissions WHERE user_id = ?
  ORDER BY created_at DESC LIMIT 1
`);
const stmtKycPendingCount = db.prepare(`
  SELECT COUNT(*) AS c FROM kyc_submissions WHERE user_id = ? AND status = 'pending'
`);
const stmtSetKycStatus = db.prepare(`
  UPDATE users SET kyc_status = ? WHERE id = ?
`);

const createKycSubmission = (userId, docType, filePath, fileHash) =>
  stmtInsertKyc.run(userId, docType, filePath, fileHash, Date.now()).lastInsertRowid;
const latestKyc = userId => stmtKycLatest.get(userId);
const pendingKycCount = userId => stmtKycPendingCount.get(userId).c;

const reviewKycTx = db.transaction((submissionId, userId, status, reason, reviewerId) => {
  db.prepare(`
    UPDATE kyc_submissions
    SET status = ?, reason = ?, reviewed_at = ?, reviewer_id = ?
    WHERE id = ?
  `).run(status, reason || null, Date.now(), reviewerId, submissionId);
  stmtSetKycStatus.run(status === 'approved' ? 'verified' : 'rejected', userId);
});

/* ═════════════════════════════════════════════
   ПРОФИЛЬ И СЕССИИ
   ═════════════════════════════════════════════ */

/* Оборот по ставкам — основа уровня игрока. */
const stmtTurnover = db.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total FROM bets
  WHERE user_id = ? AND status != 'cancelled'
`);
const turnover = userId => stmtTurnover.get(userId).total;

/* Обновление профиля: колонки перечислены явным белым списком.
   Подстановка имени колонки из запроса была бы SQL-инъекцией. */
const PROFILE_COLUMNS = {
  phone: 'phone',
  currency: 'currency',
  username: 'username'
};

function updateProfile(userId, patch) {
  const sets = [];
  const values = [];
  for (const [key, value] of Object.entries(patch)) {
    const column = PROFILE_COLUMNS[key];
    if (!column) continue;                       // неизвестное поле игнорируем
    sets.push(`${column} = ?`);
    values.push(value);
  }
  if (!sets.length) return 0;
  values.push(userId);
  return db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values).changes;
}

/* Сессии ведёт better-sqlite3-session-store: sid + JSON + expire.
   userId лежит внутри JSON, достаём через json_extract.

   Готовим запросы ЛЕНИВО: таблицу sessions создаёт сам store при
   инициализации в server.js, то есть уже после загрузки этого модуля.
   Ранний db.prepare() падал бы с "no such table" в скриптах и тестах,
   которые поднимают только БД без Express. */
let stmtUserSessions = null;
let stmtDeleteSession = null;

function sessionStatements() {
  if (stmtUserSessions) return true;
  const exists = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'"
  ).get();
  if (!exists) return false;

  stmtUserSessions = db.prepare(`
    SELECT sid, sess, expire FROM sessions
    WHERE json_extract(sess, '$.userId') = ?
    ORDER BY expire DESC
  `);
  stmtDeleteSession = db.prepare(`
    DELETE FROM sessions
    WHERE sid = ? AND json_extract(sess, '$.userId') = ?
  `);
  return true;
}

function listUserSessions(userId) {
  if (!sessionStatements()) return [];
  return stmtUserSessions.all(userId).map(row => {
    let parsed = {};
    try { parsed = JSON.parse(row.sess); } catch (e) { /* битая запись — пропускаем поля */ }
    return {
      sid: row.sid,
      userAgent: parsed.ua || null,
      createdAt: parsed.createdAt || null,
      expiresAt: row.expire ? Date.parse(row.expire) : null
    };
  });
}

const deleteUserSession = (userId, sid) =>
  sessionStatements() ? stmtDeleteSession.run(sid, userId).changes > 0 : false;
const countUserSessions = userId => listUserSessions(userId).length;

/** Удаляет самые старые сессии, оставляя не больше keep штук (ШАГ 12). */
function trimUserSessions(userId, keep) {
  const sessions = listUserSessions(userId)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const extra = sessions.slice(keep);
  if (!extra.length || !sessionStatements()) return 0;
  for (const s of extra) stmtDeleteSession.run(s.sid, userId);
  return extra.length;
}

/* ═════════════════════════════════════════════
   НАСТРОЙКИ ПЛАТФОРМЫ
   ═════════════════════════════════════════════ */
const stmtAllSettings = db.prepare(`SELECT key, value, updated_at FROM platform_settings ORDER BY key`);
const stmtGetSetting = db.prepare(`SELECT value FROM platform_settings WHERE key = ?`);
const stmtSetSetting = db.prepare(`
  INSERT INTO platform_settings (key, value, updated_at, updated_by)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
`);

const allSettings = () => stmtAllSettings.all();
const getSetting = (key, fallback = null) => {
  const row = stmtGetSetting.get(key);
  return row ? row.value : fallback;
};
const setSetting = (key, value, adminId) =>
  stmtSetSetting.run(key, String(value), Date.now(), adminId || null);


/* ═════════════════════════════════════════════
   АДМИНИСТРИРОВАНИЕ  (ШАГ 15)
   ═════════════════════════════════════════════
   Все фильтры идут плейсхолдерами по схеме "? IS NULL OR ...":
   один подготовленный запрос обслуживает любую комбинацию фильтров,
   а пользовательский ввод никогда не попадает в текст SQL. */

const stmtAdminStats = db.prepare(`
  SELECT
    (SELECT COUNT(*) FROM users WHERE status = 'active') AS activeUsers,
    (SELECT COUNT(*) FROM users WHERE created_at >= ?) AS newRegistrations,
    (SELECT COALESCE(SUM(amount),0) FROM transactions
       WHERE type='deposit' AND status='completed' AND created_at >= ?) AS todayDeposits,
    (SELECT COALESCE(SUM(amount),0) FROM transactions
       WHERE type='withdrawal' AND status IN ('completed','pending','hold') AND created_at >= ?) AS todayWithdrawals,
    (SELECT COALESCE(SUM(amount),0) FROM bets WHERE created_at >= ?) AS todayBets,
    (SELECT COALESCE(SUM(win),0) FROM bets WHERE created_at >= ?) AS todayWins,
    (SELECT COUNT(*) FROM kyc_submissions WHERE status='pending') AS pendingKyc,
    (SELECT COUNT(*) FROM transactions WHERE type='withdrawal' AND status IN ('pending','hold')) AS pendingWithdrawals
`);

function adminStats() {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const t = dayStart.getTime();
  const row = stmtAdminStats.get(t, t, t, t, t);
  // GGR — валовой игровой доход: ставки минус выплаты
  return { ...row, todayGGR: row.todayBets - row.todayWins };
}

/* GGR по дням — для графика на дашборде */
const stmtGgrSeries = db.prepare(`
  SELECT
    CAST((created_at - ?) / 86400000 AS INTEGER) AS dayIndex,
    COALESCE(SUM(amount),0) AS bets,
    COALESCE(SUM(win),0)    AS wins
  FROM bets
  WHERE created_at >= ?
  GROUP BY dayIndex
  ORDER BY dayIndex
`);

function ggrSeries(days = 7) {
  const span = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (span - 1));
  const from = start.getTime();

  const rows = stmtGgrSeries.all(from, from);
  const byIndex = new Map(rows.map(r => [r.dayIndex, r]));

  // Дни без ставок должны присутствовать в графике нулями
  const out = [];
  for (let i = 0; i < span; i++) {
    const d = new Date(from + i * 86400000);
    const row = byIndex.get(i) || { bets: 0, wins: 0 };
    out.push({
      date: d.toISOString().slice(0, 10),
      bets: row.bets,
      wins: row.wins,
      ggr: row.bets - row.wins
    });
  }
  return out;
}

const stmtAdminUsers = db.prepare(`
  SELECT id, email, username, phone, currency, balance, status, role,
         kyc_status, email_verified, two_factor_enabled, created_at, last_login_at,
         /* Сумма всех подтверждённых пополнений: администратору важно
            видеть её рядом с балансом, чтобы отличить крупного игрока
            от того, кто просто не выводит выигрыш. */
         (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t
            WHERE t.user_id = users.id AND t.type = 'deposit'
              AND t.status = 'completed') AS totalDeposited
  FROM users
  WHERE (? IS NULL OR email LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\')
    AND (? IS NULL OR status = ?)
  ORDER BY id DESC
  LIMIT ? OFFSET ?
`);

const stmtAdminUsersCount = db.prepare(`
  SELECT COUNT(*) AS total FROM users
  WHERE (? IS NULL OR email LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\')
    AND (? IS NULL OR status = ?)
`);

/** Экранирует спецсимволы LIKE: без этого "%" вернёт всю таблицу. */
function likePattern(raw) {
  if (!raw) return null;
  const escaped = String(raw)
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
  return '%' + escaped + '%';
}

function adminListUsers({ search = null, status = null, limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const pattern = likePattern(search && String(search).trim().slice(0, 64));
  const st = status && ['active', 'blocked'].includes(status) ? status : null;

  return {
    users: stmtAdminUsers.all(pattern, pattern, pattern, st, st, safeLimit, safeOffset),
    total: stmtAdminUsersCount.get(pattern, pattern, pattern, st, st).total,
    limit: safeLimit,
    offset: safeOffset
  };
}

const stmtAdminUser = db.prepare(`
  SELECT id, email, username, phone, currency, balance, status, role,
         kyc_status, email_verified, two_factor_enabled, blocked_reason,
         failed_logins, locked_until, created_at, last_login_at
  FROM users WHERE id = ?
`);
const adminGetUser = id => stmtAdminUser.get(id);

const stmtSetUserStatus = db.prepare(`
  UPDATE users SET status = ?, blocked_reason = ? WHERE id = ?
`);
const setUserStatus = (id, status, reason) =>
  stmtSetUserStatus.run(status, reason || null, id).changes;


/* ═════════════════════════════════════════════
   УСТРОЙСТВА И ФИНАНСОВЫЕ ИТОГИ ИГРОКА
   (ЗАДАЧИ 1 и 2)
   ═════════════════════════════════════════════ */

/* Последние входы с разбором устройства. Данные лежат в meta
   события new_session — оно пишется при каждом успешном входе. */
const stmtUserSessionLog = db.prepare(`
  SELECT ts, meta FROM audit_log
  WHERE event = 'new_session' AND user_id = ?
  ORDER BY ts DESC
  LIMIT ?
`);

function userDeviceHistory(userId, limit = 5) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 5, 1), 50);
  return stmtUserSessionLog.all(userId, safeLimit).map(row => {
    let meta = {};
    try { meta = JSON.parse(row.meta) || {}; } catch (e) { /* битая запись */ }
    return {
      device: meta.device || 'desktop',
      browser: meta.browser || 'Other',
      os: meta.os || 'Other',
      created_at: row.ts
    };
  });
}

/* Итоги по деньгам. Считаем только completed: заявка в pending ещё
   может быть отклонена, и включать её в «выведено» нельзя. */
const stmtUserTotals = db.prepare(`
  SELECT
    (SELECT COALESCE(SUM(amount), 0) FROM transactions
       WHERE user_id = ? AND type = 'deposit' AND status = 'completed') AS totalDeposited,
    (SELECT COALESCE(SUM(amount), 0) FROM transactions
       WHERE user_id = ? AND type = 'withdrawal' AND status = 'completed') AS totalWithdrawn,
    (SELECT COALESCE(SUM(amount), 0) FROM bets
       WHERE user_id = ? AND status != 'cancelled') AS totalBets,
    (SELECT COALESCE(SUM(win), 0) FROM bets
       WHERE user_id = ? AND status != 'cancelled') AS totalWins
`);

function userTotals(userId) {
  return stmtUserTotals.get(userId, userId, userId, userId);
}

/* Транзакции для администратора — с фильтрами и именем игрока */
const stmtAdminTx = db.prepare(`
  SELECT t.id, t.user_id, u.email, t.type, t.amount, t.currency,
         t.method, t.status, t.note, t.created_at, t.updated_at
  FROM transactions t
  JOIN users u ON u.id = t.user_id
  WHERE (? IS NULL OR t.type = ?)
    AND (? IS NULL OR t.status = ?)
    AND (? IS NULL OR t.created_at >= ?)
    AND (? IS NULL OR t.created_at <= ?)
  ORDER BY t.created_at DESC, t.id DESC
  LIMIT ? OFFSET ?
`);

const stmtAdminTxCount = db.prepare(`
  SELECT COUNT(*) AS total FROM transactions t
  WHERE (? IS NULL OR t.type = ?)
    AND (? IS NULL OR t.status = ?)
    AND (? IS NULL OR t.created_at >= ?)
    AND (? IS NULL OR t.created_at <= ?)
`);

function adminListTransactions({ type = null, status = null, from = null, to = null,
                                 limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const args = [type, type, status, status, from, from, to, to];
  return {
    transactions: stmtAdminTx.all(...args, safeLimit, safeOffset),
    total: stmtAdminTxCount.get(...args).total,
    limit: safeLimit,
    offset: safeOffset
  };
}

const stmtGetTx = db.prepare(`SELECT * FROM transactions WHERE id = ?`);
const getTransaction = id => stmtGetTx.get(id);

const stmtSetTxStatus = db.prepare(`
  UPDATE transactions SET status = ?, note = ?, updated_at = ? WHERE id = ? AND status IN ('pending','hold')
`);

/* Отклонение вывода возвращает деньги: при создании заявки они уже
   были списаны с баланса, иначе игрок вывел бы одну сумму дважды. */
const rejectWithdrawalTx = db.transaction((txId, reason, adminId) => {
  const tx = stmtGetTx.get(txId);
  if (!tx) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  if (!['pending', 'hold'].includes(tx.status)) {
    throw Object.assign(new Error('NOT_PENDING'), { code: 'NOT_PENDING' });
  }
  stmtSetTxStatus.run('rejected', `admin:${adminId} ${reason || ''}`.slice(0, 500), Date.now(), txId);
  if (tx.type === 'withdrawal') stmtCreditBalance.run(tx.amount, tx.user_id);
  return tx;
});

const approveTransactionTx = db.transaction((txId, adminId) => {
  const tx = stmtGetTx.get(txId);
  if (!tx) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  if (!['pending', 'hold'].includes(tx.status)) {
    throw Object.assign(new Error('NOT_PENDING'), { code: 'NOT_PENDING' });
  }
  stmtSetTxStatus.run('completed', `admin:${adminId} approved`, Date.now(), txId);
  return tx;
});

/* Журнал аудита для администратора */
const stmtAuditList = db.prepare(`
  SELECT id, ts, level, event, user_id, ip_hash, meta
  FROM audit_log
  WHERE (? IS NULL OR event = ?)
    AND (? IS NULL OR ts >= ?)
    AND (? IS NULL OR ts <= ?)
  ORDER BY ts DESC, id DESC
  LIMIT ? OFFSET ?
`);
const stmtAuditCount = db.prepare(`
  SELECT COUNT(*) AS total FROM audit_log
  WHERE (? IS NULL OR event = ?)
    AND (? IS NULL OR ts >= ?)
    AND (? IS NULL OR ts <= ?)
`);
const stmtAuditEvents = db.prepare(`
  SELECT DISTINCT event FROM audit_log ORDER BY event LIMIT 200
`);

function adminListAudit({ action = null, from = null, to = null, limit = 50, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  const args = [action, action, from, from, to, to];
  return {
    entries: stmtAuditList.all(...args, safeLimit, safeOffset),
    total: stmtAuditCount.get(...args).total,
    events: stmtAuditEvents.all().map(r => r.event),
    limit: safeLimit,
    offset: safeOffset
  };
}

/* KYC для администратора */
const stmtKycQueue = db.prepare(`
  SELECT k.id, k.user_id, u.email, k.doc_type, k.status, k.created_at, k.reviewed_at
  FROM kyc_submissions k JOIN users u ON u.id = k.user_id
  WHERE (? IS NULL OR k.status = ?)
  ORDER BY k.created_at DESC LIMIT ? OFFSET ?
`);
function adminListKyc({ status = null, limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  return stmtKycQueue.all(status, status, safeLimit, Math.max(parseInt(offset, 10) || 0, 0));
}
const stmtKycById = db.prepare(`SELECT * FROM kyc_submissions WHERE id = ?`);
const getKycSubmission = id => stmtKycById.get(id);
const stmtKycLatestPending = db.prepare(`
  SELECT * FROM kyc_submissions WHERE user_id = ? AND status = 'pending'
  ORDER BY created_at DESC LIMIT 1
`);
const latestPendingKyc = userId => stmtKycLatestPending.get(userId);

/* Бонусы */
const stmtBonusList = db.prepare(`SELECT * FROM bonuses ORDER BY id DESC`);
const stmtBonusCreate = db.prepare(`
  INSERT INTO bonuses (name, type, amount, wagering, min_deposit, promo_code, expires_at, active, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const stmtBonusUpdate = db.prepare(`
  UPDATE bonuses SET name = ?, type = ?, amount = ?, wagering = ?,
    min_deposit = ?, promo_code = ?, expires_at = ?, active = ? WHERE id = ?
`);
const stmtBonusDelete = db.prepare(`DELETE FROM bonuses WHERE id = ?`);
const stmtBonusById = db.prepare(`SELECT * FROM bonuses WHERE id = ?`);
const stmtBonusActive = db.prepare(`
  SELECT id, name, type, amount, wagering, min_deposit, expires_at
  FROM bonuses WHERE active = 1 ORDER BY id DESC
`);

const listBonuses = () => stmtBonusList.all();
const activeBonuses = () => stmtBonusActive.all();
const getBonus = id => stmtBonusById.get(id);
const createBonus = b => stmtBonusCreate.run(b.name, b.type, b.amount, b.wagering,
  b.minDeposit, b.promoCode || null, b.expiresAt || null, b.active ? 1 : 0, Date.now()).lastInsertRowid;
const updateBonus = (id, b) => stmtBonusUpdate.run(b.name, b.type, b.amount, b.wagering,
  b.minDeposit, b.promoCode || null, b.expiresAt || null, b.active ? 1 : 0, id).changes;
const deleteBonus = id => stmtBonusDelete.run(id).changes;

const stmtUserBonuses = db.prepare(`
  SELECT ub.id, ub.amount, ub.wagered, ub.required, ub.status, ub.granted_at, ub.expires_at,
         b.name, b.type
  FROM user_bonuses ub JOIN bonuses b ON b.id = ub.bonus_id
  WHERE ub.user_id = ? ORDER BY ub.granted_at DESC
`);
const userBonuses = userId => stmtUserBonuses.all(userId);

/* Турниры */
const stmtTournList = db.prepare(`SELECT * FROM tournaments ORDER BY start_at DESC`);
const stmtTournById = db.prepare(`SELECT * FROM tournaments WHERE id = ?`);
const stmtTournCurrent = db.prepare(`
  SELECT * FROM tournaments
  WHERE active = 1 AND start_at <= ? AND end_at > ?
  ORDER BY end_at ASC LIMIT 1
`);
const stmtTournUpcoming = db.prepare(`
  SELECT * FROM tournaments WHERE active = 1 AND start_at > ?
  ORDER BY start_at ASC LIMIT 5
`);
const stmtTournCreate = db.prepare(`
  INSERT INTO tournaments (name, prize_pool, currency, start_at, end_at, active, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
const stmtTournUpdate = db.prepare(`
  UPDATE tournaments SET name = ?, prize_pool = ?, currency = ?,
    start_at = ?, end_at = ?, active = ? WHERE id = ?
`);
const stmtLeaderboard = db.prepare(`
  SELECT ts.user_id, COALESCE(u.username, 'Игрок') AS username, ts.points
  FROM tournament_scores ts JOIN users u ON u.id = ts.user_id
  WHERE ts.tournament_id = ?
  ORDER BY ts.points DESC, ts.user_id ASC
  LIMIT ?
`);

const listTournaments = () => stmtTournList.all();
const getTournament = id => stmtTournById.get(id);
const currentTournament = () => { const now = Date.now(); return stmtTournCurrent.get(now, now); };
const upcomingTournaments = () => stmtTournUpcoming.all(Date.now());
const createTournament = t => stmtTournCreate.run(t.name, t.prizePool, t.currency || 'RUB',
  t.startAt, t.endAt, t.active ? 1 : 0, Date.now()).lastInsertRowid;
const updateTournament = (id, t) => stmtTournUpdate.run(t.name, t.prizePool, t.currency || 'RUB',
  t.startAt, t.endAt, t.active ? 1 : 0, id).changes;
const leaderboard = (tournamentId, limit = 10) =>
  stmtLeaderboard.all(tournamentId, Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100));


/* ═════════════════════════════════════════════
   УЧАСТИЕ В ТУРНИРАХ И ВЫДАЧА БОНУСОВ
   ═════════════════════════════════════════════ */

/* Запись в таблицу очков и есть участие. ON CONFLICT DO NOTHING:
   повторное нажатие «Участвовать» не должно обнулять набранные очки. */
const stmtJoinTournament = db.prepare(`
  INSERT INTO tournament_scores (tournament_id, user_id, points, updated_at)
  VALUES (?, ?, 0, ?)
  ON CONFLICT(tournament_id, user_id) DO NOTHING
`);

const stmtIsParticipant = db.prepare(`
  SELECT 1 AS yes FROM tournament_scores WHERE tournament_id = ? AND user_id = ?
`);

const stmtParticipantCount = db.prepare(`
  SELECT COUNT(*) AS c FROM tournament_scores WHERE tournament_id = ?
`);

function joinTournament(tournamentId, userId) {
  const already = Boolean(stmtIsParticipant.get(tournamentId, userId));
  stmtJoinTournament.run(tournamentId, userId, Date.now());
  return { joined: !already, already };
}

const isParticipant = (tournamentId, userId) =>
  Boolean(stmtIsParticipant.get(tournamentId, userId));
const participantCount = tournamentId => stmtParticipantCount.get(tournamentId).c;

/* ── Промокоды ──────────────────────────────────────────────────
   Сравнение регистронезависимое: игрок вводит код руками и почти
   наверняка не попадёт в тот регистр, в котором его завели. */
const stmtBonusByPromo = db.prepare(`
  SELECT * FROM bonuses
  WHERE active = 1
    AND promo_code IS NOT NULL
    AND UPPER(promo_code) = UPPER(?)
    AND (expires_at IS NULL OR expires_at > ?)
`);
const findBonusByPromo = code => stmtBonusByPromo.get(String(code), Date.now());

const stmtActiveBonusById = db.prepare(`
  SELECT * FROM bonuses WHERE id = ? AND active = 1
`);
const findActiveBonus = id => stmtActiveBonusById.get(id);

const stmtUserHasBonus = db.prepare(`
  SELECT 1 AS yes FROM user_bonuses
  WHERE user_id = ? AND bonus_id = ? AND status IN ('active', 'completed')
`);
const userHasBonus = (userId, bonusId) =>
  Boolean(stmtUserHasBonus.get(userId, bonusId));

const stmtGrantBonus = db.prepare(`
  INSERT INTO user_bonuses (user_id, bonus_id, amount, wagered, required, status, granted_at, expires_at)
  VALUES (?, ?, ?, 0, ?, 'active', ?, ?)
`);

/**
 * Выдаёт бонус игроку.
 * ⚠️ На бонусный баланс сумма НЕ зачисляется: отдельного бонусного
 * кошелька в схеме нет, а класть бонус на основной баланс нельзя —
 * его тут же выведут, минуя отыгрыш. Пока это учёт обязательства,
 * а не деньги.
 */
const grantBonusTx = db.transaction((userId, bonus) => {
  if (userHasBonus(userId, bonus.id)) {
    throw Object.assign(new Error('ALREADY_GRANTED'), { code: 'ALREADY_GRANTED' });
  }
  // Требуемый оборот = сумма бонуса × вейджер
  const required = bonus.amount * (bonus.wagering || 0);
  const info = stmtGrantBonus.run(
    userId, bonus.id, bonus.amount, required, Date.now(), bonus.expires_at || null
  );
  return info.lastInsertRowid;
});


/* ═════════════════════════════════════════════
   ОТПЕЧАТКИ УСТРОЙСТВ (БЛОК 1)
   ═════════════════════════════════════════════
   ⚠️ Отпечаток приходит с клиента и подделывается: сменить его —
   вопрос одной строки в консоли. Это инструмент выявления
   мультиаккаунтинга у обычных игроков, а не защита от
   мотивированного нарушителя. Автоматически по нему ничего не
   блокируем — только помечаем и показываем администратору. */

const stmtTouchFingerprint = db.prepare(`
  INSERT INTO device_fingerprints (fingerprint_hash, user_id, first_seen, last_seen)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(fingerprint_hash, user_id) DO UPDATE SET last_seen = excluded.last_seen
`);

const stmtAccountsOnDevice = db.prepare(`
  SELECT COUNT(DISTINCT user_id) AS c FROM device_fingerprints WHERE fingerprint_hash = ?
`);

const stmtDeviceAccounts = db.prepare(`
  SELECT d.user_id, d.first_seen, d.last_seen,
         u.email, u.username, u.status, u.balance, u.currency, u.created_at
  FROM device_fingerprints d
  JOIN users u ON u.id = d.user_id
  WHERE d.fingerprint_hash = ?
  ORDER BY d.last_seen DESC
`);

/** Есть ли среди аккаунтов устройства заблокированные. */
const stmtBlockedOnDevice = db.prepare(`
  SELECT COUNT(*) AS c
  FROM device_fingerprints d
  JOIN users u ON u.id = d.user_id
  WHERE d.fingerprint_hash = ? AND u.status = 'blocked'
`);

function touchFingerprint(hash, userId) {
  const now = Date.now();
  stmtTouchFingerprint.run(hash, userId, now, now);
}

const accountsOnDevice = hash => stmtAccountsOnDevice.get(hash).c;
const deviceAccounts = hash => stmtDeviceAccounts.all(hash);
const blockedAccountsOnDevice = hash => stmtBlockedOnDevice.get(hash).c;

/* ── Баны устройств ── */
const stmtIsDeviceBanned = db.prepare(`
  SELECT reason, banned_at FROM device_bans WHERE fingerprint_hash = ?
`);
const stmtBanDevice = db.prepare(`
  INSERT INTO device_bans (fingerprint_hash, reason, banned_at, banned_by)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(fingerprint_hash) DO UPDATE SET
    reason = excluded.reason, banned_at = excluded.banned_at, banned_by = excluded.banned_by
`);
const stmtUnbanDevice = db.prepare(`DELETE FROM device_bans WHERE fingerprint_hash = ?`);

const isDeviceBanned = hash => (hash ? stmtIsDeviceBanned.get(hash) || null : null);
const banDevice = (hash, reason, adminId) =>
  stmtBanDevice.run(hash, reason || null, Date.now(), adminId || null);
const unbanDevice = hash => stmtUnbanDevice.run(hash).changes > 0;

/* ── Список устройств для администратора ── */
const stmtDeviceList = db.prepare(`
  SELECT d.fingerprint_hash,
         COUNT(DISTINCT d.user_id) AS accounts,
         MAX(d.last_seen)          AS lastSeen,
         MIN(d.first_seen)         AS firstSeen,
         (SELECT COUNT(*) FROM device_bans b
            WHERE b.fingerprint_hash = d.fingerprint_hash) AS banned
  FROM device_fingerprints d
  GROUP BY d.fingerprint_hash
  HAVING (? IS NULL)
      OR (? = 'suspicious' AND accounts > 2)
      OR (? = 'banned' AND banned > 0)
  ORDER BY accounts DESC, lastSeen DESC
  LIMIT ? OFFSET ?
`);

const stmtDeviceCount = db.prepare(`
  SELECT COUNT(*) AS total FROM (
    SELECT d.fingerprint_hash,
           COUNT(DISTINCT d.user_id) AS accounts,
           (SELECT COUNT(*) FROM device_bans b
              WHERE b.fingerprint_hash = d.fingerprint_hash) AS banned
    FROM device_fingerprints d
    GROUP BY d.fingerprint_hash
    HAVING (? IS NULL)
        OR (? = 'suspicious' AND accounts > 2)
        OR (? = 'banned' AND banned > 0)
  )
`);

function listDevices({ filter = null, limit = 20, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
  // Фильтр только из белого списка: он подставляется в HAVING
  const f = ['suspicious', 'banned'].includes(filter) ? filter : null;
  return {
    devices: stmtDeviceList.all(f, f, f, safeLimit, safeOffset),
    total: stmtDeviceCount.get(f, f, f).total,
    limit: safeLimit,
    offset: safeOffset
  };
}

const stmtBannedDevices = db.prepare(`
  SELECT b.fingerprint_hash, b.reason, b.banned_at, b.banned_by,
         u.email AS bannedByEmail,
         (SELECT COUNT(DISTINCT d.user_id) FROM device_fingerprints d
            WHERE d.fingerprint_hash = b.fingerprint_hash) AS accounts
  FROM device_bans b
  LEFT JOIN users u ON u.id = b.banned_by
  ORDER BY b.banned_at DESC
  LIMIT ?
`);
const bannedDevices = (limit = 50) =>
  stmtBannedDevices.all(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));

/* ═════════════════════════════════════════════
   БОНУСНЫЕ ЗАЯВКИ (БЛОК 2)
   ═════════════════════════════════════════════ */

const stmtRecordClaim = db.prepare(`
  INSERT INTO bonus_claims (user_id, bonus_type, fingerprint_hash, ip_hash, claimed_at)
  VALUES (?, ?, ?, ?, ?)
`);
const recordBonusClaim = (userId, bonusType, fingerprintHash, ipHash) =>
  stmtRecordClaim.run(userId, bonusType, fingerprintHash || null,
                      ipHash || null, Date.now()).lastInsertRowid;

const stmtClaimsByFingerprint = db.prepare(`
  SELECT COUNT(*) AS c FROM bonus_claims
  WHERE fingerprint_hash = ? AND bonus_type = ?
`);
const stmtClaimsByIp = db.prepare(`
  SELECT COUNT(*) AS c FROM bonus_claims
  WHERE ip_hash = ? AND bonus_type = ? AND claimed_at >= ?
`);

const claimsByFingerprint = (hash, type) =>
  (hash ? stmtClaimsByFingerprint.get(hash, type).c : 0);

/** Заявки с одного IP за окно (по умолчанию сутки). */
const claimsByIp = (ipHash, type, windowMs = 24 * 60 * 60 * 1000) =>
  (ipHash ? stmtClaimsByIp.get(ipHash, type, Date.now() - windowMs).c : 0);

const stmtSetBonusFingerprint = db.prepare(`
  UPDATE users SET bonus_fingerprint = COALESCE(bonus_fingerprint, ?) WHERE id = ?
`);
const setBonusFingerprint = (userId, hash) =>
  (hash ? stmtSetBonusFingerprint.run(hash, userId) : null);

const stmtMarkFirstDeposit = db.prepare(`
  UPDATE users SET first_deposit_at = COALESCE(first_deposit_at, ?) WHERE id = ?
`);
const markFirstDeposit = (userId, at) => stmtMarkFirstDeposit.run(at || Date.now(), userId);

/* ═════════════════════════════════════════════
   СТАТИСТИКА БЕЗОПАСНОСТИ (АДМИНКА)
   ═════════════════════════════════════════════ */

const stmtSecurityCounts = db.prepare(`
  SELECT
    (SELECT COUNT(*) FROM audit_log
       WHERE event = 'login.failed' AND ts >= ?)            AS failedLogins,
    (SELECT COUNT(*) FROM audit_log
       WHERE event LIKE 'rate_limit%' AND ts >= ?)          AS rateLimited,
    (SELECT COUNT(*) FROM audit_log
       WHERE event LIKE '%honeypot%' AND ts >= ?)           AS honeypot,
    (SELECT COUNT(*) FROM audit_log
       WHERE event = 'bot.blocked' AND ts >= ?)             AS bots,
    (SELECT COUNT(*) FROM audit_log
       WHERE event = 'geo.blocked' AND ts >= ?)             AS geoBlocked,
    (SELECT COUNT(*) FROM device_bans)                      AS bannedDevices,
    (SELECT COUNT(*) FROM audit_log
       WHERE event = 'multi_account_detected' AND ts >= ?)  AS multiAccount
`);

function securityStats(sinceMs) {
  const since = sinceMs || (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  })();
  return { since, ...stmtSecurityCounts.get(since, since, since, since, since, since) };
}

/* События, требующие внимания: мультиаккаунт и срабатывания антифрода */
const stmtSuspiciousEvents = db.prepare(`
  SELECT a.id, a.ts, a.event, a.user_id, a.ip_hash, a.meta,
         u.email, u.username, u.status
  FROM audit_log a
  LEFT JOIN users u ON u.id = a.user_id
  WHERE a.event IN ('multi_account_detected', 'fraud_flag', 'security.device_banned_login')
    AND a.ts >= ?
  ORDER BY a.ts DESC
  LIMIT ?
`);

function suspiciousEvents({ days = 7, limit = 50 } = {}) {
  const safeDays = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const since = Date.now() - safeDays * 24 * 60 * 60 * 1000;
  return stmtSuspiciousEvents.all(since, safeLimit).map(row => {
    let meta = null;
    try { meta = row.meta ? JSON.parse(row.meta) : null; } catch (e) { /* битая запись */ }
    return { ...row, meta };
  });
}

/* Обращения в поддержку — считаем по событиям из клиентского журнала */
const stmtSupportStats = db.prepare(`
  SELECT event, COUNT(*) AS c FROM audit_log
  WHERE event LIKE 'support.%' AND ts >= ?
  GROUP BY event
  ORDER BY c DESC
`);

function supportStats(days = 30) {
  const safeDays = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
  const since = Date.now() - safeDays * 24 * 60 * 60 * 1000;
  const rows = stmtSupportStats.all(since);
  return {
    days: safeDays,
    total: rows.reduce((sum, r) => sum + r.c, 0),
    byType: rows.map(r => ({ type: r.event.replace('support.', ''), count: r.c }))
  };
}

/* ═════════════════════════════════════════════
   ЖУРНАЛ АУДИТА  (пункт 8)
   ═════════════════════════════════════════════ */

const stmtInsertAudit = db.prepare(`
  INSERT INTO audit_log (ts, level, event, user_id, ip_hash, session_id, meta, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

function writeAudit(entry) {
  stmtInsertAudit.run(
    entry.ts, entry.level, entry.event,
    entry.userId ?? null, entry.ipHash ?? null, entry.sessionId ?? null,
    entry.meta ? JSON.stringify(entry.meta) : null,
    Date.now()
  );
}

// Пакетная вставка — батчи с фронта приходят по 50 событий
const writeAuditBatch = db.transaction(entries => {
  for (const entry of entries) writeAudit(entry);
});


/* ═════════════════════════════════════════════
   БОНУСЫ И ТУРНИРЫ В АДМИНКЕ  (БЛОК 1)
   ═════════════════════════════════════════════ */

/* claimed_count считаем подзапросом, а не отдельным полем в bonuses:
   денормализованный счётчик рано или поздно разойдётся с фактом. */
const stmtAdminBonusList = db.prepare(`
  SELECT b.id, b.name, b.type, b.amount, b.wagering, b.min_deposit,
         b.max_win, b.promo_code, b.valid_from, b.expires_at, b.active, b.created_at,
         (SELECT COUNT(*) FROM user_bonuses ub WHERE ub.bonus_id = b.id) AS claimed_count
  FROM bonuses b
  ORDER BY b.id DESC
`);
const adminListBonuses = () => stmtAdminBonusList.all();

const stmtBonusExtra = db.prepare(`
  UPDATE bonuses SET max_win = ?, valid_from = ? WHERE id = ?
`);
const setBonusExtra = (id, maxWin, validFrom) =>
  stmtBonusExtra.run(Math.max(parseInt(maxWin, 10) || 0, 0), validFrom || null, id).changes;

/* Деактивация вместо DELETE: у бонуса есть выданные user_bonuses,
   физическое удаление оборвёт им историю и отчётность. */
const stmtBonusDeactivate = db.prepare(`UPDATE bonuses SET active = 0 WHERE id = ?`);
const deactivateBonus = id => stmtBonusDeactivate.run(id).changes;

const stmtBonusSetStatus = db.prepare(`
  UPDATE bonuses SET name = ?, wagering = ?, active = ? WHERE id = ?
`);
/** Правка из админки: меняются только название, вейджер и статус. */
const editBonus = (id, name, wagering, active) =>
  stmtBonusSetStatus.run(name, Math.max(parseInt(wagering, 10) || 0, 0), active ? 1 : 0, id).changes;

const stmtAdminTournList = db.prepare(`
  SELECT t.id, t.name, t.prize_pool, t.currency, t.start_at, t.end_at,
         t.status, t.active, t.game_types, t.created_at,
         (SELECT COUNT(*) FROM tournament_scores ts WHERE ts.tournament_id = t.id) AS players_count
  FROM tournaments t
  ORDER BY t.start_at DESC
`);
const adminListTournaments = () => stmtAdminTournList.all();

/* status и active держим согласованными: публичные маршруты читают
   active, админка — status. Рассинхрон означал бы турнир, видимый
   игрокам, но «завершённый» для оператора. */
const stmtTournStatus = db.prepare(`
  UPDATE tournaments SET status = ?, active = ? WHERE id = ?
`);
const TOURNAMENT_STATUSES = ['draft', 'active', 'finished'];
function setTournamentStatus(id, status) {
  if (!TOURNAMENT_STATUSES.includes(status)) return 0;
  return stmtTournStatus.run(status, status === 'active' ? 1 : 0, id).changes;
}

const stmtTournGameTypes = db.prepare(`UPDATE tournaments SET game_types = ? WHERE id = ?`);
const setTournamentGameTypes = (id, types) => stmtTournGameTypes.run(types || null, id).changes;

/** Лидерборд для админки — до 20 мест. */
const tournamentLeaderboard = (id, limit = 20) =>
  stmtLeaderboard.all(id, Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100));


/* ═════════════════════════════════════════════
   ПРОМОКОДЫ  (БЛОК 2)
   ═════════════════════════════════════════════ */

const stmtPromoList = db.prepare(`
  SELECT id, code, type, value, max_uses, used_count, valid_until,
         created_by, created_at, status
  FROM promo_codes ORDER BY id DESC LIMIT 500
`);
const listPromoCodes = () => stmtPromoList.all();

const stmtPromoCreate = db.prepare(`
  INSERT INTO promo_codes (code, type, value, max_uses, used_count, valid_until, created_by, created_at, status)
  VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'active')
`);
function createPromoCode(p) {
  return stmtPromoCreate.run(
    String(p.code).toUpperCase(), p.type, p.value,
    Math.max(parseInt(p.maxUses, 10) || 1, 1),
    p.validUntil || null, p.createdBy || null, Date.now()
  ).lastInsertRowid;
}

const stmtPromoDeactivate = db.prepare(`UPDATE promo_codes SET status = 'inactive' WHERE id = ?`);
const deactivatePromoCode = id => stmtPromoDeactivate.run(id).changes;

const stmtPromoById = db.prepare(`SELECT * FROM promo_codes WHERE id = ?`);
const getPromoCode = id => stmtPromoById.get(id);

/* Регистр не важен: код диктуют голосом и печатают как придётся. */
const stmtPromoByCode = db.prepare(`
  SELECT * FROM promo_codes WHERE UPPER(code) = UPPER(?)
`);
const findPromoCode = code => stmtPromoByCode.get(String(code));

const stmtPromoUsed = db.prepare(`
  SELECT 1 AS yes FROM promo_uses WHERE code_id = ? AND user_id = ?
`);
const promoUsedBy = (codeId, userId) => Boolean(stmtPromoUsed.get(codeId, userId));

const stmtPromoUse = db.prepare(`
  INSERT INTO promo_uses (code_id, user_id, used_at) VALUES (?, ?, ?)
`);
/* Счётчик увеличиваем условием used_count < max_uses прямо в UPDATE:
   проверка в коде проигрывает гонке, условие в запросе — нет. */
const stmtPromoBump = db.prepare(`
  UPDATE promo_codes SET used_count = used_count + 1
  WHERE id = ? AND used_count < max_uses AND status = 'active'
`);

/**
 * Погашает промокод. Возвращает { ok, reason }.
 * Вся проверка внутри транзакции: между «свободен» и «занят» не
 * должно быть промежутка, в который влезет второй запрос.
 */
const redeemPromoTx = db.transaction((userId, codeId) => {
  const bumped = stmtPromoBump.run(codeId).changes;
  if (!bumped) return { ok: false, reason: 'EXHAUSTED' };
  try {
    stmtPromoUse.run(codeId, userId, Date.now());
  } catch (err) {
    // UNIQUE(code_id, user_id) — этот игрок уже применял код
    throw Object.assign(new Error('ALREADY_USED'), { code: 'ALREADY_USED' });
  }
  return { ok: true };
});

const stmtPromoUses = db.prepare(`
  SELECT COUNT(*) AS c FROM promo_uses WHERE code_id = ?
`);
const promoUseCount = codeId => stmtPromoUses.get(codeId).c;


/* ═════════════════════════════════════════════
   VIP И КЕШБЕК  (БЛОК 3)
   ═════════════════════════════════════════════ */

const stmtAddWagered = db.prepare(`
  UPDATE users SET total_wagered = total_wagered + ? WHERE id = ?
`);
const stmtSetVip = db.prepare(`UPDATE users SET vip_level = ? WHERE id = ?`);
const stmtAddCashback = db.prepare(`
  UPDATE users SET cashback_pending = cashback_pending + ? WHERE id = ?
`);
const stmtVipRow = db.prepare(`
  SELECT id, vip_level, total_wagered, cashback_pending, balance, currency
  FROM users WHERE id = ?
`);

const addWagered = (userId, amountMinor) =>
  stmtAddWagered.run(Math.max(parseInt(amountMinor, 10) || 0, 0), userId).changes;
const setVipLevel = (userId, level) => stmtSetVip.run(Math.max(parseInt(level, 10) || 0, 0), userId).changes;
const addCashbackPending = (userId, amountMinor) =>
  stmtAddCashback.run(Math.max(parseInt(amountMinor, 10) || 0, 0), userId).changes;
const vipRow = userId => stmtVipRow.get(userId);

const stmtCashbackDue = db.prepare(`
  SELECT id, cashback_pending, currency FROM users
  WHERE cashback_pending > 0 AND status = 'active'
`);
const cashbackDue = () => stmtCashbackDue.all();

const stmtCashbackPayout = db.prepare(`
  INSERT INTO cashback_payouts (user_id, amount, period_end, paid_at) VALUES (?, ?, ?, ?)
`);
const stmtCashbackClear = db.prepare(`
  UPDATE users SET balance = balance + ?, cashback_pending = 0
  WHERE id = ? AND cashback_pending = ?
`);

/**
 * Выплата кешбека одному игроку.
 * Условие cashback_pending = ? в UPDATE обязательно: между чтением
 * суммы и выплатой игрок мог сделать ставку и накопить ещё — без
 * условия эта добавка молча пропала бы.
 */
const payCashbackTx = db.transaction((userId, amount, periodEnd, currency) => {
  const now = Date.now();
  const applied = stmtCashbackClear.run(amount, userId, amount).changes;
  if (!applied) return { ok: false, reason: 'CHANGED' };
  stmtCashbackPayout.run(userId, amount, periodEnd, now);
  stmtInsertTx.run(userId, 'bonus', amount, currency || 'RUB', 'cashback', 'completed',
    'cashback:' + userId + ':' + periodEnd, 'Еженедельный кешбек', now);
  return { ok: true };
});

const stmtCashbackHistory = db.prepare(`
  SELECT id, amount, period_end, paid_at FROM cashback_payouts
  WHERE user_id = ? ORDER BY paid_at DESC LIMIT 20
`);
const cashbackHistory = userId => stmtCashbackHistory.all(userId);


/* ═════════════════════════════════════════════
   РЕФЕРАЛЬНАЯ ПРОГРАММА  (БЛОК 4)
   ═════════════════════════════════════════════ */

const stmtUserByRefCode = db.prepare(`
  SELECT id, username, email, status FROM users WHERE referral_code = ?
`);
const findUserByRefCode = code => stmtUserByRefCode.get(String(code).toUpperCase());

const stmtSetRefCode = db.prepare(`UPDATE users SET referral_code = ? WHERE id = ?`);
const setReferralCode = (userId, code) => stmtSetRefCode.run(code, userId).changes;

const stmtSetReferrer = db.prepare(`
  UPDATE users SET referred_by = ? WHERE id = ? AND referred_by IS NULL
`);
const setReferrer = (userId, referrerId) => stmtSetReferrer.run(referrerId, userId).changes;

const stmtRefCode = db.prepare(`SELECT referral_code, referral_earnings, referred_by FROM users WHERE id = ?`);
const referralRow = userId => stmtRefCode.get(userId);

/* deposited берём из транзакций, а не из users.balance: баланс
   показывает остаток, а пригласившего интересует принесённое. */
const stmtReferralList = db.prepare(`
  SELECT u.id, COALESCE(u.username, 'Игрок') AS username, u.created_at, u.first_deposit_at,
         COALESCE((SELECT SUM(t.amount) FROM transactions t
                   WHERE t.user_id = u.id AND t.type = 'deposit' AND t.status = 'completed'), 0) AS deposited
  FROM users u
  WHERE u.referred_by = ?
  ORDER BY u.created_at DESC
  LIMIT 200
`);
const listReferrals = referrerId => stmtReferralList.all(referrerId);

const stmtRefPayout = db.prepare(`
  INSERT INTO referral_payouts (referrer_id, referee_id, amount, trigger, paid_at)
  VALUES (?, ?, ?, ?, ?)
`);
const stmtRefEarn = db.prepare(`
  UPDATE users SET balance = balance + ?, referral_earnings = referral_earnings + ?
  WHERE id = ?
`);
const stmtRefPaidFor = db.prepare(`
  SELECT 1 AS yes FROM referral_payouts
  WHERE referrer_id = ? AND referee_id = ? AND trigger = ?
`);

/**
 * Начисление рефереру. Возвращает { ok, reason }.
 * Повторную выплату за то же событие отсекаем проверкой в той же
 * транзакции: депозит могут провести дважды при ретрае.
 */
const payReferralTx = db.transaction((referrerId, refereeId, amount, trigger) => {
  if (amount <= 0) return { ok: false, reason: 'ZERO' };
  if (stmtRefPaidFor.get(referrerId, refereeId, trigger)) {
    return { ok: false, reason: 'ALREADY_PAID' };
  }
  const now = Date.now();
  const referrer = stmtVipRow.get(referrerId);
  if (!referrer) return { ok: false, reason: 'NO_REFERRER' };

  stmtRefEarn.run(amount, amount, referrerId);
  stmtRefPayout.run(referrerId, refereeId, amount, trigger, now);
  stmtInsertTx.run(referrerId, 'bonus', amount, referrer.currency || 'RUB', 'referral',
    'completed', 'ref:' + trigger + ':' + refereeId, 'Реферальное вознаграждение', now);
  return { ok: true };
});

const stmtRefEarnings = db.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
  FROM referral_payouts WHERE referrer_id = ?
`);
const referralEarnings = referrerId => stmtRefEarnings.get(referrerId);


/* ═════════════════════════════════════════════
   ПАРАЛЛЕЛЬНЫЕ СЕССИИ  (БЛОК 5)
   ═════════════════════════════════════════════ */

/* Считаем по журналу входов, а не по таблице сессий: сессия живёт
   до истечения куки, а нас интересуют именно входы за сутки —
   пять входов подряд с разных мест выглядят как переданный пароль. */
const stmtActiveSessionCount = db.prepare(`
  SELECT COUNT(*) AS c FROM audit_log
  WHERE user_id = ? AND event = 'session.created' AND ts > ?
`);
const DAY_MS = 24 * 60 * 60 * 1000;
const countActiveSessions = userId =>
  stmtActiveSessionCount.get(userId, Date.now() - DAY_MS).c;

const stmtConcurrentUsers = db.prepare(`
  SELECT COUNT(*) AS c FROM (
    SELECT user_id FROM audit_log
    WHERE event = 'session.created' AND ts > ? AND user_id IS NOT NULL
    GROUP BY user_id HAVING COUNT(*) > ?
  )
`);
const concurrentSessionUsers = (threshold = 3) =>
  stmtConcurrentUsers.get(Date.now() - DAY_MS, Math.max(parseInt(threshold, 10) || 3, 1)).c;


/* ═════════════════════════════════════════════
   ЛИМИТЫ ВЫВОДА  (БЛОК 10)
   ═════════════════════════════════════════════ */

/* hold считаем наравне с completed и pending: заявка на удержании
   всё ещё претендует на деньги, и не учесть её — значит позволить
   обойти суточный лимит серией зависших заявок. */
const stmtWithdrawToday = db.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
  WHERE user_id = ? AND type = 'withdrawal'
    AND status IN ('pending', 'completed', 'hold')
    AND created_at > ?
`);
const withdrawalToday = userId =>
  stmtWithdrawToday.get(userId, Date.now() - DAY_MS).total;


/* ═════════════════════════════════════════════
   МОНИТОРИНГ  (БЛОК 8)
   ═════════════════════════════════════════════ */

/* Считаем по всей платформе, а не по игроку: подбор паролей идёт
   по списку аккаунтов, и на каждом отдельно порог не сработает. */
const stmtFailedSince = db.prepare(`
  SELECT COUNT(*) AS c FROM audit_log WHERE event = 'login.failed' AND ts > ?
`);
const failedLoginsSince = since => stmtFailedSince.get(since).c;


/* ═════════════════════════════════════════════ */

module.exports = {
  db,
  createUser, findUserByEmail, findUserByPhone, findUserById,
  bumpFailedLogins, lockUser, resetFailedLogins,
  saveLimits, getLimits, setPendingRaise,
  placeBetTx, spentToday, listBets, betGames, settleBetTx, flagBet, recentBets,
  searchGames,
  writeAudit, writeAuditBatch,

  // Кошелёк и транзакции
  depositTx, withdrawTx, adjustBalanceTx, listTransactions, lastDepositAt,

  // Токены сброса пароля и подтверждения email
  createResetToken, findResetToken, applyPasswordResetTx,
  createVerifyToken, findVerifyToken, lastVerifySentAt, markVerifiedTx,

  // 2FA
  set2fa, findUserFull,

  // KYC
  createKycSubmission, latestKyc, pendingKycCount, reviewKycTx,

  // Профиль и сессии
  turnover, updateProfile, listUserSessions, deleteUserSession,
  countUserSessions, trimUserSessions,

  // Настройки платформы
  allSettings, getSetting, setSetting,

  // Администрирование (ШАГ 15)
  adminStats, ggrSeries, adminListUsers, adminGetUser, setUserStatus,
  userDeviceHistory, userTotals,
  adminListTransactions, getTransaction, approveTransactionTx, rejectWithdrawalTx,
  adminListAudit, adminListKyc, getKycSubmission, latestPendingKyc,
  listBonuses, activeBonuses, getBonus, createBonus, updateBonus, deleteBonus, userBonuses,
  listTournaments, getTournament, currentTournament, upcomingTournaments,
  createTournament, updateTournament, leaderboard,
  joinTournament, isParticipant, participantCount,

  // Отпечатки устройств (БЛОК 1)
  touchFingerprint, accountsOnDevice, deviceAccounts, blockedAccountsOnDevice,
  isDeviceBanned, banDevice, unbanDevice, listDevices, bannedDevices,

  // Бонусхантинг (БЛОК 2)
  recordBonusClaim, claimsByFingerprint, claimsByIp,
  setBonusFingerprint, markFirstDeposit,

  // Статистика безопасности и поддержки
  securityStats, suspiciousEvents, supportStats,
  findBonusByPromo, findActiveBonus, userHasBonus, grantBonusTx,

  // Бонусы и турниры в админке (БЛОК 1)
  adminListBonuses, setBonusExtra, deactivateBonus, editBonus,
  adminListTournaments, setTournamentStatus, setTournamentGameTypes,
  tournamentLeaderboard, TOURNAMENT_STATUSES,

  // Промокоды (БЛОК 2)
  listPromoCodes, createPromoCode, deactivatePromoCode, getPromoCode,
  findPromoCode, promoUsedBy, redeemPromoTx, promoUseCount,

  // VIP и кешбек (БЛОК 3)
  addWagered, setVipLevel, addCashbackPending, vipRow,
  cashbackDue, payCashbackTx, cashbackHistory,

  // Рефералы (БЛОК 4)
  findUserByRefCode, setReferralCode, setReferrer, referralRow,
  listReferrals, payReferralTx, referralEarnings,

  // Параллельные сессии (БЛОК 5)
  countActiveSessions, concurrentSessionUsers,

  // Мониторинг (БЛОК 8)
  failedLoginsSince,

  // Лимиты вывода (БЛОК 10)
  withdrawalToday
};
