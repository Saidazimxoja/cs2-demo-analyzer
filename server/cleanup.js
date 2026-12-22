import fs from 'node:fs/promises';
import path from 'node:path';

async function removeOlderThan(dir, ttlMs, now, keep) {
  let removed = 0;
  for (const name of await fs.readdir(dir)) {
    if (keep.has(path.parse(name).name)) continue;
    const file = path.join(dir, name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile() && now - stat.mtimeMs > ttlMs) {
      await fs.rm(file, { force: true });
      removed++;
    }
  }
  return removed;
}

/** Удаляет демки старше 48 часов и клипы старше 7 дней (см. terms.md). */
export async function cleanup(store, config, now = Date.now()) {
  const active = new Set((await store.listUnfinished()).map((m) => m.id));
  return {
    demos: await removeOlderThan(store.demos, config.demoTtlMs, now, active),
    clips: await removeOlderThan(store.clips, config.clipTtlMs, now, new Set()),
  };
}
