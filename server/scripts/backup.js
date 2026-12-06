#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════
   РЕЗЕРВНОЕ КОПИРОВАНИЕ БАЗЫ  (ШАГ 3)
   ──────────────────────────────────────────────────────────────────
   Запуск:  npm run backup   (из каталога server/)

   Копируем НЕ через fs.copyFile: база работает в режиме WAL, и
   простое копирование файла на ходу даёт снимок без незаписанных
   транзакций — то есть повреждённую копию. Используем VACUUM INTO:
   SQLite сам собирает целостный снимок, не блокируя запись.

   Хранятся последние 7 копий, старые удаляются.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');

const SERVER_ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(SERVER_ROOT, 'data');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(SERVER_ROOT, 'backups');
const KEEP = Number(process.env.BACKUP_KEEP) || 7;

/** YYYY-MM-DD-HH по локальному времени сервера. */
function stamp() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}`;
}

function humanSize(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / 1024 / 1024).toFixed(1) + ' МБ';
}

function main() {
  if (!fs.existsSync(DATA_DIR)) {
    console.error('Backup failed: каталог data/ не найден — база ещё не создавалась');
    process.exit(1);
  }

  /* Берём только основные файлы БД. Спутники -wal и -shm копировать
     не нужно: VACUUM INTO сводит их содержимое в единый файл. */
  const databases = fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.db'))
    .filter(f => !f.startsWith('test-'));   // временные базы тестов не бэкапим

  if (!databases.length) {
    console.error('Backup failed: в data/ нет ни одного файла .db');
    process.exit(1);
  }

  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (err) {
    console.error('Backup failed: не установлен better-sqlite3 (cd server && npm install)');
    process.exit(1);
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const suffix = stamp();
  let created = 0;

  for (const file of databases) {
    const source = path.join(DATA_DIR, file);
    const base = path.basename(file, '.db');
    const target = path.join(BACKUP_DIR, `backup-${base}-${suffix}.db`);

    /* Копия за тот же час перезаписывается: cron может сработать
       повторно, и плодить дубликаты незачем. VACUUM INTO падает,
       если файл существует, поэтому удаляем заранее. */
    if (fs.existsSync(target)) fs.unlinkSync(target);

    let db;
    try {
      db = new Database(source, { readonly: true, fileMustExist: true });
      db.prepare('SELECT 1').get();          // база читается?
      db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      db.close();

      const size = fs.statSync(target).size;
      console.log(`Backup created: ${path.relative(SERVER_ROOT, target)} (${humanSize(size)})`);
      created++;

    } catch (err) {
      if (db) { try { db.close(); } catch (e) { /* уже закрыта */ } }
      console.error(`Backup failed: ${file} — ${err.message}`);
    }
  }

  if (!created) process.exit(1);

  /* ── Ротация: оставляем последние KEEP копий каждой базы ──
     Считаем по каждой базе отдельно, иначе при двух базах
     реальная глубина истории вдвое меньше заявленной. */
  const byDatabase = new Map();
  for (const file of fs.readdirSync(BACKUP_DIR).filter(f => /^backup-.+\.db$/.test(f))) {
    // backup-<имя>-YYYY-MM-DD-HH.db
    const match = file.match(/^backup-(.+)-\d{4}-\d{2}-\d{2}-\d{2}\.db$/);
    if (!match) continue;
    const list = byDatabase.get(match[1]) || [];
    list.push(file);
    byDatabase.set(match[1], list);
  }

  let removed = 0;
  for (const [name, files] of byDatabase) {
    // Имена содержат дату в сортируемом виде — обычной сортировки достаточно
    const sorted = files.sort();
    for (const old of sorted.slice(0, Math.max(0, sorted.length - KEEP))) {
      try {
        fs.unlinkSync(path.join(BACKUP_DIR, old));
        removed++;
      } catch (err) {
        console.error(`Не удалось удалить старую копию ${old}: ${err.message}`);
      }
    }
  }

  if (removed) console.log(`Удалено старых копий: ${removed} (храним последние ${KEEP})`);
}

main();
