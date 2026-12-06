/* ══════════════════════════════════════════════════════════════════
   СМЕНА ПАРОЛЯ ПО ССЫЛКЕ ИЗ ПИСЬМА
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, post, registerActions, toast } = Page;
  if (!Page.init()) return;

  /* Токен живёт только в адресной строке и в теле запроса.
     Ни в localStorage, ни в логи он не попадает. */
  const token = new URLSearchParams(location.search).get('token') || '';

  if (!token) {
    fill($('resetForm'), [
      el('p', { class: 'offline-text',
        text: 'Ссылка неполная. Откройте её из письма целиком или запросите новую.' }),
      el('button', { class: 'p-btn-ghost', text: 'На главную',
        data: { action: 'go-home' }, attrs: { type: 'button' } })
    ]);
    return;
  }

  function showError(id, message) {
    const err = $(id + 'Err');
    const input = $(id);
    if (message) {
      err.textContent = message;
      err.classList.add('show');
      if (input) input.classList.add('invalid');
    } else {
      err.textContent = '';
      err.classList.remove('show');
      if (input) input.classList.remove('invalid');
    }
  }

  /* Индикатор силы — та же логика, что и в форме регистрации,
     чтобы требования к паролю нигде не расходились. */
  $('rpPassword').addEventListener('input', () => {
    const value = $('rpPassword').value;
    const res = Security.validatePassword(value);
    const score = value ? Math.max(res.score, res.ok ? 2 : 1) : 0;

    for (let i = 1; i <= 4; i++) {
      const seg = $('pwSeg' + i);
      seg.className = 'pw-seg' + (i <= score ? ' s' + score : '');
    }
    const label = $('pwLabel');
    label.textContent = value ? (res.label || '') : '';
    label.className = 'pw-label' + (score ? ' s' + score : '');

    if (res.ok) showError('rpPassword', null);
  });

  registerActions({
    'submit-reset': async () => {
      showError('rpPassword', null);
      showError('rpRepeat', null);

      const password = $('rpPassword').value;
      const repeat = $('rpRepeat').value;

      const check = Security.validatePassword(password);
      if (!check.ok) { showError('rpPassword', check.msg); return; }
      if (password !== repeat) { showError('rpRepeat', 'Пароли не совпадают'); return; }

      const btn = $('rpBtn');
      btn.disabled = true;
      const res = await post('/api/auth/reset-password', { token, newPassword: password });
      btn.disabled = false;

      if (!res.ok) {
        const message = (res.data && res.data.message) ||
          (res.offline ? 'Нет соединения с сервером' : 'Не удалось сменить пароль');
        // Ошибку по токену показываем крупно: форму заполнять заново бессмысленно
        if (res.data && res.data.error === 'BAD_TOKEN') {
          fill($('resetForm'), [
            el('p', { class: 'offline-text', text: message }),
            el('button', { class: 'p-btn-ghost', text: 'На главную',
              data: { action: 'go-home' }, attrs: { type: 'button' } })
          ]);
          return;
        }
        showError('rpPassword',
          (res.data && res.data.errors && res.data.errors.newPassword) || message);
        return;
      }

      fill($('resetForm'), [
        el('p', { class: 'offline-text',
          text: 'Пароль изменён. Закрыто сессий: ' + (res.data.sessionsClosed || 0) +
                '. Войдите с новым паролем.' }),
        el('button', { class: 'btn-play offline-retry', text: 'Войти',
          data: { action: 'go-home' }, attrs: { type: 'button' } })
      ]);
      toast('Готово', 'Пароль изменён', 'ok');
    }
  });
})();
