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

  async removeDemo(id) {
    await fs.rm(this.demoPath(id), { force: true });
  }

  /** Срок хранения демки отсчитывается от завершения анализа. */
  async touchDemo(id) {
    const now = new Date();
    await fs.utimes(this.demoPath(id), now, now);
  }
}
