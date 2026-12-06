/* ══════════════════════════════════════════════════════════════════
   FLIXGAME — SERVICE WORKER
   ──────────────────────────────────────────────────────────────────
   Стратегии:
     • статика (CSS/JS/шрифты/иконки) — cache-first;
     • /api/*                          — network-first, без кэша;
     • навигация                       — network-first, офлайн-фолбэк.

   Важно для казино: ничего связанного с деньгами и сессией не
   кэшируется. Показать игроку баланс из кэша хуже, чем не показать
   вовсе — он примет устаревшее число за настоящее.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

/* Версия входит в имена кэшей. Меняйте её при любом изменении
   списка PRECACHE — иначе у части посетителей останется старая
   статика вперемешку с новой. */
const VERSION = 'v1';
const STATIC_CACHE = `flixgame-static-${VERSION}`;
const RUNTIME_CACHE = `flixgame-runtime-${VERSION}`;
const OFFLINE_URL = '/offline.html';

/* Кладём в кэш при установке. Только то, без чего страница не
   отрисуется, — иначе установка станет долгой, а при одной
   недоступной записи упадёт целиком. */
const PRECACHE = [
  '/',
  '/index.html',
  '/offline.html',
  '/css/style.css',
  '/js/security.js',
  '/js/app.js',
  '/js/offline.js',
  '/manifest.json',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/fonts/inter-cyrillic.woff2',
  '/fonts/inter-latin.woff2',
  '/fonts/montserrat-cyrillic.woff2',
  '/fonts/montserrat-latin.woff2'
];

/* Расширения, которые считаем неизменяемой статикой */
const STATIC_EXT = /\.(css|js|woff2?|png|svg|jpe?g|gif|webp|avif|ico)$/i;

/* ═════════════════════════════════════════════
   УСТАНОВКА
   ═════════════════════════════════════════════ */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    /* addAll падает целиком, если хоть один файл недоступен.
       Кладём поштучно: пропущенная иконка не должна ломать установку. */
    await Promise.all(PRECACHE.map(async url => {
      try {
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        console.warn('[sw] не удалось закэшировать', url);
      }
    }));
    // Новый worker берёт управление сразу, не дожидаясь закрытия вкладок
    await self.skipWaiting();
  })());
});

/* ═════════════════════════════════════════════
   АКТИВАЦИЯ — уборка старых версий
   ═════════════════════════════════════════════ */
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(n => n.startsWith('flixgame-') &&
                     n !== STATIC_CACHE && n !== RUNTIME_CACHE)
        .map(n => caches.delete(n))
    );
    await self.clients.claim();
  })());
});

/* ═════════════════════════════════════════════
   ЗАПРОСЫ
   ═════════════════════════════════════════════ */
self.addEventListener('fetch', event => {
  const { request } = event;

  // Кэшируем только GET: POST меняет состояние на сервере
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Чужие домены не трогаем вовсе
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(handleApi(request));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (STATIC_EXT.test(url.pathname)) {
    event.respondWith(handleStatic(request));
  }
});

/* ── API: network-first, ничего не кэшируем ─────────────────────
   Баланс, ставки и сессия должны быть либо свежими, либо никакими. */
async function handleApi(request) {
  try {
    return await fetch(request);
  } catch (err) {
    return new Response(
      JSON.stringify({ error: 'OFFLINE', message: 'Нет соединения с сервером' }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

/* ── Навигация: network-first, офлайн-фолбэк ──────────────────── */
async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(RUNTIME_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await caches.match(request);
    if (cached) return cached;
    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;
    return new Response('Нет соединения', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

/* ── Статика: cache-first с фоновым обновлением ───────────────── */
async function handleStatic(request) {
  const cached = await caches.match(request);
  if (cached) {
    // Отдаём из кэша сразу, свежую версию подтягиваем в фоне
    fetch(request)
      .then(response => {
        if (response && response.ok) {
          caches.open(STATIC_CACHE).then(c => c.put(request, response));
        }
      })
      .catch(() => {});
    return cached;
  }

  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(STATIC_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    return new Response('', { status: 504 });
  }
}

/* Позволяет странице попросить немедленную активацию новой версии */
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
