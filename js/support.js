/* ══════════════════════════════════════════════════════════════════
   ВИДЖЕТ ПОДДЕРЖКИ  (БЛОК 3)
   ──────────────────────────────────────────────────────────────────
   Контакты берутся из мета-тегов страницы, а не зашиты в код: при
   смене оператора поддержки правится одно место в разметке.

   Каждый выбор отправляется в /api/log/support — это статистика
   обращений, а не переписка. Ни текста, ни персональных данных.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {

  /* ── Конфигурация из мета-тегов ────────────────────────────────
     Значения подставляются в href, поэтому проверяем формат:
     мусор в мета-теге не должен превращаться в чужую ссылку. */
  function meta(name, fallback) {
    const tag = document.querySelector('meta[name="' + name + '"]');
    const value = tag ? String(tag.getAttribute('content') || '').trim() : '';
    return value || fallback;
  }

  const TELEGRAM_RAW = meta('support-telegram', '@FlixGameSupport');
  const EMAIL_RAW = meta('support-email', 'support@flixgame.com');

  /* Telegram: только имя пользователя. Иначе через мета-тег можно
     подставить произвольный адрес и увести игрока куда угодно. */
  const telegramUser = /^@?[A-Za-z0-9_]{5,32}$/.test(TELEGRAM_RAW)
    ? TELEGRAM_RAW.replace(/^@/, '')
    : 'FlixGameSupport';

  const supportEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(EMAIL_RAW)
    ? EMAIL_RAW
    : 'support@flixgame.com';

  const OPTIONS = [
    { type: 'telegram', icon: '✈️', label: 'Telegram',
      note: '@' + telegramUser, href: 'https://t.me/' + telegramUser, external: true },
    { type: 'email', icon: '📧', label: 'Email',
      note: supportEmail, href: 'mailto:' + supportEmail, external: false },
    { type: 'faq', icon: '❓', label: 'Частые вопросы',
      note: 'ответы без ожидания', href: '/pages/faq.html', external: false }
  ];

  /* ── DOM-билдер ── */
  function el(tag, opts, children) {
    const node = document.createElement(tag);
    const o = opts || {};
    if (o.class) node.className = o.class;
    if (o.text !== undefined) node.textContent = String(o.text);
    if (o.attrs) {
      for (const [k, val] of Object.entries(o.attrs)) {
        if (val === null || val === undefined || val === false) continue;
        node.setAttribute(k, val === true ? '' : String(val));
      }
    }
    if (o.on) for (const [ev, fn] of Object.entries(o.on)) node.addEventListener(ev, fn);
    for (const child of (children || [])) if (child) node.appendChild(child);
    return node;
  }

  let open = false;
  let menu = null;

  function build() {
    menu = el('div', { class: 'sup-menu', attrs: { id: 'supMenu', role: 'menu' } },
      OPTIONS.map(opt =>
        el('a', {
          class: 'sup-item',
          attrs: {
            href: opt.href,
            role: 'menuitem',
            // Внешняя ссылка: noopener обязателен, иначе открытая
            // вкладка получает доступ к window.opener
            target: opt.external ? '_blank' : null,
            rel: opt.external ? 'noopener noreferrer' : null
          },
          on: { click: () => logChoice(opt.type) }
        }, [
          el('span', { class: 'sup-item-icon', text: opt.icon }),
          el('span', { class: 'sup-item-body' }, [
            el('span', { class: 'sup-item-label', text: opt.label }),
            el('span', { class: 'sup-item-note', text: opt.note })
          ])
        ])
      ));

    const button = el('button', {
      class: 'sup-btn',
      attrs: { type: 'button', id: 'supBtn',
               'aria-label': 'Поддержка', 'aria-expanded': 'false',
               'aria-controls': 'supMenu' },
      on: { click: toggle }
    }, [
      el('span', { class: 'sup-btn-icon', text: '💬' }),
      el('span', { class: 'sup-btn-text', text: 'Поддержка' })
    ]);

    const root = el('div', { class: 'sup-root', attrs: { id: 'supRoot' } }, [menu, button]);
    document.body.appendChild(root);

    // Клик мимо виджета закрывает меню
    document.addEventListener('click', event => {
      if (open && !root.contains(event.target)) toggle(false);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && open) toggle(false);
    });
  }

  function toggle(force) {
    open = typeof force === 'boolean' ? force : !open;
    menu.classList.toggle('open', open);
    const btn = document.getElementById('supBtn');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  /* Статистика обращений. Отправка не должна мешать переходу:
     ссылка уже сработала, ответ сервера нас не интересует. */
  function logChoice(type) {
    toggle(false);
    try {
      if (window.Security && window.Security.secureFetch) {
        window.Security.secureFetch('/api/log/support', {
          method: 'POST',
          body: JSON.stringify({ type })
        }).catch(() => {});
      }
      if (window.Security) window.Security.log('support.click', { type });
    } catch (err) { /* статистика не обязательна */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
})();
