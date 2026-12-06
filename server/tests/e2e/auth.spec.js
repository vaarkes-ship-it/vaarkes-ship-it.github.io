/* ══════════════════════════════════════════════════════════════════
   E2E: АВТОРИЗАЦИЯ  (БЛОК 9)
   ──────────────────────────────────────────────────────────────────
   Проверяем контур входа целиком, через HTTP: регистрацию, вход,
   отказ при неверном пароле, блокировку после серии попыток, CSRF
   и ограничение частоты.

   Каждый test.describe получает свой request-контекст с отдельным
   хранилищем cookie — иначе сессия одного теста утекала бы в другой.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const { test, expect } = require('@playwright/test');
const h = require('./helpers');

test.describe('Регистрация', () => {

  test('новый игрок регистрируется и получает сессию', async ({ request }) => {
    const { response, body, email } = await h.register(request);

    expect(response.status()).toBe(201);
    expect(body.ok).toBe(true);
    expect(typeof body.userId).toBe('number');

    /* Сессия должна работать сразу после регистрации: игрок не
       обязан входить повторно тем же паролем, который только что ввёл. */
    const me = await request.get('/api/auth/me');
    expect(me.status()).toBe(200);
    const meBody = await me.json();
    expect(meBody.user.email).toBe(email);
  });

  test('несовершеннолетнего не регистрируем', async ({ request }) => {
    const year = new Date().getFullYear() - 16;
    const { response, body } = await h.register(request, {
      birthdate: year + '-01-01'
    });

    expect(response.status()).toBe(400);
    expect(body.error).toBe('VALIDATION_FAILED');
    expect(body.errors.birthdate).toBeTruthy();
  });

  test('повторный email не создаёт второй аккаунт', async ({ request }) => {
    const first = await h.register(request);
    expect(first.response.status()).toBe(201);

    const second = await h.register(request, { email: first.email });
    expect(second.response.status()).toBe(409);

    /* Сообщение намеренно обобщённое: точный ответ «email занят»
       превратил бы форму в перечислитель существующих аккаунтов. */
    expect(second.body.message).not.toContain(first.email);
  });

  test('неверная капча не пропускает', async ({ request }) => {
    const token = await h.csrfToken(request);
    const captcha = await h.solveCaptcha(request);

    const response = await request.post('/api/auth/register', {
      headers: { 'X-CSRF-Token': token },
      data: {
        email: h.uniqueEmail('badcaptcha'),
        phone: h.uniquePhone(),
        password: h.PASSWORD,
        currency: 'RUB',
        birthdate: h.BIRTHDATE,
        captchaToken: captcha.token,
        captchaAnswer: String(Number(captcha.answer) + 1),
        formStartedAt: Date.now() - 5000
      }
    });

    expect(response.status()).toBe(400);
    expect((await response.json()).error).toBe('CAPTCHA_FAILED');
  });
});

test.describe('Вход', () => {

  test('верные данные дают сессию с userId', async ({ request }) => {
    const created = await h.register(request);
    expect(created.response.status()).toBe(201);

    const fresh = await h.newContext();
    const { response, body } = await h.login(fresh, created.email);

    expect(response.status()).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.user.id).toBe(created.body.userId);

    await fresh.dispose();
  });

  test('неверный пароль отклоняется', async ({ request }) => {
    const created = await h.register(request);

    const fresh = await h.newContext();
    const { response, body } = await h.login(fresh, created.email, 'WrongPassword#123');

    expect(response.status()).toBe(401);
    /* Ответ одинаковый и для неизвестного email, и для неверного
       пароля: разные тексты позволяли бы перебирать существующие
       аккаунты по коду ответа. */
    expect(body.error).toBeTruthy();

    await fresh.dispose();
  });

  test('несуществующий email отвечает так же, как неверный пароль', async ({ request }) => {
    const fresh = await h.newContext();
    const { response } = await h.login(fresh, 'nobody-' + Date.now() + '@example.com');

    expect(response.status()).toBe(401);
    await fresh.dispose();
  });

  test('серия неверных паролей блокирует аккаунт', async ({ request }) => {
    const created = await h.register(request);
    const fresh = await h.newContext();

    /* Порог MAX_FAILED = 8. Идём до девятой попытки: восьмая ставит
       замок, девятая должна получить отказ уже по замку. */
    let locked = false;
    for (let attempt = 1; attempt <= 9 && !locked; attempt++) {
      const { response, body } = await h.login(fresh, created.email, 'WrongPassword#' + attempt);
      // 429 — сработал rate limit, 423/403 — замок аккаунта
      if (response.status() !== 401) {
        locked = true;
        expect([403, 423, 429]).toContain(response.status());
        expect(body).toBeTruthy();
      }
    }
    expect(locked).toBe(true);

    /* Даже верный пароль не должен пускать, пока держится замок:
       иначе блокировка не блокирует. */
    const correct = await h.login(fresh, created.email);
    expect(correct.response.status()).not.toBe(200);

    await fresh.dispose();
  });
});

test.describe('CSRF', () => {

  test('POST без токена отклоняется', async ({ request }) => {
    const response = await request.post('/api/auth/login', {
      data: { identifier: 'someone@example.com', password: h.PASSWORD }
    });

    expect(response.status()).toBe(403);
    expect((await response.json()).error).toBeTruthy();
  });

  test('POST с подделанным токеном отклоняется', async ({ request }) => {
    await h.csrfToken(request);   // получаем cookie, но шлём чужой токен

    const response = await request.post('/api/auth/login', {
      headers: { 'X-CSRF-Token': 'a'.repeat(64) },
      data: { identifier: 'someone@example.com', password: h.PASSWORD }
    });

    expect(response.status()).toBe(403);
  });

  test('GET токен не требует', async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.status()).toBe(200);
  });
});

test.describe('Ограничение частоты', () => {

  test('серия быстрых запросов упирается в лимит', async ({ request }) => {
    const fresh = await h.newContext();

    /* Бьём по капче: у неё отдельный профиль, и исчерпание не ломает
       остальные тесты. Порог RATE_CAPTCHA_MAX поднят до 500 —
       посылаем заведомо больше. */
    let limited = false;
    for (let i = 0; i < 520 && !limited; i++) {
      const response = await fresh.get('/api/auth/captcha');
      if (response.status() === 429) {
        limited = true;
        const body = await response.json();
        expect(body.error).toBe('RATE_LIMITED');
        // Клиент должен понимать, когда повторить
        expect(response.headers()['retry-after']).toBeTruthy();
      }
    }

    expect(limited).toBe(true);
    await fresh.dispose();
  });
});
