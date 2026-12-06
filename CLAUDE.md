# FLIXGAME — Контекст проекта для Claude

## Что это

Онлайн-казино FLIXGAME. Single-page фронтенд + Node.js/Express бэкенд + SQLite.

## Структура

```
index.html          — главная страница (mobile-first, бордовая тема)
css/style.css       — все стили
js/app.js           — UI-логика (DOM-builder, event delegation, no innerHTML)
js/security.js      — клиентская безопасность
server/src/server.js       — Express, helmet, sessions, CSRF, static
server/src/routes/auth.js  — регистрация/вход (Argon2id, lockout)
server/src/routes/bets.js  — ставки, лимиты ответственной игры
server/src/db.js           — SQLite (параметризованные запросы, WAL)
server/src/security/       — csrf.js, captcha.js, logger.js, rateLimit.js, validators.js
deploy/nginx.conf   — production nginx (HTTPS, CSP, file protection)
deploy/.htaccess    — Apache fallback
```

## Что уже сделано хорошо

- ✅ Argon2id для паролей (OWASP рекомендация)
- ✅ Параметризованные SQL-запросы везде
- ✅ XSS: убран весь innerHTML, DOM-builder через textContent
- ✅ CSRF: signed double-submit cookie + timingSafeEqual
- ✅ Rate limiting: 3 уровня (nginx → Node → браузер)
- ✅ Сессии: httpOnly, secure, sameSite=lax, регенерация при входе
- ✅ Логирование: JSONL + SQLite, IP хешируется, PII скрабируется
- ✅ CAPTCHA: math + honeypot + timing check
- ✅ CSP без unsafe-inline (все onclick заменены на data-action)
- ✅ 272 теста (security + server + page)
- ✅ Nginx: HSTS, X-Frame-Options, защита .env/.git/backup файлов

## Что НЕ сделано — приоритеты

### 🔴 КРИТИЧЕСКИЕ

1. **Сессии в MemoryStore** — нужен Redis или connect-sqlite3
2. **Rate limiting в Map()** — нужен Redis при нескольких инстансах
3. **Демо-режим пропускает авторизацию** — в `sendToServer()` `.catch(() => onSuccess())` вызывает успех без сервера
4. **Нет .env файла** — только .env.example, без него сервер не запускается

### 🟡 АРХИТЕКТУРА (чего нет)

5. **Нет личного кабинета** — после входа UI не меняется, нет страницы профиля
6. **Нет Admin Panel** — вообще, ни маршрута ни фронтенда
7. **Нет платёжной системы** — balance всегда 0, нет deposit/withdrawal
8. **Нет восстановления пароля** — форма входа без "Забыли пароль?"
9. **Нет подтверждения email** — регистрация без верификации
10. **Нет истории транзакций** — ставки пишутся в bets, но нет GET /api/bets
11. **Игры не работают** — click → toast → модалка регистрации, нет iframe/demo
12. **Нет KYC/AML** — без этого казино незаконно в большинстве юрисдикций
13. **Нет 2FA**

### 🟠 UX

14. **Лого иконка "M"** вместо "F" — `<div class="logo-icon">M</div>` в index.html
15. **Toast при загрузке** — `setTimeout(() => toast(...), 2200)` каждый раз раздражает
16. **Фейковый счётчик** — `animCount('sc1', 12934)` хардкод
17. **Фейковый тикер** — 12 статичных выигрышей, `MellFan_88` ник из старого бренда
18. **Фейковый таймер** — костыль с `tournamentEnd()` и прокруткой недель
19. **Нет favicon.ico** — 404 при каждой загрузке
20. **Нет Open Graph тегов** — пустая карточка при шаринге
21. **Нет страниц** — только секции, URL не меняется

### ⚖️ ЮРИДИКА (серьёзнее кода)

22. **Лицензия Curaçao OGL/2024/587/0621** — если не настоящая, уголовная ответственность
23. **"Официальный проект Меллстроя"** — использование имени без согласия
24. **"Оператор: 1Win N.V."** — если не аффилированы
25. **Book/Plinko/Mines Mellstroy** — коммерческое использование чужого имени

### 🔧 ИНФРАСТРУКТУРА

26. **Нет pm2/systemd** — `node src/server.js` упал = сайт лежит
27. **Нет ротации логов** — JSONL файлы растут вечно
28. **Нет мониторинга** — всплеск атак никто не заметит
29. **Google Fonts CDN** — утечка IP в Google, GDPR нарушение (нужны локальные шрифты)
30. **index.original.backup.html** — нужно удалить

## Цветовая схема (текущая)

Тёмно-бордовая + золото:
```css
--bg: #0d0508; --purple: #8b1a3a; --purple2: #6b1230; --purpleL: #c42852;
--gold: #f5c842; --goldL: #ffd700; --text: #fff8e8;
```

## Команды

```bash
# Только фронтенд
npm run serve        # localhost:8080

# С бэкендом
cd server && npm install
npm run gen-secrets  # генерирует SESSION_SECRET и CSRF_SECRET
cp .env.example .env # вставить секреты
npm start            # localhost:3000

# Тесты и проверки
npm run check        # статический аудит
npm test             # 272 теста
npm run verify       # всё вместе
```

## Стек

- Frontend: vanilla JS (ES2022), CSS custom properties, Intersection Observer
- Backend: Node.js 18+, Express 4, better-sqlite3, argon2, helmet, express-session
- DB: SQLite (WAL mode, foreign keys on)
- Deploy: nginx + Let's Encrypt
