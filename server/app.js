import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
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
import { saveDemo, UploadError } from './upload.js';
import { sampleMatch } from './sample.js';

const CSP = [
  "default-src 'self'",
  "style-src 'self' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
  "font-src https://fonts.gstatic.com https://cdnjs.cloudflare.com",
  "img-src 'self' data:",
  "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

export async function buildApp(config, { logger = false } = {}) {
  const app = Fastify({ logger, trustProxy: config.trustProxy, requestTimeout: 0 });
  const store = new Store(config.dataDir);
  await store.init();
  const queue = new AnalysisQueue(store, config, app.log);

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
    if (status >= 500) req.log.error(err);
    const message = err instanceof UploadError ? err.message
      : status === 429 ? 'Слишком много загрузок. Попробуйте позже.'
        : status >= 500 ? 'Внутренняя ошибка сервера.' : 'Некорректный запрос.';
    reply.code(status).send({ error: message });
  });

  app.get('/api/health', async () => ({ ok: true, queue: queue.size }));

  let uploading = 0;
  app.post('/api/matches', {
    config: { rateLimit: { max: config.uploadsPerHour, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    if (queue.size + uploading >= config.maxQueue) throw new UploadError('Очередь заполнена. Попробуйте через несколько минут.', 503);
    if (!req.isMultipart()) throw new UploadError('Отправьте файл .dem.');
    uploading++;
    try {
      const file = await req.file();
      if (!file) throw new UploadError('Файл не выбран.');
      const id = randomUUID();
      await saveDemo(file.file, store.demoPath(id));
      const match = {
        id, status: 'queued',
        fileName: path.basename(file.filename || 'demo.dem').slice(0, 200),
        createdAt: new Date().toISOString(),
      };
      await store.save(match);
      queue.push(match);
      return reply.code(202).send({ id, status: match.status });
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
    return match.status === 'queued' ? { ...match, ahead: queue.position(match.id) } : match;
  });

  app.get('/terms', async (_req, reply) => {
    const body = marked.parse(await fs.readFile(path.join(ROOT, 'terms.md'), 'utf8'));
    reply.type('text/html; charset=utf-8');
    return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Правила хранения — CS2 DemoAI</title><link rel="stylesheet" href="/style.css"></head><body><main class="terms"><a href="/">← На главную</a>${body}</main></body></html>`;
  });

  const runCleanup = () => cleanup(store, config).catch((err) => app.log.error(err));
  let timer;
  app.addHook('onReady', async () => {
    await queue.restore();
    await runCleanup();
    timer = setInterval(runCleanup, config.cleanupIntervalMs);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await queue.stop();
  });

  return app;
}
