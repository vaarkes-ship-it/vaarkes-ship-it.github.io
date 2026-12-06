/* ══════════════════════════════════════════════════════════════════
   ТУРНИРЫ
   ──────────────────────────────────────────────────────────────────
   Дата окончания приходит с сервера остатком в миллисекундах
   (endsInMs), а не абсолютным временем: часы на устройстве игрока
   могут быть сбиты, и таймер тогда показывал бы чепуху.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, money, moneyShort, dateTime, initials,
          get, post, registerActions, toast, loading, errorState } = Page;

  if (!Page.init()) return;

  let user = null;
  let current = null;
  let deadline = null;      // локальная метка времени окончания
  let ticker = null;

  /* ═════════════════════════════════════════════
     АКТИВНЫЙ ТУРНИР
     ═════════════════════════════════════════════ */
  async function loadCurrent() {
    const box = $('activeTournament');
    fill(box, [loading()]);

    const res = await get('/api/tournaments/current');
    if (!res.ok) {
      fill(box, [errorState(res.offline
        ? 'Нет соединения с сервером'
        : 'Не удалось загрузить турнир')]);
      $('leaderboardSection').classList.add('is-hidden');
      return;
    }

    current = res.data.tournament;

    if (!current) {
      stopTicker();
      fill(box, [
        el('div', { class: 'p-card' }, [
          el('div', { class: 'p-state' }, [
            el('div', { class: 'empty-icon', text: '🏆' }),
            el('p', { text: 'Скоро новый турнир' }),
            el('p', { class: 'p-muted', text: 'Следите за анонсами — расписание ниже' })
          ])
        ])
      ]);
      $('leaderboardSection').classList.add('is-hidden');
      return;
    }

    /* Переводим остаток в абсолютную метку по локальным часам.
       Дальше тикер считает от неё — расхождение часов уже учтено. */
    deadline = Date.now() + current.endsInMs;

    fill(box, [
      el('div', { class: 'tourn-hero' }, [
        el('div', { class: 'tourn-live' }, [
          el('span', { class: 'dot' }),
          el('span', { text: 'ИДЁТ СЕЙЧАС' })
        ]),
        el('h2', { class: 'tourn-name', text: current.name }),

        el('div', { class: 'tourn-prize-label', text: 'Призовой фонд' }),
        el('div', { class: 'tourn-prize', text: moneyShort(current.prizePool, current.currency) }),

        el('div', { class: 'tourn-timer-label', text: 'До конца турнира' }),
        el('div', { class: 'tourn-timer', attrs: { id: 'timer' } }, [
          timerUnit('td', 'дней'),
          timerUnit('th', 'часов'),
          timerUnit('tm', 'минут'),
          timerUnit('ts', 'секунд')
        ]),

        el('button', {
          class: 'p-btn tourn-join',
          text: user ? 'Участвовать' : 'Войти и участвовать',
          data: { action: user ? 'join' : 'go-home', id: current.id },
          attrs: { type: 'button', id: 'joinBtn' }
        }),
        el('div', { class: 'p-hint tourn-join-hint',
          text: 'Очки начисляются автоматически за ставки в слотах' })
      ])
    ]);

    $('leaderboardSection').classList.remove('is-hidden');
    renderLeaderboard(res.data.leaderboard || []);
    startTicker();
  }

  function timerUnit(id, label) {
    return el('div', { class: 'tu' }, [
      el('div', { class: 'tu-val', attrs: { id }, text: '--' }),
      el('div', { class: 'tu-lbl', text: label })
    ]);
  }

  /* ═════════════════════════════════════════════
     ТАЙМЕР
     ═════════════════════════════════════════════ */
  function tick() {
    if (deadline === null) return;
    const diff = deadline - Date.now();

    if (diff <= 0) {
      setTimerValues(0, 0, 0, 0);
      stopTicker();
      const btn = $('joinBtn');
      if (btn) { btn.disabled = true; btn.textContent = 'Турнир завершён'; }
      // Обновляемся: сервер уже мог открыть следующий турнир
      setTimeout(loadCurrent, 2000);
      return;
    }

    setTimerValues(
      Math.floor(diff / 86400000),
      Math.floor((diff % 86400000) / 3600000),
      Math.floor((diff % 3600000) / 60000),
      Math.floor((diff % 60000) / 1000)
    );
  }

  function setTimerValues(d, h, m, s) {
    const pad = n => String(n).padStart(2, '0');
    const set = (id, value) => { const node = $(id); if (node) node.textContent = value; };
    set('td', pad(d)); set('th', pad(h)); set('tm', pad(m)); set('ts', pad(s));
  }

  function startTicker() {
    stopTicker();
    tick();
    ticker = setInterval(tick, 1000);
  }

  function stopTicker() {
    if (ticker) { clearInterval(ticker); ticker = null; }
  }

  /* Вкладка в фоне — таймер незачем крутить; при возврате
     пересчитываем сразу, чтобы не показывать устаревшее значение. */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stopTicker();
    else if (deadline !== null) startTicker();
  });

  /* ═════════════════════════════════════════════
     ТАБЛИЦА ЛИДЕРОВ
     ═════════════════════════════════════════════ */
  const MEDALS = ['🥇', '🥈', '🥉'];

  function renderLeaderboard(rows) {
    const box = $('leaderboard');

    if (!rows.length) {
      fill(box, [
        el('div', { class: 'p-state' }, [
          el('div', { class: 'empty-icon', text: '🏁' }),
          el('p', { text: 'Пока никто не набрал очков' }),
          el('p', { class: 'p-muted', text: 'Сделайте ставку — и займёте первое место' })
        ])
      ]);
      return;
    }

    fill(box, [
      el('div', { class: 'p-table-wrap' }, [
        el('table', { class: 'p-table lb-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: '#' }),
            el('th', { text: 'Игрок' }),
            el('th', { text: 'Очки' }),
            el('th', { text: 'Приз' })
          ])]),
          el('tbody', {}, rows.map(renderLeaderRow))
        ])
      ])
    ]);
  }

  function renderLeaderRow(row) {
    const mine = user && row.userId === user.id;

    return el('tr', { class: mine ? 'lb-mine' : '' }, [
      el('td', { class: 'lb-rank' }, [
        // Медали только топ-3, дальше обычный номер
        row.rank <= 3
          ? el('span', { class: 'lb-medal', text: MEDALS[row.rank - 1] })
          : el('span', { class: 'lb-num', text: String(row.rank) })
      ]),
      el('td', {}, [
        el('div', { class: 'lb-player' }, [
          el('span', { class: 'lb-avatar', text: initials(row.username) }),
          el('span', { class: 'lb-name', text: row.username }),
          mine ? el('span', { class: 'lb-you', text: 'вы' }) : null
        ])
      ]),
      el('td', { class: 'p-num', text: Number(row.score).toLocaleString('ru-RU') }),
      el('td', { class: 'p-num' }, [
        row.prize > 0
          ? el('span', { class: 'lb-prize', text: money(row.prize, 'RUB') })
          : el('span', { class: 'p-muted', text: '—' })
      ])
    ]);
  }

  /* ═════════════════════════════════════════════
     ПРЕДСТОЯЩИЕ ТУРНИРЫ
     ═════════════════════════════════════════════ */
  async function loadUpcoming() {
    const box = $('upcoming');
    fill(box, [loading()]);

    const res = await get('/api/tournaments/upcoming');
    if (!res.ok) {
      fill(box, [errorState('Не удалось загрузить расписание')]);
      return;
    }

    const list = res.data.tournaments || [];
    if (!list.length) {
      fill(box, [
        el('div', { class: 'p-card' }, [
          el('div', { class: 'p-state' }, [
            el('p', { text: 'Новых турниров пока не запланировано' })
          ])
        ])
      ]);
      return;
    }

    fill(box, [el('div', { class: 'upcoming-grid' }, list.map(t =>
      el('div', { class: 'upcoming-card' }, [
        el('div', { class: 'upcoming-name', text: t.name }),
        el('div', { class: 'upcoming-prize', text: moneyShort(t.prizePool, t.currency) }),
        el('div', { class: 'upcoming-date', text: 'Старт: ' + dateTime(t.startAt) })
      ])
    ))]);
  }

  /* ═════════════════════════════════════════════
     ДЕЙСТВИЯ
     ═════════════════════════════════════════════ */
  registerActions({
    'go-back': () => {
      if (document.referrer && document.referrer.startsWith(location.origin)) history.back();
      else location.href = '/index.html';
    },
    'goto-responsible': () => { location.href = '/pages/responsible.html'; },

    'join': async node => {
      const btn = $('joinBtn');
      if (btn) btn.disabled = true;

      const res = await post('/api/tournaments/' + encodeURIComponent(node.dataset.id) + '/join');
      if (btn) btn.disabled = false;

      if (!res.ok) {
        toast('Не получилось', (res.data && res.data.message) || 'Попробуйте позже', 'error');
        return;
      }

      toast(res.data.already ? 'Вы уже в турнире' : 'Вы в турнире', res.data.message || '', 'ok');
      if (btn) { btn.textContent = 'Вы участвуете'; btn.disabled = true; }

      // Таблица могла измениться — перечитываем
      const lb = await get('/api/tournaments/leaderboard/' + encodeURIComponent(node.dataset.id));
      if (lb.ok) renderLeaderboard(lb.data.leaderboard || []);
    }
  });

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  (async () => {
    // Расписание турниров открыто всем, вход нужен только для участия
    user = await Page.loadUser({ redirectIfAnon: false });
    await Promise.all([loadCurrent(), loadUpcoming()]);
  })();

})();
