#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════
   НАЗНАЧЕНИЕ АДМИНИСТРАТОРА  (ШАГ 14)
   ──────────────────────────────────────────────────────────────────
   Запуск:
       node scripts/create-admin.js user@example.com
       node scripts/create-admin.js user@example.com --revoke
       node scripts/create-admin.js --list

   Роль выдаётся только существующему аккаунту: пользователь сначала
   регистрируется обычным путём, и лишь потом получает права. Создавать
   администратора вместе с паролем из командной строки не будем —
   пароль остался бы в истории shell.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');

// Скрипт лежит в корне проекта, БД — в server/
process.env.DB_PATH = process.env.DB_PATH ||
  path.join(__dirname, '..', 'server', 'data', 'flixgame.db');

let db;
try {
  db = require(path.join(__dirname, '..', 'server', 'src', 'db'));
} catch (err) {
  console.error('✖ Не удалось открыть базу:', err.message);
  console.error('  Установите зависимости:  cd server && npm install');
  process.exit(1);
}

const args = process.argv.slice(2);

function usage() {
  console.log('\nИспользование:');
  console.log('  node scripts/create-admin.js <email>            назначить администратором');
  console.log('  node scripts/create-admin.js <email> --revoke   снять права');
  console.log('  node scripts/create-admin.js --list             показать администраторов\n');
}

if (!args.length || args.includes('--help') || args.includes('-h')) {
  usage();
  process.exit(args.length ? 0 : 1);
}

/* ── Список администраторов ── */
if (args.includes('--list')) {
  const admins = db.db.prepare(
    "SELECT id, email, username, status, created_at FROM users WHERE role = 'admin' ORDER BY id"
  ).all();

  if (!admins.length) {
    console.log('\nАдминистраторов нет.\n');
  } else {
    console.log('\nАдминистраторы:');
    for (const a of admins) {
      const when = new Date(a.created_at).toISOString().slice(0, 10);
      console.log(`  #${a.id}  ${a.email.padEnd(32)} ${a.status.padEnd(8)} с ${when}`);
    }
    console.log('');
  }
  process.exit(0);
}

const email = String(args[0]).trim().toLowerCase();
const revoke = args.includes('--revoke');

const user = db.findUserByEmail(email);
if (!user) {
  console.error(`\n✖ Пользователь ${email} не найден.`);
  console.error('  Сначала зарегистрируйтесь на сайте, затем повторите команду.\n');
  process.exit(1);
}

const nextRole = revoke ? 'user' : 'admin';

if (user.role === nextRole) {
  console.log(`\nУ ${email} уже роль «${nextRole}». Ничего не изменено.\n`);
  process.exit(0);
}

db.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(nextRole, user.id);

/* Смена прав — событие безопасности, оно должно остаться в журнале.
   Записываем напрямую: HTTP-контекста здесь нет. */
db.writeAudit({
  ts: Date.now(),
  level: 'security',
  event: revoke ? 'admin.revoked' : 'admin.granted',
  userId: user.id,
  ipHash: null,
  sessionId: null,
  meta: { email, via: 'cli', previousRole: user.role }
});

console.log(`\n✓ ${email}: роль ${user.role} → ${nextRole}`);

if (!revoke) {
  console.log('\n  Дальше:');
  console.log('   • войдите на сайте этим аккаунтом;');
  console.log('   • откройте /admin/ — доступ проверяется на сервере;');
  console.log('   • включите 2FA в профиле: у админского аккаунта это не опция.\n');
} else {
  console.log('\n  Активные сессии пользователя не тронуты: права читаются');
  console.log('  из базы при каждом запросе, поэтому доступ пропадёт сразу.\n');
}
