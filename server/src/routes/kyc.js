/* ══════════════════════════════════════════════════════════════════
   KYC — ЗАГРУЗКА ДОКУМЕНТОВ  (ШАГ 11)
   ──────────────────────────────────────────────────────────────────
   Загрузка файлов — самый частый способ получить выполнение кода на
   сервере. Поэтому здесь несколько независимых рубежей:

     1. multer держит файл в памяти, а не пишет на диск сырым;
     2. sharp разбирает содержимое и подтверждает, что это картинка,
        а не переименованный скрипт с расширением .jpg;
     3. изображение ПЕРЕСОБИРАЕТСЯ в новый JPEG — вместе с метаданными
        уничтожается всё, что могло быть спрятано внутри файла;
     4. имя файла задаём сами (sha256), пользовательское не используем;
     5. каталог uploads/ закрыт от раздачи веб-сервером.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const db = require('../db');
const v = require('../security/validators');
const { requireAuth } = require('../middleware/requireRole');
const { rateLimit } = require('../security/rateLimit');
const { logger } = require('../security/logger');
const alerts = require('../security/alerts');

const router = express.Router();

const UPLOAD_ROOT = process.env.UPLOAD_DIR ||
  path.join(__dirname, '..', '..', 'uploads', 'kyc');
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

const MAX_BYTES = 10 * 1024 * 1024;   // 10 МБ
const MAX_DIMENSION = 2000;

const DOC_TYPES = new Set(['passport', 'id_card', 'driver_license', 'utility_bill', 'selfie']);

/* Храним в памяти: на диск попадёт только то, что прошло sharp.
   diskStorage записал бы сырой файл до всякой проверки. */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 5 },
  fileFilter(req, file, cb) {
    // Заголовок можно подделать — это лишь первичный отсев
    if (!['image/jpeg', 'image/png'].includes(file.mimetype)) {
      return cb(Object.assign(new Error('BAD_MIME'), { code: 'BAD_MIME' }));
    }
    cb(null, true);
  }
});

const kycLimit = rateLimit({
  name: 'kyc_upload', max: 5, windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000
});

/* ══════════ ЗАГРУЗКА ══════════ */
router.post('/kyc/submit', requireAuth, kycLimit, (req, res) => {
  upload.single('file')(req, res, async err => {
    if (err) {
      const code = err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE'
                 : err.code === 'BAD_MIME' ? 'BAD_FILE_TYPE'
                 : 'UPLOAD_FAILED';
      const message = code === 'FILE_TOO_LARGE' ? 'Файл больше 10 МБ'
                    : code === 'BAD_FILE_TYPE' ? 'Допустимы только JPEG и PNG'
                    : 'Не удалось загрузить файл';
      logger.security('kyc.upload_rejected', logger.ctx(req, { code }));
      return res.status(400).json({ error: code, message });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'NO_FILE', message: 'Файл не приложен' });
    }

    const docType = v.asString(req.body && req.body.docType);
    if (!docType || !DOC_TYPES.has(docType)) {
      return res.status(400).json({ error: 'BAD_DOC_TYPE', message: 'Выберите тип документа' });
    }

    // Уже есть документ на рассмотрении — второй не нужен
    if (db.pendingKycCount(req.user.id) > 0) {
      return res.status(409).json({
        error: 'ALREADY_PENDING',
        message: 'Ваш документ уже на проверке'
      });
    }

    try {
      /* sharp читает реальную структуру файла. Переименованный
         скрипт или zip сюда просто не пройдёт. */
      const image = sharp(req.file.buffer, { limitInputPixels: 50e6 });
      const meta = await image.metadata();

      if (!['jpeg', 'png'].includes(meta.format)) {
        logger.security('kyc.fake_image', logger.ctx(req, { format: meta.format }));
        return res.status(400).json({
          error: 'BAD_FILE_TYPE',
          message: 'Файл не является изображением JPEG или PNG'
        });
      }
      if (!meta.width || !meta.height || meta.width < 200 || meta.height < 200) {
        return res.status(400).json({
          error: 'IMAGE_TOO_SMALL',
          message: 'Изображение слишком мелкое — документ будет не разобрать'
        });
      }

      /* Пересборка в новый JPEG. rotate() применяет EXIF-ориентацию
         и заодно отбрасывает сами EXIF — вместе с геометкой, на
         которой видно, где живёт человек. */
      const processed = await image
        .rotate()
        .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer();

      // Имя — от содержимого, а не от пользователя: обход каталога исключён
      const hash = crypto.createHash('sha256').update(processed).digest('hex');
      const userDir = path.join(UPLOAD_ROOT, String(req.user.id));
      fs.mkdirSync(userDir, { recursive: true });

      const filePath = path.join(userDir, hash + '.jpg');
      fs.writeFileSync(filePath, processed, { mode: 0o600 });

      // В БД — относительный путь: абсолютный ломается при переезде
      const relative = path.posix.join('kyc', String(req.user.id), hash + '.jpg');
      const submissionId = db.createKycSubmission(req.user.id, docType, relative, hash);

      logger.info('kyc.submitted', logger.ctx(req, {
        submissionId, docType,
        originalBytes: req.file.size, storedBytes: processed.length
      }));
      alerts.sendAlert('kyc_submitted', { userId: req.user.id, docType });

      return res.status(201).json({
        ok: true,
        submissionId,
        status: 'pending',
        message: 'Документ загружен и отправлен на проверку'
      });

    } catch (e) {
      logger.error('kyc.process_failed', logger.ctx(req, { message: e.message }));
      return res.status(400).json({
        error: 'BAD_IMAGE',
        message: 'Не удалось обработать изображение'
      });
    }
  });
});

/* ══════════ СТАТУС ══════════ */
router.get('/kyc/status', requireAuth, (req, res) => {
  const latest = db.latestKyc(req.user.id);
  const full = db.findUserFull(req.user.id);

  res.set('Cache-Control', 'no-store');
  res.json({
    status: full.kyc_status,
    docTypes: [...DOC_TYPES],
    submission: latest ? {
      id: latest.id,
      docType: latest.doc_type,
      status: latest.status,
      reason: latest.reason,
      submittedAt: new Date(latest.created_at).toISOString(),
      reviewedAt: latest.reviewed_at ? new Date(latest.reviewed_at).toISOString() : null
    } : null
  });
});

module.exports = router;
