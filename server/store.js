import fs from 'node:fs/promises';
import path from 'node:path';

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Хранилище на файлах: один JSON на матч, демки и клипы отдельно. */
export class Store {
  constructor(dataDir) {
    this.matches = path.join(dataDir, 'matches');
    this.demos = path.join(dataDir, 'demos');
    this.clips = path.join(dataDir, 'clips');
  }

  async init() {
    for (const dir of [this.matches, this.demos, this.clips]) await fs.mkdir(dir, { recursive: true });
  }

  /** Сколько места занимают все данные сайта, в байтах. */
  async usedBytes() {
    let total = 0;
    for (const dir of [this.matches, this.demos, this.clips]) {
      for (const name of await fs.readdir(dir)) {
        total += (await fs.stat(path.join(dir, name)).catch(() => null))?.size ?? 0;
      }
    }
    return total;
  }

  demoPath(id) {
    return path.join(this.demos, `${id}.dem`);
  }

  async save(match) {
    // Запись через временный файл: при падении не останется половины JSON.
    const file = path.join(this.matches, `${match.id}.json`);
    await fs.writeFile(`${file}.tmp`, JSON.stringify(match));
    await fs.rename(`${file}.tmp`, file);
  }

  async get(id) {
    if (!ID.test(id)) return null;
    try {
      return JSON.parse(await fs.readFile(path.join(this.matches, `${id}.json`), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async listUnfinished() {
    const found = [];
    for (const name of await fs.readdir(this.matches)) {
      if (!name.endsWith('.json')) continue;
      const match = await this.get(name.slice(0, -5));
      if (match && (match.status === 'queued' || match.status === 'processing')) found.push(match);
    }
    return found.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  clipName(id, mistakeId) {
    return `${id}_${mistakeId}.mp4`;
  }

  clipPath(id, mistakeId) {
    return path.join(this.clips, this.clipName(id, mistakeId));
  }

  /** Время загрузки каждого клипа матча: { номер ошибки: мс }. */
  async listClips(id) {
    const clips = {};
    for (const name of await fs.readdir(this.clips)) {
      const mistakeId = name.startsWith(`${id}_`) && name.match(/_(\d+)\.mp4$/)?.[1];
      if (!mistakeId) continue;
      const stat = await fs.stat(path.join(this.clips, name)).catch(() => null);
      if (stat) clips[mistakeId] = stat.mtimeMs;
    }
    return clips;
  }

  async removeDemo(id) {
    await fs.rm(this.demoPath(id), { force: true });
  }

  /** Срок хранения демки отсчитывается от завершения анализа. */
  async touchDemo(id) {
    const now = new Date();
    await fs.utimes(this.demoPath(id), now, now);
  }
}
