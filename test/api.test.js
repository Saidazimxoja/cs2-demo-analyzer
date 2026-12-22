import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { cleanup } from '../server/cleanup.js';
import { sampleMatch } from '../server/sample.js';
import { createHash } from 'node:crypto';
import { Store } from '../server/store.js';

const HOUR = 3600 * 1000;

async function setup(t, env = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs2-'));
  const config = { ...loadConfig({ DATA_DIR: dir }), ...env };
  const app = await buildApp(config, { limitReaders: { diskPercent: async () => 0 } });
  await app.ready();
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const post = (content, name = 'match.dem', url = '/api/matches', headers = {}) => {
    const form = new FormData();
    form.append('demo', new Blob([content]), name);
    return new Response(form).arrayBuffer().then((body) => app.inject({
      method: 'POST', url, payload: Buffer.from(body),
      headers: { ...headers, 'content-type': `multipart/form-data; boundary=${Buffer.from(body).toString('latin1').match(/^--(.+)\r\n/)[1]}` },
    }));
  };
  const finished = async (id) => {
    for (let i = 0; i < 300; i++) {
      const match = (await app.inject(`/api/matches/${id}`)).json();
      if (match.status === 'done' || match.status === 'failed') return match;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Анализ не завершился');
  };
  return { app, config, dir, post, finished };
}

const demos = (dir) => fs.readdir(path.join(dir, 'demos'));

test('не-демка и демка CS:GO отклоняются, файл не остаётся на диске', async (t) => {
  const { dir, post } = await setup(t);
  const text = await post('просто текстовый файл');
  assert.equal(text.statusCode, 415);
  const csgo = await post('HL2DEMO\0 старая демка');
  assert.match(csgo.json().error, /CS:GO/);
  assert.equal((await post('')).statusCode, 415);
  assert.deepEqual(await demos(dir), []);
});

test('слишком большой файл отклоняется', async (t) => {
  const { dir, post } = await setup(t, { maxUploadBytes: 1000 });
  assert.equal((await post(`PBDEMS2\0${'x'.repeat(5000)}`)).statusCode, 413);
  assert.deepEqual(await demos(dir), []);
});

test('при заполненном хранилище загрузка отклоняется', async (t) => {
  const { dir, post } = await setup(t, { maxStorageBytes: 10 });
  await fs.writeFile(path.join(dir, 'clips', 'a.mp4'), 'x'.repeat(10));
  const res = await post(`PBDEMS2\0${'x'.repeat(50)}`);
  assert.equal(res.statusCode, 507);
  assert.match(res.json().error, /закончилось место/);
  assert.deepEqual(await demos(dir), []);
});

test('повреждённая демка завершается ошибкой и удаляется, сервер работает', async (t) => {
  const { app, dir, post, finished } = await setup(t);
  const res = await post(`PBDEMS2\0${'мусор'.repeat(50)}`);
  assert.equal(res.statusCode, 202);
  const match = await finished(res.json().id);
  assert.equal(match.status, 'failed');
  assert.match(match.error, /Не удалось прочитать|прервался/);
  assert.deepEqual(await demos(dir), []);
  assert.equal((await app.inject('/api/health')).statusCode, 200);
});

test('пример, правила и главная открываются, чужой id даёт 404', async (t) => {
  const { app } = await setup(t);
  assert.equal((await app.inject('/api/matches/sample')).json().result.players.length, 10);
  assert.match((await app.inject('/terms')).body, /48 часов/);
  assert.equal((await app.inject('/')).statusCode, 200);
  assert.equal((await app.inject('/api/matches/..%2F..%2Fpackage')).statusCode, 404);
});

test('демки живут 48 часов, клипы 7 дней, статистика остаётся', async (t) => {
  const { config, dir } = await setup(t);
  const store = new Store(dir);
  const put = async (file, hours) => {
    await fs.writeFile(path.join(dir, file), 'x');
    const at = new Date(Date.now() - hours * HOUR);
    await fs.utimes(path.join(dir, file), at, at);
  };
  await put('demos/old.dem', 49);
  await put('demos/new.dem', 47);
  await put('clips/old.mp4', 24 * 7 + 1);
  await put('clips/new.mp4', 24 * 7 - 1);
  await put('matches/old.json.tmp', 1000);
  assert.deepEqual(await cleanup(store, config), { demos: 1, clips: 1 });
  assert.deepEqual(await demos(dir), ['new.dem']);
  assert.deepEqual(await fs.readdir(path.join(dir, 'clips')), ['new.mp4']);
});

test('видео к ошибке: загрузка владельцем, перемотка, замена, удаление', async (t) => {
  const { app, dir, post } = await setup(t, { maxClipBytes: 1000 });
  const id = '11111111-2222-3333-4444-555555555555';
  const ownerHash = createHash('sha256').update('secret-1').digest('hex');
  await new Store(dir).save({ id, status: 'done', ownerHash, result: sampleMatch() });
  const url = `/api/matches/${id}/clips/1`;
  const key = { 'x-owner-key': 'secret-1' };
  const mp4 = (body) => Buffer.from(`\0\0\0\x18ftyp${body}`, 'latin1');
  const files = () => fs.readdir(path.join(dir, 'clips'));

  assert.equal((await post(mp4('isom'), 'a.mp4', url)).statusCode, 403);
  assert.equal((await post(mp4('isom'), 'a.mp4', url, { 'x-owner-key': 'wrong' })).statusCode, 403);
  assert.equal((await post(mp4('isom'), 'a.mp4', `/api/matches/${id}/clips/9999`, key)).statusCode, 404);
  assert.equal((await app.inject(url)).statusCode, 404);
  assert.deepEqual(await files(), []);

  assert.equal((await post(mp4('isom'), 'a.mp4', url, key)).statusCode, 201);
  const match = (await app.inject(`/api/matches/${id}`)).json();
  assert.deepEqual(Object.keys(match.clips), ['1']);
  assert.equal(match.ownerHash, undefined);

  const part = await app.inject({ url, headers: { range: 'bytes=4-7' } });
  assert.deepEqual([part.statusCode, part.body, part.headers['content-type']], [206, 'ftyp', 'video/mp4']);

  // Неудачная замена не портит прежнее видео.
  assert.equal((await post('это не видео', 'b.mp4', url, key)).statusCode, 415);
  assert.equal((await post(mp4('x'.repeat(5000)), 'b.mp4', url, key)).statusCode, 413);
  assert.match((await app.inject(url)).body, /isom/);
  assert.equal((await post(mp4('mp42'), 'b.mp4', url, key)).statusCode, 201);
  assert.match((await app.inject(url)).body, /mp42/);
  assert.equal((await files()).length, 1);

  assert.equal((await app.inject({ method: 'DELETE', url })).statusCode, 403);
  assert.deepEqual((await app.inject({ method: 'DELETE', url, headers: key })).json().clips, {});
  assert.deepEqual(await files(), []);
});

// Настоящая демка в репозиторий не входит: TEST_DEMO=путь/к/файлу.dem npm test
test('настоящая демка разбирается через API', { skip: !process.env.TEST_DEMO }, async (t) => {
  const { post, finished } = await setup(t);
  const res = await post(await fs.readFile(process.env.TEST_DEMO));
  const match = await finished(res.json().id);
  assert.equal(match.status, 'done');
  assert.ok(match.result.players.length >= 10);
  assert.ok(match.result.rounds.length > 0);
});
