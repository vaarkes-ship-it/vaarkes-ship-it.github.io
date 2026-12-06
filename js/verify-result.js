/* ══════════════════════════════════════════════════════════════════
   РЕЗУЛЬТАТ ПОДТВЕРЖДЕНИЯ EMAIL
   ──────────────────────────────────────────────────────────────────
   Страница только показывает исход: сама проверка токена уже
   произошла на сервере в GET /api/auth/verify-email, оттуда сюда
   и приходит редирект с параметром status.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, post, registerActions, toast } = Page;
  if (!Page.init()) return;

  /* status берём из адреса, но НЕ доверяем ему как факту: это просто
     подсказка, что показать. Настоящее состояние — email_verified
     в базе, его читает профиль. */
  const raw = new URLSearchParams(location.search).get('status');
  const status = raw === 'ok' ? 'ok' : 'invalid';

  const VIEWS = {
    ok: {
      icon: '✅',
      title: 'Email подтверждён',
      text: 'Адрес подтверждён. Пополнение, вывод и ставки теперь доступны.',
      actions: [
        { label: 'В личный кабинет', action: 'goto-profile', primary: true },
        { label: 'На главную', action: 'go-home', primary: false }
      ]
    },
    invalid: {
      icon: '⚠️',
      title: 'Ссылка не сработала',
      text: 'Ссылка недействительна, уже использована или её срок истёк. ' +
            'Запросите новое письмо — предыдущее перестанет действовать.',
      actions: [
        { label: 'Отправить письмо заново', action: 'resend', primary: true },
        { label: 'На главную', action: 'go-home', primary: false }
      ]
    }
  };

  const view = VIEWS[status];
  $('vrIcon').textContent = view.icon;
  $('vrTitle').textContent = view.title;
  $('vrText').textContent = view.text;

  fill($('vrActions'), view.actions.map(a =>
    el('button', {
      class: a.primary ? 'btn-play offline-retry' : 'p-btn-ghost',
      text: a.label,
      data: { action: a.action },
      attrs: { type: 'button' }
    })
  ));

  registerActions({
    'goto-profile': () => { location.href = '/pages/profile.html'; },

    'resend': async () => {
      /* Адрес не спрашиваем: если сессия жива, сервер возьмёт его сам.
         Иначе отправляем на главную — вводить email заново нужно там,
         где есть форма с капчей. */
      const profile = await Page.get('/api/user/profile');
      if (!profile.ok) {
        toast('Нужен вход', 'Войдите в аккаунт, чтобы запросить письмо', 'info');
        setTimeout(() => { location.href = '/index.html'; }, 1600);
        return;
      }
      const res = await post('/api/auth/resend-verification', { email: profile.data.email });
      toast('Отправлено', (res.data && res.data.message) || 'Проверьте почту', 'ok');
    }
  });
})();
