/* ══════════════════════════════════════════════════════════════════
   МИГРАЦИИ СХЕМЫ
   ──────────────────────────────────────────────────────────────────
   Зачем отдельный механизм, а не просто db.exec() при старте:
   CREATE TABLE IF NOT EXISTS не добавляет колонки в уже созданную
   таблицу. users существует и с данными — шесть новых колонок
   требуют ALTER TABLE, а его нельзя выполнять повторно.

   Применённые версии пишем в schema_version. Каждая миграция
   выполняется один раз и в транзакции: упала на середине —
   откатилась целиком, полусхемы не остаётся.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');

/**
 * Реферальный код: 8 символов base36 — часть от id, часть случайная.
 * Id один не годится: коды получились бы предсказуемыми и по чужому
 * коду можно было бы перебрать всех рефереров. Случайность одна тоже
 * не годится: без привязки к id растёт шанс коллизии.
 */
function makeReferralCode(userId) {
  const fromId = Number(userId || 0).toString(36).toUpperCase().slice(-3).padStart(3, '0');
  const random = crypto.randomBytes(8).toString('hex');
  let tail = '';
  for (let i = 0; i < 5; i++) {
    tail += parseInt(random.slice(i * 2, i * 2 + 2), 16).toString(36).toUpperCase().slice(-1);
  }
  return fromId + tail;
}

/** Есть ли колонка в таблице. ALTER TABLE ADD COLUMN не умеет IF NOT EXISTS. */
function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all()
    .some(c => c.name === column);
}

