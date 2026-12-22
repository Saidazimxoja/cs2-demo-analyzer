import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { LimitMonitor } from '../server/limits.js';
import { Store } from '../server/store.js';

const log = { warn() {}, error() {} };

async function setup(t, { env = {}, disk = 10, sent = 0 } = {}) {
  const values = { disk, sent, telegramStatus: 200 };
  const messages = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (values.telegramStatus === 200) messages.push({ url: req.url, ...JSON.parse(body) });
      res.writeHead(values.telegramStatus).end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs2-limits-'));
  const config = loadConfig({
    DATA_DIR: dir, TELEGRAM_BOT_TOKEN: '1:t', TELEGRAM_CHAT_ID: '42', TRAFFIC_LIMIT_GB: '100',
    TELEGRAM_API_URL: `http://127.0.0.1:${server.address().port}`, ...env,
  });
  const store = new Store(dir);
  await store.init();
  const readers = { diskPercent: async () => values.disk, sentBytes: async () => values.sent };
  const create = async () => {
    const monitor = new LimitMonitor(store, config, log, readers);
    await monitor.init();
    return monitor;
  };
  t.after(async () => {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { values, messages, dir, config, readers, create };
}

test('у 80% загрузка останавливается с одним сообщением, ниже 75% включается', async (t) => {
  const { values, messages, create } = await setup(t, { disk: 79.9 });
  const monitor = await create();
  await monitor.check();
  assert.equal(monitor.paused, false);
  values.disk = 80;
  await monitor.check();
  await monitor.check();
  assert.equal(monitor.paused, true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].url, '/bot1:t/sendMessage');
  assert.equal(messages[0].chat_id, '42');
  assert.match(messages[0].text, /остановлена[\s\S]*диск сервера: 80%/);
  values.disk = 76;
  await monitor.check();
  assert.equal(monitor.paused, true);
  values.disk = 74;
  await monitor.check();
  assert.equal(monitor.paused, false);
  assert.equal(messages.length, 2);
  assert.match(messages[1].text, /снова включена/);
});

test('после перезапуска сообщение не повторяется, новая причина приходит отдельно', async (t) => {
  const { values, messages, create } = await setup(t, { disk: 90 });
  await (await create()).check();
  const restarted = await create();
  assert.equal(restarted.paused, true);
  await restarted.check();
  assert.equal(messages.length, 1);
  values.sent = 85e9;
  await restarted.check();
  assert.equal(messages.length, 2);
  assert.match(messages[1].text, /диск сервера[\s\S]*исходящий трафик за месяц: 85%/);
});

test('недоставленное сообщение отправляется при следующей проверке', async (t) => {
  const { values, messages, create } = await setup(t, { disk: 90 });
  values.telegramStatus = 500;
  const monitor = await create();
  await monitor.check();
  assert.equal(monitor.paused, true);
  assert.equal(messages.length, 0);
  values.telegramStatus = 200;
  await monitor.check();
  assert.equal(messages.length, 1);
});

test('трафик копится через перезагрузку и обнуляется с новым месяцем', async (t) => {
  const { values, create } = await setup(t, { sent: 500e9 });
  const monitor = await create();
  const at = (day) => monitor.check(new Date(`2026-${day}T12:00:00Z`));
  await at('03-01');
  assert.equal(monitor.state.traffic.bytes, 0);
  values.sent = 550e9;
  await at('03-02');
  values.sent = 35e9; // сервер перезагрузился, счётчик начался с нуля
  await at('03-03');
  assert.equal(monitor.state.traffic.bytes, 85e9);
  assert.equal(monitor.paused, true);
  values.sent = 36e9;
  await at('04-01');
  assert.equal(monitor.state.traffic.bytes, 1e9);
  assert.equal(monitor.paused, false);
});

test('при остановке загрузка отклоняется, а сайт и разборы открываются', async (t) => {
  const { config, readers, dir } = await setup(t, { disk: 85 });
  const app = await buildApp(config, { limitReaders: readers });
  await app.ready();
  t.after(() => app.close());
  const res = await app.inject({
    method: 'POST', url: '/api/matches', headers: { 'content-type': 'multipart/form-data; boundary=b' },
    payload: '--b\r\nContent-Disposition: form-data; name="f"; filename="a.dem"\r\n\r\nPBDEMS2\0abc\r\n--b--\r\n',
  });
  assert.equal(res.statusCode, 503);
  assert.match(res.json().error, /временно остановлена/);
  assert.deepEqual(await fs.readdir(path.join(dir, 'demos')), []);
  assert.deepEqual((await app.inject('/api/status')).json(), { uploadsPaused: true });
  assert.equal((await app.inject('/')).statusCode, 200);
  assert.equal((await app.inject('/api/matches/sample')).statusCode, 200);
});

test('настоящие показатели сервера читаются', async (t) => {
  const { create } = await setup(t);
  const monitor = await create();
  const real = new LimitMonitor(monitor.store, monitor.config, log);
  const disk = await real.diskPercent();
  assert.ok(disk >= 0 && disk <= 100);
  if (process.platform === 'linux') assert.ok(await real.sentBytes() > 0);
});
