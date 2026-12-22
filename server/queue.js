import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WORKER = fileURLToPath(new URL('./worker.js', import.meta.url));

export function runWorker(file, timeoutMs, onStart = () => {}) {
  return new Promise((resolve) => {
    const child = fork(WORKER, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    onStart(child);
    let reply = null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.once('message', (message) => { reply = message; });
    child.once('error', () => child.kill('SIGKILL'));
    child.once('close', () => {
      clearTimeout(timer);
      resolve(reply ?? {
        ok: false,
        error: timedOut ? 'Анализ занял слишком много времени.' : 'Анализ прервался. Возможно, файл повреждён.',
      });
    });
    child.send(file, () => {});
  });
}

/** Очередь в памяти, по одной демке за раз. Незавершённые матчи поднимаются с диска. */
export class AnalysisQueue {
  #pending = [];
  #running = null;
  #child = null;
  #stopped = false;

  constructor(store, config, log = console) {
    this.store = store;
    this.config = config;
    this.log = log;
  }

  get size() {
    return this.#pending.length + (this.#running ? 1 : 0);
  }

  async restore() {
    for (const match of await this.store.listUnfinished()) this.push(match);
  }

  push(match) {
    this.#pending.push(match);
    this.#next();
  }

  /** Сколько матчей впереди. */
  position(id) {
    const index = this.#pending.findIndex((m) => m.id === id);
    return index === -1 ? 0 : index + (this.#running ? 1 : 0);
  }

  async stop() {
    this.#stopped = true;
    this.#child?.kill('SIGKILL');
    await this.#running;
  }

  #next() {
    if (this.#running || this.#stopped || !this.#pending.length) return;
    const match = this.#pending.shift();
    this.#running = this.#process(match)
      .catch((err) => this.log.error(err))
      .finally(() => {
        this.#running = null;
        this.#child = null;
        this.#next();
      });
  }

  async #process(match) {
    await this.store.save({ ...match, status: 'processing' });
    const reply = await runWorker(this.store.demoPath(match.id), this.config.parseTimeoutMs, (child) => { this.#child = child; });
    if (this.#stopped && !reply.ok) return; // после перезапуска анализ начнётся заново
    const finishedAt = new Date().toISOString();
    if (reply.ok) {
      await this.store.touchDemo(match.id);
      await this.store.save({ ...match, status: 'done', finishedAt, result: reply.result });
    } else {
      await this.store.save({ ...match, status: 'failed', finishedAt, error: reply.error });
      await this.store.removeDemo(match.id);
    }
  }
}
