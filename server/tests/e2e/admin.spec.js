/* ══════════════════════════════════════════════════════════════════
   E2E: ДОСТУП К АДМИНКЕ  (БЛОК 9)
   ──────────────────────────────────────────────────────────────────
   Проверяется единственное, ради чего админка вообще опасна:
   что в неё нельзя попасть без роли. Три ступени — аноним,
   обычный игрок, администратор.

   Роль выдаём прямо в базе, а не через API: маршрута «сделай меня
   админом» нет и быть не должно.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const { test, expect } = require('@playwright/test');
const h = require('./helpers');

const ADMIN_ROUTES = [
  '/api/admin/stats',
  '/api/admin/users',
  '/api/admin/transactions',
  '/api/admin/audit-log',
  '/api/admin/bonuses',
  '/api/admin/tournaments',
  '/api/admin/promo',
  '/api/admin/devices',
  '/api/admin/security-stats'
];

test.describe('Доступ без авторизации', () => {

  for (const route of ADMIN_ROUTES) {
    test('аноним не проходит на ' + route, async ({ request }) => {
      const response = await request.get(route);
      expect(response.status()).toBe(401);
    });
  }

  test('страница /admin уводит на главную', async ({ request }) => {
    const response = await request.get('/admin/', { maxRedirects: 0 });
    /* Редирект, а не 404: это страница, и гость должен попасть
       на главную, а не упереться в ошибку. */
    expect([301, 302, 303, 307, 308]).toContain(response.status());
  });
});

test.describe('Доступ обычного игрока', () => {

  test('игрок без роли не попадает в админку', async ({ request }) => {
    const created = await h.register(request);
    expect(created.response.status()).toBe(201);

    for (const route of ADMIN_ROUTES.slice(0, 4)) {
      const response = await request.get(route);

      /* 404, а не 403 — это осознанный выбор requireRole:
         403 подтвердил бы, что маршрут существует и дело только
         в правах. Для админки игорного оператора лучше, чтобы
         посторонний вообще не знал о её наличии.
         Проверяем и то, что это не 401: сессия у игрока рабочая,
         отказ должен быть именно по роли. */
      expect(response.status(), route).toBe(404);
      expect(response.status(), route).not.toBe(401);
    }

    // Сессия при этом действительно живая
    const me = await request.get('/api/auth/me');
    expect(me.status()).toBe(200);
  });

  test('игрок не может выдать себе роль через профиль', async ({ request }) => {
    const created = await h.register(request);
    const token = await h.csrfToken(request);

    await request.put('/api/user/profile', {
      headers: { 'X-CSRF-Token': token },
      data: { username: 'sneaky', role: 'admin' }
    });

    const db = h.openDb();
    const row = db.prepare('SELECT role FROM users WHERE id = ?').get(created.body.userId);
    db.close();

    expect(row.role).toBe('user');
  });
});

test.describe('Доступ администратора', () => {

  test('админ получает дашборд и разделы', async ({ request }) => {
    const created = await h.register(request);
    expect(created.response.status()).toBe(201);

    const db = h.openDb();
    db.prepare("UPDATE users SET role = 'admin', email_verified = 1 WHERE id = ?")
      .run(created.body.userId);
    db.close();

    /* Роль читается из базы на каждом запросе, поэтому повторный
       вход не нужен — старая сессия сразу получает права. */
    const stats = await request.get('/api/admin/stats');
    expect(stats.status()).toBe(200);

    const body = await stats.json();
    expect(typeof body.activeUsers).toBe('number');
    expect(body.formatted).toBeTruthy();

    for (const route of ADMIN_ROUTES) {
      const response = await request.get(route);
      expect(response.status(), route).toBe(200);
    }
  });

  test('снятие роли действует немедленно', async ({ request }) => {
    const created = await h.register(request);

    const db = h.openDb();
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(created.body.userId);
    db.close();

    expect((await request.get('/api/admin/stats')).status()).toBe(200);

    const db2 = h.openDb();
    db2.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(created.body.userId);
    db2.close();

    /* Ради этого роль и читается из базы, а не из сессии: снятие
       прав не должно ждать, пока истечёт чужая сессия.
       Ответ — 404 по той же причине, что и выше. */
    expect((await request.get('/api/admin/stats')).status()).toBe(404);
  });

  test('ответы админки не кэшируются', async ({ request }) => {
    const created = await h.register(request);
    const db = h.openDb();
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(created.body.userId);
    db.close();

    const response = await request.get('/api/admin/users');
    expect(response.status()).toBe(200);
    // Это персональные данные игроков — им не место в кэше
    expect(response.headers()['cache-control']).toContain('no-store');
  });

  test('изменяющий запрос без CSRF не проходит даже у админа', async ({ request }) => {
    const created = await h.register(request);
    const db = h.openDb();
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(created.body.userId);
    db.close();

    const response = await request.post('/api/admin/bonuses', {
      data: { type: 'welcome', name: 'Без токена', amount: 1000, wagering: 10 }
    });

    expect(response.status()).toBe(403);
  });

  test('действие админа попадает в аудит-лог', async ({ request }) => {
    const created = await h.register(request);
    const db = h.openDb();
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(created.body.userId);
    db.close();

    const token = await h.csrfToken(request);
    const response = await request.post('/api/admin/bonuses', {
      headers: { 'X-CSRF-Token': token },
      data: { type: 'welcome', name: 'Тестовый бонус e2e', amount: 100000, wagering: 20 }
    });
    expect(response.status()).toBe(201);

    const db2 = h.openDb();
    const row = db2.prepare(
      "SELECT COUNT(*) AS c FROM audit_log WHERE event = 'admin.bonus_created' AND user_id = ?"
    ).get(created.body.userId);
    db2.close();

    /* Для игорного оператора это не пожелание, а условие разбора
       спорной ситуации: кто и что изменил. */
    expect(row.c).toBeGreaterThan(0);
  });
});
