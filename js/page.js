/* ══════════════════════════════════════════════════════════════════
   ОБЩИЙ СЛОЙ ВНУТРЕННИХ СТРАНИЦ
   ──────────────────────────────────────────────────────────────────
   Те же правила, что и в app.js:
   • DOM-билдер вместо innerHTML — данные не могут стать разметкой;
   • data-action + делегирование вместо onclick — CSP без unsafe-inline;
   • все запросы через Security.secureFetch (CSRF + same-origin).
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const Page = (() => {

  /* ═════════════════════════════════════════════
     DOM-БИЛДЕР
     ═════════════════════════════════════════════ */
  function el(tag, opts, children) {
    const node = document.createElement(tag);
    const o = opts || {};

    if (o.class) node.className = o.class;
    if (o.text !== undefined && o.text !== null) node.textContent = String(o.text);
    if (o.html === true) throw new Error('innerHTML запрещён: используйте текст и вложенные узлы');

    if (o.data) {
      for (const [key, value] of Object.entries(o.data)) {
        node.setAttribute('data-' + key, String(value));
      }
    }
    if (o.attrs) {
      for (const [key, value] of Object.entries(o.attrs)) {
        if (value === null || value === undefined || value === false) continue;
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    if (o.style) {
      // Только через CSSOM: CSP запрещает атрибут style в разметке,
      // но не программную установку свойств
      for (const [key, value] of Object.entries(o.style)) node.style[key] = value;
    }
    if (o.on) {
      for (const [event, handler] of Object.entries(o.on)) {
        node.addEventListener(event, handler);
      }
    }

    for (const child of (children || [])) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  const $ = id => document.getElementById(id);
  const qs = sel => document.querySelector(sel);

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function fill(node, children) {
    if (!node) return;
    clear(node);
    for (const child of children) if (child) node.appendChild(child);
  }

  /* ═════════════════════════════════════════════
     ФОРМАТИРОВАНИЕ
     ═════════════════════════════════════════════ */
  const CURRENCY_SIGN = { RUB: '₽', USD: '$', EUR: '€', KZT: '₸', UAH: '₴' };

  /** Суммы приходят с сервера в минорных единицах — форматируем здесь. */
  function money(minor, currency) {
    const value = Number(minor || 0) / 100;
    const sign = CURRENCY_SIGN[currency] || '';
    return sign + value.toLocaleString('ru-RU', {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }

  function moneyShort(minor, currency) {
    const value = Number(minor || 0) / 100;
    const sign = CURRENCY_SIGN[currency] || '';
    return sign + value.toLocaleString('ru-RU', { maximumFractionDigits: 0 });
  }

  function dateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('ru-RU', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  /** Инициалы для аватара: берём из имени, а не из email целиком. */
  function initials(name) {
    const clean = String(name || '?').trim();
    const parts = clean.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  /* ═════════════════════════════════════════════
     ЗАПРОСЫ
     ═════════════════════════════════════════════ */

  /**
   * Обёртка над secureFetch: разбирает JSON и приводит ошибки
   * к одному виду, чтобы страницы не повторяли обработку.
   * @returns {Promise<{ok:boolean, status:number, data:object}>}
   */
  async function api(url, options) {
    try {
      const res = await Security.secureFetch(url, options);
      let data = null;
      try { data = await res.json(); } catch (e) { /* пустой ответ */ }

      if (res.status === 401) {
        return { ok: false, status: 401, data, unauthenticated: true };
      }
      return { ok: res.ok, status: res.status, data: data || {} };
    } catch (err) {
      // Сеть недоступна — это не «успех», молча продолжать нельзя
      return { ok: false, status: 0, data: {}, offline: true };
    }
  }

  const get = url => api(url);
  const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body || {}) });
  const put = (url, body) => api(url, { method: 'PUT', body: JSON.stringify(body || {}) });
  const del = url => api(url, { method: 'DELETE' });

  /* ═════════════════════════════════════════════
     ДЕЛЕГИРОВАНИЕ СОБЫТИЙ
     ═════════════════════════════════════════════ */
  const actions = {};

  function registerActions(map) {
    Object.assign(actions, map);
  }

  function handleAction(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const handler = actions[target.dataset.action];
    if (!handler) return;
    event.preventDefault();
    handler(target, event);
  }

  function initDelegation() {
    document.addEventListener('click', handleAction);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target.closest('[data-action]');
      if (!target || ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(target.tagName)) return;
      event.preventDefault();
      handleAction(event);
    });
  }

  /* ═════════════════════════════════════════════
     УВЕДОМЛЕНИЯ
     ═════════════════════════════════════════════ */
  let toastTimer = null;

  function toast(title, message, kind) {
    let node = $('pageToast');
    if (!node) {
      node = el('div', { class: 'toast', attrs: { id: 'pageToast', role: 'status', 'aria-live': 'polite' } }, [
        el('div', { class: 't-ico', attrs: { id: 'pageToastIco' } }),
        el('div', { class: 't-body' }, [
          el('strong', { attrs: { id: 'pageToastTitle' } }),
          el('span', { attrs: { id: 'pageToastMsg' } })
        ])
      ]);
      document.body.appendChild(node);
    }
    const icons = { ok: '✅', error: '⚠️', info: 'ℹ️' };
    $('pageToastIco').textContent = icons[kind] || icons.info;
    $('pageToastTitle').textContent = title;
    $('pageToastMsg').textContent = message || '';
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 4200);
  }

  /* ═════════════════════════════════════════════
     СОСТОЯНИЯ СПИСКОВ
     ═════════════════════════════════════════════ */
  const loading = (text = 'Загрузка…') =>
    el('div', { class: 'p-state p-loading', text });

  const empty = (text = 'Пока пусто') =>
    el('div', { class: 'p-state p-empty', text });

  const errorState = (text = 'Не удалось загрузить данные') =>
    el('div', { class: 'p-state p-error', text });

  /* ═════════════════════════════════════════════
     ЭКСПОРТ CSV
     ═════════════════════════════════════════════ */

  /**
   * Собирает CSV на клиенте и отдаёт через Blob.
   * Разделитель — точка с запятой: Excel с русской локалью
   * иначе кладёт всю строку в одну ячейку.
   */
  function exportCsv(filename, headers, rows) {
    const escapeCell = value => {
      const str = String(value === null || value === undefined ? '' : value);
      /* Ячейку, начинающуюся с = + - @, Excel исполнит как формулу.
         Это CSV-инъекция: экранируем ведущим апострофом. */
      const safe = /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
      return '"' + safe.replace(/"/g, '""') + '"';
    };

    const lines = [headers.map(escapeCell).join(';')];
    for (const row of rows) lines.push(row.map(escapeCell).join(';'));

    // BOM обязателен, иначе Excel читает кириллицу как мусор
    const blob = new Blob(['﻿' + lines.join('\r\n')],
      { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const link = el('a', { attrs: { href: url, download: filename } });
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ═════════════════════════════════════════════
     ШАПКА СТРАНИЦЫ
     ═════════════════════════════════════════════ */
  let currentUser = null;

  async function loadUser({ redirectIfAnon = true } = {}) {
    const res = await get('/api/user/profile');
    if (res.unauthenticated) {
      if (redirectIfAnon) {
        // Возвращаем на главную: внутренние страницы без входа бессмысленны
        location.replace('/index.html');
        return null;
      }
      return null;
    }
    if (!res.ok) {
      toast('Ошибка', res.offline
        ? 'Нет соединения с сервером'
        : 'Не удалось загрузить профиль', 'error');
      return null;
    }
    currentUser = res.data;
    renderHeaderUser(currentUser);
    return currentUser;
  }

  function renderHeaderUser(user) {
    const nameNode = $('phUserName');
    const balanceNode = $('phBalance');
    const avatarNode = $('phAvatar');
    if (nameNode) nameNode.textContent = user.username || '—';
    if (balanceNode) balanceNode.textContent = money(user.balance, user.currency);
    if (avatarNode) avatarNode.textContent = initials(user.username);
  }

  const getUser = () => currentUser;

  /* ═════════════════════════════════════════════
     ВКЛАДКИ
     ═════════════════════════════════════════════ */
  function initTabs(onSwitch) {
    const tabs = [...document.querySelectorAll('[data-tab]')];
    const panels = [...document.querySelectorAll('[data-panel]')];

    function activate(name) {
      for (const tab of tabs) {
        const on = tab.dataset.tab === name;
        tab.classList.toggle('active', on);
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
      }
      for (const panel of panels) {
        panel.classList.toggle('is-hidden', panel.dataset.panel !== name);
      }
      // Вкладка попадает в адрес: перезагрузка не сбрасывает выбор
      try { history.replaceState(null, '', '#' + name); } catch (e) { /* file:// */ }
      if (onSwitch) onSwitch(name);
    }

    registerActions({ 'switch-tab': node => activate(node.dataset.tab) });

    const initial = (location.hash || '').replace('#', '');
    activate(tabs.some(t => t.dataset.tab === initial) ? initial : (tabs[0] && tabs[0].dataset.tab));
    return { activate };
  }

  /* ═════════════════════════════════════════════
     ПАГИНАЦИЯ
     ═════════════════════════════════════════════ */
  function pager(current, pages, onGo) {
    if (pages <= 1) return null;
    const nodes = [];

    nodes.push(el('button', {
      class: 'pg-btn', text: '←',
      attrs: { type: 'button', disabled: current <= 1, 'aria-label': 'Предыдущая' },
      on: { click: () => onGo(current - 1) }
    }));
    nodes.push(el('span', { class: 'pg-info', text: `${current} из ${pages}` }));
    nodes.push(el('button', {
      class: 'pg-btn', text: '→',
      attrs: { type: 'button', disabled: current >= pages, 'aria-label': 'Следующая' },
      on: { click: () => onGo(current + 1) }
    }));

    return el('div', { class: 'pager' }, nodes);
  }

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  function init() {
    if (!Security.enforceHttps()) return false;
    Security.fetchCsrfToken();
    initDelegation();

    registerActions({
      'logout': async () => {
        await post('/api/auth/logout');
        location.replace('/index.html');
      },
      'go-home': () => { location.href = '/index.html'; }
    });
    return true;
  }

  return {
    el, $, qs, clear, fill,
    money, moneyShort, dateTime, initials,
    api, get, post, put, del,
    registerActions, initDelegation, toast,
    loading, empty, errorState,
    exportCsv, loadUser, getUser, renderHeaderUser,
    initTabs, pager, init
  };
})();

if (typeof window !== 'undefined') window.Page = Page;