function addColumn(db, table, column, definition) {
  if (hasColumn(db, table, column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

const MIGRATIONS = [
  {
    version: 1,
    name: 'Кошелёк, верификация, KYC, турниры, бонусы, настройки',
    up(db) {
      db.exec(`
        /* Журнал движения денег. Баланс пользователя должен быть
           выводим отсюда, а не жить отдельным числом без истории. */
        CREATE TABLE IF NOT EXISTS transactions (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    INTEGER NOT NULL,
          type       TEXT    NOT NULL CHECK (type IN ('deposit','withdrawal','bet','win','bonus','adjustment')),
          amount     INTEGER NOT NULL,              -- минорные единицы (копейки)
          currency   TEXT    NOT NULL DEFAULT 'RUB',
          method     TEXT,
          status     TEXT    NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending','completed','rejected','hold')),
          reference  TEXT,                          -- ключ идемпотентности
          note       TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_tx_user   ON transactions(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tx_status ON transactions(status);
        /* Повтор запроса при обрыве связи не должен начислять дважды */
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_reference
          ON transactions(reference) WHERE reference IS NOT NULL;

        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    INTEGER NOT NULL,
          token_hash TEXT    NOT NULL UNIQUE,       -- храним только хеш
          expires_at INTEGER NOT NULL,
          used       INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_prt_user ON password_reset_tokens(user_id);

        CREATE TABLE IF NOT EXISTS email_verifications (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL,
          token_hash  TEXT    NOT NULL UNIQUE,
          expires_at  INTEGER NOT NULL,
          verified_at INTEGER,
          created_at  INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_ev_user ON email_verifications(user_id);

        CREATE TABLE IF NOT EXISTS kyc_submissions (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL,
          doc_type    TEXT    NOT NULL,
          file_path   TEXT    NOT NULL,
          file_hash   TEXT,
          status      TEXT    NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending','approved','rejected')),
          reason      TEXT,
          reviewed_at INTEGER,
          reviewer_id INTEGER,
          created_at  INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_kyc_user   ON kyc_submissions(user_id);
        CREATE INDEX IF NOT EXISTS idx_kyc_status ON kyc_submissions(status);

        CREATE TABLE IF NOT EXISTS platform_settings (
          key        TEXT PRIMARY KEY,
          value      TEXT,
          updated_at INTEGER,
          updated_by INTEGER
        );

        CREATE TABLE IF NOT EXISTS tournaments (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          name       TEXT    NOT NULL,
          prize_pool INTEGER NOT NULL DEFAULT 0,
          currency   TEXT    NOT NULL DEFAULT 'RUB',
          start_at   INTEGER NOT NULL,
          end_at     INTEGER NOT NULL,
          active     INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_tourn_active ON tournaments(active, end_at);

        /* Очки участников турнира — без них лидерборд не построить */
        CREATE TABLE IF NOT EXISTS tournament_scores (
          tournament_id INTEGER NOT NULL,
          user_id       INTEGER NOT NULL,
          points        INTEGER NOT NULL DEFAULT 0,
          updated_at    INTEGER,
          PRIMARY KEY (tournament_id, user_id),
          FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS bonuses (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          name        TEXT    NOT NULL,
          type        TEXT    NOT NULL,
          amount      INTEGER NOT NULL DEFAULT 0,
          wagering    INTEGER NOT NULL DEFAULT 0,
          min_deposit INTEGER NOT NULL DEFAULT 0,
          promo_code  TEXT,
          expires_at  INTEGER,
          active      INTEGER NOT NULL DEFAULT 1,
          created_at  INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_bonus_active ON bonuses(active);

        /* Выданные бонусы с прогрессом отыгрыша */
        CREATE TABLE IF NOT EXISTS user_bonuses (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id     INTEGER NOT NULL,
          bonus_id    INTEGER NOT NULL,
          amount      INTEGER NOT NULL DEFAULT 0,
          wagered     INTEGER NOT NULL DEFAULT 0,
          required    INTEGER NOT NULL DEFAULT 0,
          status      TEXT    NOT NULL DEFAULT 'active'
                              CHECK (status IN ('active','completed','expired','cancelled')),
          granted_at  INTEGER NOT NULL,
          expires_at  INTEGER,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (bonus_id) REFERENCES bonuses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_ub_user ON user_bonuses(user_id, status);
      `);

      // Новые колонки users — по одной, с проверкой наличия
      const added = [];
      const cols = [
        ['role',               "TEXT NOT NULL DEFAULT 'user'"],
        ['email_verified',     'INTEGER NOT NULL DEFAULT 0'],
        ['kyc_status',         "TEXT NOT NULL DEFAULT 'unverified'"],
        ['two_factor_secret',  'TEXT'],
        ['two_factor_enabled', 'INTEGER NOT NULL DEFAULT 0'],
        ['blocked_reason',     'TEXT']
      ];
      for (const [name, def] of cols) {
        if (addColumn(db, 'users', name, def)) added.push(name);
      }
      // balance уже есть в исходной схеме — добавляем только если базе её нет
      if (addColumn(db, 'users', 'balance', 'INTEGER NOT NULL DEFAULT 0')) {
        added.push('balance');
      }

      db.exec(`CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)`);

      return added.length ? 'добавлены колонки users: ' + added.join(', ')
                          : 'колонки users уже на месте';
    }
  },

  {
    version: 2,
    name: 'Результат ставки и связь со ставкой турнира',
    up(db) {
      const added = [];
      // Ставка должна уметь завершаться: до этого статус навсегда 'placed'
      if (addColumn(db, 'bets', 'win', 'INTEGER NOT NULL DEFAULT 0')) added.push('win');
      if (addColumn(db, 'bets', 'settled_at', 'INTEGER')) added.push('settled_at');
      if (addColumn(db, 'bets', 'flagged', 'INTEGER NOT NULL DEFAULT 0')) added.push('flagged');
      return added.length ? 'добавлены колонки bets: ' + added.join(', ')
                          : 'колонки bets уже на месте';
    }
  },

  {
    version: 4,
    name: 'Отображаемое имя пользователя',
    up(db) {
      if (!addColumn(db, 'users', 'username', 'TEXT')) return 'колонка уже есть';
      /* Существующим заполняем частью email до @ — иначе в интерфейсе
         у старых аккаунтов имя будет пустым. */
      db.exec(`
        UPDATE users
        SET username = substr(email, 1, instr(email, '@') - 1)
        WHERE username IS NULL AND instr(email, '@') > 1
      `);
      return 'добавлена users.username, заполнена из email';
    }
  },

  {
    version: 5,
    name: 'Дата рождения для проверки 18+',
    up(db) {
      if (!addColumn(db, 'users', 'birthdate', 'TEXT')) return 'колонка уже есть';
      /* Существующим аккаунтам ставим NULL: задним числом дату не
         восстановить. Проверка 18+ применяется к новым регистрациям,
         а старых надо будет допросить при верификации личности. */
      return 'добавлена users.birthdate (у существующих NULL)';
    }
  },

  {
    version: 6,
    name: 'Отпечатки устройств, баны и учёт бонусов',
    up(db) {
      db.exec(`
        /* Отпечаток устройства. UNIQUE(hash, user_id): одно устройство
           у одного игрока — одна строка, но связь остаётся многие-ко-многим,
           и по хешу видно все аккаунты с этой машины. */
        CREATE TABLE IF NOT EXISTS device_fingerprints (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          fingerprint_hash TEXT    NOT NULL,
          user_id          INTEGER NOT NULL,
          first_seen       INTEGER NOT NULL,
          last_seen        INTEGER NOT NULL,
          UNIQUE(fingerprint_hash, user_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_fp_hash ON device_fingerprints(fingerprint_hash);
        CREATE INDEX IF NOT EXISTS idx_fp_user ON device_fingerprints(user_id);

        CREATE TABLE IF NOT EXISTS device_bans (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          fingerprint_hash TEXT    NOT NULL UNIQUE,
          reason           TEXT,
          banned_at        INTEGER NOT NULL,
          banned_by        INTEGER
        );

        /* Журнал выданных бонусов с привязкой к устройству и IP.
           Нужен, чтобы поймать один и тот же бонус, полученный
           с одной машины на разные аккаунты. */
        CREATE TABLE IF NOT EXISTS bonus_claims (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id          INTEGER NOT NULL,
          bonus_type       TEXT    NOT NULL,
          fingerprint_hash TEXT,
          ip_hash          TEXT,
          claimed_at       INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_claims_fp   ON bonus_claims(fingerprint_hash, bonus_type);
        CREATE INDEX IF NOT EXISTS idx_claims_ip   ON bonus_claims(ip_hash, bonus_type);
        CREATE INDEX IF NOT EXISTS idx_claims_user ON bonus_claims(user_id);
      `);

      const added = [];
      // Отпечаток на момент активации первого бонуса
      if (addColumn(db, 'users', 'bonus_fingerprint', 'TEXT')) added.push('bonus_fingerprint');
      // Момент первого депозита — нужен для оценки скорости бонусхантера
      if (addColumn(db, 'users', 'first_deposit_at', 'INTEGER')) added.push('first_deposit_at');

      return 'таблицы устройств и бонусных заявок' +
        (added.length ? ', колонки users: ' + added.join(', ') : '');
    }
  },

  {
    version: 7,
    name: 'Промокоды',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS promo_codes (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          code        TEXT    NOT NULL UNIQUE,
          type        TEXT    NOT NULL,
          value       INTEGER NOT NULL,
          max_uses    INTEGER NOT NULL DEFAULT 1,
          used_count  INTEGER NOT NULL DEFAULT 0,
          valid_until INTEGER,
          created_by  INTEGER,
          created_at  INTEGER NOT NULL,
          status      TEXT    NOT NULL DEFAULT 'active'
        );
        CREATE INDEX IF NOT EXISTS idx_promo_status ON promo_codes(status);

        /* UNIQUE(code_id, user_id) — единственная надёжная защита от
           повторного применения: проверка в коде проигрывает гонке
           двух одновременных запросов, ограничение в схеме — нет. */
        CREATE TABLE IF NOT EXISTS promo_uses (
          id      INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          code_id INTEGER NOT NULL REFERENCES promo_codes(id),
          user_id INTEGER NOT NULL REFERENCES users(id),
          used_at INTEGER NOT NULL,
          UNIQUE(code_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_promo_uses_user ON promo_uses(user_id);
      `);
      return 'таблицы promo_codes и promo_uses';
    }
  },

  {
    version: 8,
    name: 'VIP-уровни и кешбек',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS cashback_payouts (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    INTEGER NOT NULL REFERENCES users(id),
          amount     INTEGER NOT NULL,
          period_end INTEGER NOT NULL,
          paid_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cashback_user ON cashback_payouts(user_id, paid_at);
      `);

      const added = [];
      const cols = [
        ['vip_level',        'INTEGER NOT NULL DEFAULT 0'],
        ['total_wagered',    'INTEGER NOT NULL DEFAULT 0'],
        ['cashback_pending', 'INTEGER NOT NULL DEFAULT 0']
      ];
      for (const [name, def] of cols) {
        if (addColumn(db, 'users', name, def)) added.push(name);
      }

      /* Уже сыгранным аккаунтам восстанавливаем оборот из ставок:
         иначе после релиза все откатятся на «Стандарт» и потеряют
         заслуженный уровень. */
      if (added.includes('total_wagered')) {
        db.exec(`
          UPDATE users SET total_wagered = COALESCE(
            (SELECT SUM(amount) FROM bets WHERE bets.user_id = users.id), 0)
        `);
      }

      return 'таблица cashback_payouts' +
        (added.length ? ', колонки users: ' + added.join(', ') : '');
    }
  },

  {
    version: 9,
    name: 'Реферальная программа',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS referral_payouts (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          referrer_id INTEGER NOT NULL REFERENCES users(id),
          referee_id  INTEGER NOT NULL REFERENCES users(id),
          amount      INTEGER NOT NULL,
          trigger     TEXT    NOT NULL,
          paid_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_refpay_referrer ON referral_payouts(referrer_id);
      `);

      const added = [];
      /* UNIQUE прямо в ALTER TABLE SQLite не принимает — уникальность
         навешиваем отдельным индексом ниже. */
      const cols = [
        ['referral_code',     'TEXT'],
        ['referred_by',       'INTEGER REFERENCES users(id)'],
        ['referral_earnings', 'INTEGER NOT NULL DEFAULT 0']
      ];
      for (const [name, def] of cols) {
        if (addColumn(db, 'users', name, def)) added.push(name);
      }

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_refcode
          ON users(referral_code) WHERE referral_code IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users(referred_by);
      `);

      /* Существующим аккаунтам код выдаём здесь же: без него страница
         рефералов у старых игроков осталась бы пустой навсегда. */
      if (added.includes('referral_code')) {
        const ids = db.prepare('SELECT id FROM users WHERE referral_code IS NULL').all();
        const upd = db.prepare('UPDATE users SET referral_code = ? WHERE id = ?');
        for (const row of ids) {
          upd.run(makeReferralCode(row.id), row.id);
        }
      }

      return 'таблица referral_payouts' +
        (added.length ? ', колонки users: ' + added.join(', ') : '');
    }
  },

  {
    version: 10,
    name: 'Поля бонусов и турниров для админки',
    up(db) {
      const added = [];
      // Потолок выигрыша с бонуса — без него бонус безлимитный
      if (addColumn(db, 'bonuses', 'max_win', 'INTEGER NOT NULL DEFAULT 0')) added.push('bonuses.max_win');
      // Начало действия: expires_at уже играет роль valid_to
      if (addColumn(db, 'bonuses', 'valid_from', 'INTEGER')) added.push('bonuses.valid_from');

      /* Турниру нужен именно жизненный цикл, а не флаг active:
         черновик виден только в админке, завершённый не принимает
         новых очков, но остаётся в истории. */
      if (addColumn(db, 'tournaments', 'status', "TEXT NOT NULL DEFAULT 'active'")) {
        added.push('tournaments.status');
        // Старые записи: active=0 означало «не идёт» — это finished
        db.exec(`UPDATE tournaments SET status = CASE WHEN active = 1 THEN 'active' ELSE 'finished' END`);
      }
      if (addColumn(db, 'tournaments', 'game_types', 'TEXT')) added.push('tournaments.game_types');

      db.exec(`CREATE INDEX IF NOT EXISTS idx_tourn_status ON tournaments(status, end_at)`);

      return added.length ? 'добавлено: ' + added.join(', ') : 'колонки уже на месте';
    }
  },

  {
    version: 3,
    name: 'Значения платформы по умолчанию',
    up(db) {
      const stmt = db.prepare(`
        INSERT INTO platform_settings (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO NOTHING
      `);
      const now = Date.now();
      const defaults = [
        ['site_name', 'FLIXGAME'],
        ['maintenance_mode', '0'],
        ['min_deposit_minor', '10000'],
        ['max_deposit_minor', '50000000'],
        ['min_withdrawal_minor', '50000'],
        ['withdrawal_requires_kyc', '1'],
        ['registration_open', '1'],
        ['email_verification_required', '1'],
        ['max_sessions_per_user', '3']
      ];
      for (const [key, value] of defaults) stmt.run(key, value, now);
      return `настроек по умолчанию: ${defaults.length}`;
    }
  }
];

/**
 * Применяет непринятые миграции по порядку.
 * @returns {Array<{version:number,name:string,note:string}>}
 */
function migrate(db, log = console.log) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )
  `);

  const applied = new Set(
    db.prepare('SELECT version FROM schema_version').all().map(r => r.version)
  );
  const record = db.prepare(
    'INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)'
  );

  const done = [];
  /* Сортируем по версии, а не полагаемся на порядок в массиве:
     новую миграцию легко дописать не в тот конец списка. */
  const ordered = [...MIGRATIONS].sort((a, b) => a.version - b.version);

  const versions = ordered.map(m => m.version);
  if (new Set(versions).size !== versions.length) {
    throw new Error('Дублирующиеся номера миграций: ' + versions.join(', '));
  }

  for (const m of ordered) {
    if (applied.has(m.version)) continue;

    // Транзакция на миграцию: упала на середине — откатилась целиком
    const run = db.transaction(() => {
      const note = m.up(db) || '';
      record.run(m.version, m.name, Date.now());
      return note;
    });

    try {
      const note = run();
      done.push({ version: m.version, name: m.name, note });
      log(`  ✓ миграция ${m.version}: ${m.name}${note ? ' — ' + note : ''}`);
    } catch (err) {
      log(`  ✗ миграция ${m.version} упала: ${err.message}`);
      throw err;
    }
  }

  return done;
}

module.exports = { migrate, MIGRATIONS, hasColumn, addColumn, makeReferralCode };
