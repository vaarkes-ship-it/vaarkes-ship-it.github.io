/* ══════════════════════════════════════════════════════════════════
   КОНФИГУРАЦИЯ PLAYWRIGHT  (БЛОК 9)
   ──────────────────────────────────────────────────────────────────
   Тесты работают через APIRequestContext, а не через браузер: всё,
   что проверяется, — это поведение HTTP-API. Браузерные бинарники
   для этого не нужны, поэтому `npx playwright install` запускать
   не требуется.

   Сервер поднимается самим Playwright (webServer) на отдельной базе
   и отдельном порту. Лимиты подняты через окружение: они рассчитаны
   на людей, а тесты создают аккаунты пачкой с одного адреса.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');
const { defineConfig } = require('@playwright/test');

const PORT = Number(process.env.E2E_PORT) || 3210;
const BASE_URL = 'http://127.0.0.1:' + PORT;

/* Отдельная база на каждый прогон. Тесты сознательно портят данные
   (блокируют аккаунты, выбирают лимиты), и делать это в рабочей БД
   нельзя. Файл пересоздаётся в globalSetup. */
const DB_PATH = path.join(__dirname, 'data', 'e2e.db');

module.exports = defineConfig({
  testDir: path.join(__dirname, 'tests', 'e2e'),
  timeout: 10000,
  expect: { timeout: 5000 },

  /* Последовательно и в один воркер: набор делит одну базу и один
     счётчик rate limit, параллельные воркеры сломали бы и то, и другое. */
  fullyParallel: false,
  workers: 1,
  retries: 0,

  reporter: process.env.CI ? [['github'], ['list']] : [['list']],

  globalSetup: require.resolve('./tests/e2e/global-setup.js'),

  use: {
    baseURL: BASE_URL,
    extraHTTPHeaders: {
      /* Без правдоподобного User-Agent middleware botDetect отсекает
         запрос как автоматизацию — и правильно делает. */
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
                    '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    }
  },

  webServer: {
    command: 'node src/server.js',
    cwd: __dirname,
    url: BASE_URL + '/api/health',
    timeout: 30000,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      PORT: String(PORT),
      NODE_ENV: 'test',
      DB_PATH,
      LOG_DIR: path.join(__dirname, 'logs'),

      /* Фиктивные секреты только для прогона. Без них модули
         безопасности намеренно не стартуют. */
      SESSION_SECRET: 'e2e'.repeat(24),
      CSRF_SECRET: 'e2ecsrf'.repeat(12),
      IP_HASH_SALT: 'e2esalt'.repeat(8),
      CAPTCHA_SECRET_KEY: 'e2ecaptcha'.repeat(8),
      CAPTCHA_PROVIDER: 'builtin',
      EMAIL_VERIFICATION_REQUIRED: '0',

      /* Пороги подняты, кроме проверяемых напрямую: тест блокировки
         бьёт по счётчику неудачных входов, тест лимита — по api. */
      RATE_REGISTER_MAX: '200',
      RATE_REGISTER_DAILY_MAX: '200',
      RATE_CAPTCHA_MAX: '500',
      RATE_LOGIN_MAX: '200'
    }
  }
});

module.exports.DB_PATH = DB_PATH;
module.exports.PORT = PORT;
