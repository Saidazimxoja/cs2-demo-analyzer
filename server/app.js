import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { marked } from 'marked';
import { ROOT } from './config.js';
import { Store } from './store.js';
import { AnalysisQueue } from './queue.js';
import { cleanup } from './cleanup.js';
import { saveClip, saveDemo, UploadError } from './upload.js';
import { Assistant, ChatError, parseMessages } from './assistant.js';
import { LimitMonitor } from './limits.js';
import { sampleMatch } from './sample.js';

const CSP = [
  "default-src 'self'",
  "style-src 'self' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
  "font-src https://fonts.gstatic.com https://cdnjs.cloudflare.com",
  "img-src 'self' data:",
  "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

export async function buildApp(config, { logger = false, limitReaders } = {}) {
  const app = Fastify({ logger, trustProxy: config.trustProxy, requestTimeout: 0 });
  const store = new Store(config.dataDir);
  await store.init();
  const queue = new AnalysisQueue(store, config, app.log);

  const limits = new LimitMonitor(store, config, app.log, limitReaders);
  await limits.init();

  const assistant = new Assistant(config, app.log);

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 0 }, throwFileSizeLimit: false });
  await app.register(fastifyStatic, { root: path.join(ROOT, 'public') });

  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500 && !(err instanceof UploadError)) req.log.error(err);
    const message = err instanceof UploadError || err instanceof ChatError ? err.message
      : status === 429 ? 'Слишком много запросов. Попробуйте позже.'
        : status === 404 ? 'Не найдено.' : status >= 500 ? 'Внутренняя ошибка сервера.' : 'Некорректный запрос.';
    reply.code(status).send({ error: message });
  });

  app.get('/api/health', async () => ({ ok: true, queue: queue.size }));

  app.get('/api/status', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { uploadsPaused: limits.paused };
  });

  async function requireSpace() {
    if (limits.paused) throw new UploadError('Загрузка временно остановлена: достигнут лимит сервера. Готовые разборы доступны, попробуйте позже.', 503);
    if (await store.usedBytes() >= config.maxStorageBytes) {
      throw new UploadError('На сервере закончилось место. Попробуйте позже: старые файлы удаляются автоматически.', 507);
    }
  }

  let uploading = 0;
  app.post('/api/matches', {
    config: { rateLimit: { max: config.uploadsPerHour, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    if (queue.size + uploading >= config.maxQueue) throw new UploadError('Очередь заполнена. Попробуйте через несколько минут.', 503);
    if (!req.isMultipart()) throw new UploadError('Отправьте файл .dem.');
    await requireSpace();
    uploading++;
    try {
      const file = await req.file();
      if (!file) throw new UploadError('Файл не выбран.');
      const id = randomUUID();
      await saveDemo(file.file, store.demoPath(id));
      // Ключ получает только загрузивший. На диске хранится лишь его хеш.
      const ownerKey = randomBytes(24).toString('base64url');
      const match = {
        id, status: 'queued', ownerHash: hashKey(ownerKey),
        fileName: path.basename(file.filename || 'demo.dem').slice(0, 200),
        createdAt: new Date().toISOString(),
      };
      await store.save(match);
      queue.push(match);
      return reply.code(202).send({ id, status: match.status, ownerKey });
    } finally {
      uploading--;
    }
  });

  const sample = { id: 'sample', status: 'done', sample: true, result: sampleMatch() };
  app.get('/api/matches/sample', async () => sample);

  app.get('/api/matches/:id', async (req, reply) => {
    const match = await store.get(req.params.id);
    if (!match) return reply.code(404).send({ error: 'Матч не найден.' });
    reply.header('Cache-Control', 'no-store');
    const { ownerHash, ...visible } = match;
    if (match.status === 'queued') visible.ahead = queue.position(match.id);
    if (match.status === 'done') {
      visible.clips = await clipExpiry(match.id);
      visible.assistant = assistant.enabled;
    }
    return visible;
  });

  /** Когда будет удалён каждый клип: { номер ошибки: дата }. */
  async function clipExpiry(id) {
    const clips = await store.listClips(id);
    return Object.fromEntries(Object.entries(clips).map(([k, at]) => [k, new Date(at + config.clipTtlMs).toISOString()]));
  }

  async function findMistake(req) {
    const match = await store.get(req.params.id);
    const mistake = match?.result?.mistakes.find((m) => String(m.id) === req.params.mistakeId);
    if (!mistake) throw new UploadError('Ошибка матча не найдена.', 404);
    return { match, mistake };
  }

  function requireOwner(req, match, message = 'Менять видео может только тот, кто загрузил матч.') {
    const given = Buffer.from(hashKey(req.headers['x-owner-key'] ?? ''));
    const expected = Buffer.from(match.ownerHash ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UploadError(message, 403);
    }
  }

  const clipUrl = '/api/matches/:id/clips/:mistakeId';

  app.post(clipUrl, {
    config: { rateLimit: { max: config.clipsPerHour, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const { match, mistake } = await findMistake(req);
    requireOwner(req, match);
    if (!req.isMultipart()) throw new UploadError('Отправьте видео MP4.');
    await requireSpace();
    const file = await req.file({ limits: { fileSize: config.maxClipBytes } });
    if (!file) throw new UploadError('Файл не выбран.');
    // Старый клип заменяется, только когда новый загружен целиком.
    const target = store.clipPath(match.id, mistake.id);
    const temp = `${target}.${randomUUID()}.part`;
    await saveClip(file.file, temp);
    await fs.rename(temp, target);
    return reply.code(201).send({ clips: await clipExpiry(match.id) });
  });

  app.get(clipUrl, async (req, reply) => {
    const { match, mistake } = await findMistake(req);
    reply.header('Cache-Control', 'no-store');
    return reply.sendFile(store.clipName(match.id, mistake.id), store.clips, { cacheControl: false });
  });

  app.delete(clipUrl, async (req) => {
    const { match, mistake } = await findMistake(req);
    requireOwner(req, match);
    await fs.rm(store.clipPath(match.id, mistake.id), { force: true });
    return { clips: await clipExpiry(match.id) };
  });

  app.post('/api/matches/:id/chat', {
    bodyLimit: 512 * 1024,
    config: { rateLimit: { max: config.questionsPerHour, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const match = await store.get(req.params.id);
    if (match?.status !== 'done') throw new ChatError('Матч не найден.', 404);
    requireOwner(req, match, 'Задавать вопросы может только тот, кто загрузил матч.');
    if (!assistant.enabled) throw new ChatError('Ассистент не настроен: не задан ключ API.', 503);
    const messages = parseMessages(req.body);
    assistant.reserve();

    // Закрытая вкладка прерывает запрос к ИИ, чтобы не платить за ненужный ответ.
    const abort = new AbortController();
    reply.raw.once('close', () => abort.abort());
    const lines = async function* () {
      for await (const event of assistant.answer(match.result, messages, abort.signal)) yield `${JSON.stringify(event)}\n`;
    };
    reply.header('Cache-Control', 'no-store').type('application/x-ndjson; charset=utf-8');
    return reply.send(Readable.from(lines()));
  });

  app.get('/terms', async (_req, reply) => {
    const body = marked.parse(await fs.readFile(path.join(ROOT, 'terms.md'), 'utf8'));
    reply.type('text/html; charset=utf-8');
    return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Правила хранения — CS2 DemoAI</title><link rel="stylesheet" href="/style.css"></head><body><main class="terms"><a href="/">← На главную</a>${body}</main></body></html>`;
  });

  const runCleanup = () => cleanup(store, config).catch((err) => app.log.error(err));
  const checkLimits = () => limits.check().catch((err) => app.log.error(err));
  let timer;
  let limitTimer;
  app.addHook('onReady', async () => {
    await queue.restore();
    await runCleanup();
    timer = setInterval(runCleanup, config.cleanupIntervalMs);
    timer.unref();
    await checkLimits();
    limitTimer = setInterval(checkLimits, config.limitCheckMs);
    limitTimer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    clearInterval(limitTimer);
    await queue.stop();
  });

  return app;
}
