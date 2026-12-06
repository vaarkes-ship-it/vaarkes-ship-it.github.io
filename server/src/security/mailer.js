/* ══════════════════════════════════════════════════════════════════
   ОТПРАВКА ПОЧТЫ  (ШАГИ 8, 9)
   ──────────────────────────────────────────────────────────────────
   Без настроенного SMTP модуль не падает, а переходит в режим
   «в консоль»: ссылка печатается в лог, разработка не блокируется.
   В продакшене отсутствие SMTP — ошибка конфигурации, и мы её
   явно сообщаем при старте.

   Письма собираются из шаблонов с экранированием: в тему и тело
   попадает пользовательский email, и он не должен становиться
   разметкой в почтовом клиенте.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const nodemailer = require('nodemailer');
const { logger } = require('./logger');

const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_FROM = process.env.SMTP_FROM || 'FLIXGAME <noreply@flixgame.example>';
const APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3000';

const CONFIGURED = Boolean(SMTP_HOST && SMTP_USER && SMTP_PASS);

let transporter = null;
if (CONFIGURED) {
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    // 465 — неявный TLS, 587 — STARTTLS поверх открытого соединения
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    tls: { minVersion: 'TLSv1.2' }
  });
} else if (process.env.NODE_ENV === 'production') {
  console.error('✖ SMTP не настроен, а NODE_ENV=production.');
  console.error('  Письма подтверждения и сброса пароля отправляться не будут.');
}

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* Общая обёртка письма в стиле проекта. Инлайновые стили здесь
   уместны и необходимы: почтовые клиенты вырезают <style>. */
function wrap(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:24px;background:#0d0508;font-family:Arial,Helvetica,sans-serif;color:#fff8e8">
  <div style="max-width:520px;margin:0 auto;background:#17080e;border:1px solid #2e1020;border-radius:16px;padding:32px">
    <div style="font-size:22px;font-weight:bold;color:#f5c842;margin-bottom:8px">FLIXGAME</div>
    <h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>
    ${bodyHtml}
    <hr style="border:none;border-top:1px solid #2e1020;margin:28px 0 16px">
    <p style="font-size:11px;color:#4a3030;line-height:1.6;margin:0">
      Письмо отправлено автоматически, отвечать на него не нужно.<br>
      Если вы не запрашивали это действие — просто проигнорируйте письмо.<br>
      Играйте ответственно. 18+
    </p>
  </div>
</body></html>`;
}

function button(href, text) {
  return `<p style="margin:24px 0"><a href="${esc(href)}"
    style="display:inline-block;background:#8b1a3a;color:#ffffff;text-decoration:none;
    padding:13px 26px;border-radius:10px;font-weight:bold">${esc(text)}</a></p>
    <p style="font-size:12px;color:#9a8070;line-height:1.6;margin:0">
      Если кнопка не работает, скопируйте ссылку:<br>
      <span style="color:#c42852;word-break:break-all">${esc(href)}</span>
    </p>`;
}

/**
 * Отправка. Никогда не бросает исключение наружу — вызывающий код
 * не должен зависеть от доступности почтового сервера.
 * @returns {Promise<{sent:boolean, reason?:string}>}
 */
async function send({ to, subject, html, text }) {
  if (!CONFIGURED) {
    // Режим разработки: печатаем письмо в лог вместо отправки
    logger.info('mail.console', { meta: { to: '<скрыто>', subject } });
    console.log('\n──── ПИСЬМО (SMTP не настроен) ────');
    console.log('Кому:', to);
    console.log('Тема:', subject);
    console.log(text || html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400));
    console.log('───────────────────────────────────\n');
    return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
  }

  try {
    await transporter.sendMail({ from: SMTP_FROM, to, subject, html, text });
    logger.info('mail.sent', { meta: { subject } });
    return { sent: true };
  } catch (err) {
    logger.error('mail.failed', { meta: { subject, message: err.message } });
    return { sent: false, reason: err.message };
  }
}

/* ── Готовые письма ────────────────────────────────────────────── */

function sendPasswordReset(to, token) {
  const link = `${APP_ORIGIN}/pages/reset-password.html?token=${encodeURIComponent(token)}`;
  return send({
    to,
    subject: 'FLIXGAME — восстановление пароля',
    text: `Для смены пароля перейдите по ссылке (действует 1 час): ${link}`,
    html: wrap('Восстановление пароля',
      `<p style="font-size:14px;color:#9a8070;line-height:1.7;margin:0">
         Мы получили запрос на смену пароля. Ссылка действует <b style="color:#fff8e8">1 час</b>
         и сработает только один раз.
       </p>${button(link, 'Задать новый пароль')}`)
  });
}

function sendEmailVerification(to, token) {
  const link = `${APP_ORIGIN}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
  return send({
    to,
    subject: 'FLIXGAME — подтверждение email',
    text: `Подтвердите адрес, перейдя по ссылке (действует 24 часа): ${link}`,
    html: wrap('Подтвердите email',
      `<p style="font-size:14px;color:#9a8070;line-height:1.7;margin:0">
         До подтверждения адреса пополнение, вывод и ставки недоступны.
         Ссылка действует <b style="color:#fff8e8">24 часа</b>.
       </p>${button(link, 'Подтвердить адрес')}`)
  });
}

module.exports = { send, sendPasswordReset, sendEmailVerification, CONFIGURED };
