import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOUR = 60 * 60 * 1000;

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env = process.env) {
  const num = (name, fallback) => {
    if (!env[name]) return fallback;
    const value = Number(env[name]);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} должно быть положительным числом`);
    return value;
  };
  const limitPercent = num('LIMIT_PERCENT', 80);
  if (limitPercent > 100) throw new Error('LIMIT_PERCENT должно быть не больше 100');
  return {
    port: num('PORT', 3000),
    host: env.HOST || '127.0.0.1',
    dataDir: path.resolve(env.DATA_DIR || path.join(ROOT, 'data')),
    maxUploadBytes: num('MAX_UPLOAD_MB', 1024) * 1024 * 1024,
    maxClipBytes: num('MAX_CLIP_MB', 200) * 1024 * 1024,
    maxStorageBytes: num('MAX_STORAGE_GB', 20) * 1024 ** 3,
    // При этом проценте любого лимита загрузка останавливается.
    limitPercent,
    trafficLimitBytes: num('TRAFFIC_LIMIT_GB', 10_000) * 1e9,
    telegramToken: env.TELEGRAM_BOT_TOKEN?.trim() || null,
    telegramChatId: env.TELEGRAM_CHAT_ID?.trim() || null,
    telegramUrl: env.TELEGRAM_API_URL || 'https://api.telegram.org',
    limitCheckMs: 60 * 1000,
    maxQueue: num('MAX_QUEUE', 20),
    uploadsPerHour: num('UPLOADS_PER_HOUR', 20),
    clipsPerHour: num('CLIPS_PER_HOUR', 60),
    anthropicApiKey: env.ANTHROPIC_API_KEY?.trim() || null,
    anthropicBaseUrl: env.ANTHROPIC_BASE_URL || undefined,
    questionsPerHour: num('QUESTIONS_PER_HOUR', 30),
    assistantDailyLimit: num('ASSISTANT_DAILY_LIMIT', 100),
    parseTimeoutMs: num('PARSE_TIMEOUT_SEC', 300) * 1000,
    // Включать только за своим обратным прокси, иначе клиент сможет подделать IP.
    trustProxy: env.TRUST_PROXY === '1',
    demoTtlMs: 48 * HOUR,
    clipTtlMs: 7 * 24 * HOUR,
    cleanupIntervalMs: HOUR,
  };
}
