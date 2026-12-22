import fs from 'node:fs/promises';
import path from 'node:path';

const GB = 1024 ** 3;

/** Отправлено байт в интернет с момента запуска сервера. Вне Linux возвращает null. */
async function readSentBytes() {
  try {
    const routes = (await fs.readFile('/proc/net/route', 'utf8')).split('\n').map((l) => l.trim().split(/\s+/));
    const iface = routes.find((r) => r[1] === '00000000')?.[0];
    const line = (await fs.readFile('/proc/net/dev', 'utf8')).split('\n').find((l) => l.trim().startsWith(`${iface}:`));
    const sent = Number(line?.split(':')[1].trim().split(/\s+/)[8]);
    return Number.isFinite(sent) ? sent : null;
  } catch {
    return null;
  }
}

/** Занятая доля диска в процентах, как её считает df. */
async function readDiskPercent(dir) {
  const { blocks, bfree, bavail } = await fs.statfs(dir);
  const used = blocks - bfree;
  return used + bavail ? (used / (used + bavail)) * 100 : 0;
}

/**
 * Следит за лимитами сервера. У порога загрузка файлов останавливается,
 * а владелец получает сообщение в Telegram. Остальной сайт работает.
 */
export class LimitMonitor {
  constructor(store, config, log, readers = {}) {
    this.store = store;
    this.config = config;
    this.log = log;
    this.file = path.join(config.dataDir, 'limits.json');
    this.sentBytes = readers.sentBytes ?? readSentBytes;
    this.diskPercent = readers.diskPercent ?? (() => readDiskPercent(config.dataDir));
    this.state = { reasons: [], pending: false, traffic: null };
  }

  get paused() {
    return this.state.reasons.length > 0;
  }

  async init() {
    try {
      this.state = { ...this.state, ...JSON.parse(await fs.readFile(this.file, 'utf8')) };
    } catch (err) {
      if (err.code !== 'ENOENT') this.log.error(err, 'limits.json не прочитан, счётчики начаты заново');
    }
  }

  /** Повторный вызов во время проверки получает её же результат. */
  check(now = new Date()) {
    this.running ??= this.run(now).finally(() => { this.running = null; });
    return this.running;
  }

  async run(now) {
    const usage = await this.measure(now);
    const before = this.state.reasons;
    // Останов на пороге, запуск на 5% ниже: иначе режим переключался бы туда и обратно.
    const { limitPercent } = this.config;
    this.state.reasons = usage
      .filter((u) => u.percent >= limitPercent - (this.state.reasons.includes(u.key) ? 5 : 0))
      .map((u) => u.key);
    // Сообщаем об остановке, о каждой новой причине и о возобновлении.
    const isNews = this.state.reasons.some((key) => !before.includes(key)) || (before.length > 0 && !this.paused);
    if (isNews) {
      this.state.pending = true;
      this.log.warn({ reasons: this.state.reasons }, this.paused ? 'загрузка остановлена' : 'загрузка включена');
    }
    await this.save();
    if (this.state.pending && await this.notify(this.message(usage))) {
      this.state.pending = false;
      await this.save();
    }
  }

  async measure(now) {
    const { maxStorageBytes, trafficLimitBytes } = this.config;
    const stored = await this.store.usedBytes();
    const usage = [
      {
        key: 'storage', name: 'место для демок и видео', percent: (stored / maxStorageBytes) * 100,
        detail: `${(stored / GB).toFixed(1)} из ${(maxStorageBytes / GB).toFixed(0)} ГБ`,
        recovery: 'Место освободится само: демки удаляются через 48 часов, видео через 7 дней.',
      },
      {
        key: 'disk', name: 'диск сервера', percent: await this.diskPercent(),
        detail: 'вместе с системой', recovery: 'Если место не освободится за 2-3 дня, проверьте диск сервера.',
      },
    ];
    const sent = await this.countTraffic(now);
    if (sent !== null) {
      usage.push({
        key: 'traffic', name: 'исходящий трафик за месяц', percent: (sent / trafficLimitBytes) * 100,
        detail: `${(sent / 1e9).toFixed(1)} из ${(trafficLimitBytes / 1e9).toFixed(0)} ГБ`,
        recovery: 'Счётчик обнулится 1-го числа следующего месяца.',
      });
    }
    return usage;
  }

  /** Счётчик системы обнуляется при перезагрузке, поэтому месячная сумма копится в файле. */
  async countTraffic(now) {
    const counter = await this.sentBytes();
    if (counter === null) return null;
    const month = now.toISOString().slice(0, 7);
    const last = this.state.traffic;
    const added = !last ? 0 : counter >= last.counter ? counter - last.counter : counter;
    this.state.traffic = { month, counter, bytes: (last?.month === month ? last.bytes : 0) + added };
    return this.state.traffic.bytes;
  }

  message(usage) {
    if (!this.paused) return '✅ CS2 DemoAI: загрузка демок снова включена. Лимиты в норме.';
    const reasons = usage.filter((u) => this.state.reasons.includes(u.key));
    return [
      '⚠️ CS2 DemoAI: загрузка демок и видео временно остановлена.',
      '', 'Причина:',
      ...reasons.map((u) => `• ${u.name}: ${Math.floor(u.percent)}% (${u.detail}). ${u.recovery}`),
      '', 'Сайт работает: готовые разборы открываются. Загрузка включится сама, когда показатели снизятся.',
    ].join('\n');
  }

  /** true, если сообщение доставлено или бот не настроен. При сбое попытка повторится. */
  async notify(text) {
    const { telegramToken, telegramChatId, telegramUrl } = this.config;
    if (!telegramToken || !telegramChatId) return true;
    try {
      const res = await fetch(`${telegramUrl}/bot${telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: telegramChatId, text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return true;
      this.log.error({ status: res.status }, 'Telegram не принял сообщение');
    } catch (err) {
      // Адрес запроса содержит токен, поэтому в журнал идёт только вид ошибки.
      this.log.error({ reason: err.name }, 'Telegram недоступен');
    }
    return false;
  }

  async save() {
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(this.state));
    await fs.rename(`${this.file}.tmp`, this.file);
  }
}
