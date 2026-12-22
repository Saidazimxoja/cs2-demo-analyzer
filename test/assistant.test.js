import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../server/app.js';
import { describeMatch, parseMessages } from '../server/assistant.js';
import { loadConfig } from '../server/config.js';
import { sampleMatch } from '../server/sample.js';
import { Store } from '../server/store.js';
import { fakeClaude } from './fake-claude.js';

const ID = '11111111-2222-3333-4444-555555555555';
const ask = (content) => ({ messages: [{ role: 'user', content }] });

async function setup(t, fake = {}, env = {}) {
  const claude = await fakeClaude(fake);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cs2-'));
  const app = await buildApp(loadConfig({ DATA_DIR: dir, ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: claude.url, ...env }));
  await new Store(dir).save({
    id: ID, status: 'done', ownerHash: createHash('sha256').update('owner').digest('hex'), result: sampleMatch(),
  });
  t.after(async () => {
    await app.close();
    claude.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const chat = (payload, key = 'owner') => app.inject({ method: 'POST', url: `/api/matches/${ID}/chat`, payload, headers: { 'x-owner-key': key } });
  const events = (res) => res.body.trim().split('\n').map((line) => JSON.parse(line));
  return { app, claude, chat, events };
}

test('ответ приходит частями, а в запросе есть данные матча и кэш', async (t) => {
  const { app, claude, chat, events } = await setup(t);
  assert.equal((await app.inject(`/api/matches/${ID}`)).json().assistant, true);
  const res = await chat(ask('Кто лучший?'));
  assert.deepEqual(events(res), [{ text: 'Ответ ' }, { text: 'готов.' }, { done: true }]);
  const { body, headers } = claude.requests[0];
  assert.equal(headers.authorization, 'Bearer test-key');
  assert.equal(body.fallbacks, 'default');
  assert.match(body.system[1].text, /Вектор/);
  assert.deepEqual(body.system[1].cache_control, { type: 'ephemeral' });
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Кто лучший?' }]);
  await chat(ask('Другой вопрос'));
  assert.deepEqual(claude.requests[1].body.system, body.system); // иначе кэш не сработает
});

test('чужой, пустой и слишком длинный вопрос не доходят до ИИ', async (t) => {
  const { claude, chat } = await setup(t);
  assert.equal((await chat(ask('Привет'), 'wrong')).statusCode, 403);
  assert.equal((await chat(ask('  '))).statusCode, 400);
  assert.equal((await chat(ask('x'.repeat(1001)))).statusCode, 400);
  assert.equal((await chat({ messages: [{ role: 'system', content: 'x' }] })).statusCode, 400);
  assert.equal(claude.requests.length, 0);
});

test('без ключа чат выключен, дневной лимит соблюдается', async (t) => {
  const off = await setup(t, {}, { ANTHROPIC_API_KEY: '' });
  assert.equal((await off.chat(ask('Привет'))).statusCode, 503);
  const limited = await setup(t, {}, { ASSISTANT_DAILY_LIMIT: '1' });
  assert.equal((await limited.chat(ask('Раз'))).statusCode, 200);
  const second = await limited.chat(ask('Два'));
  assert.equal(second.statusCode, 429);
  assert.match(second.json().error, /Дневной лимит/);
  assert.equal(limited.claude.requests.length, 1);
});

test('отказ, обрыв по длине и ошибки API объясняются без внутренних деталей', async (t) => {
  for (const [fake, expected] of [
    [{ stop: 'refusal', text: [] }, /не может ответить/],
    [{ stop: 'max_tokens' }, /оборвался/],
    [{ status: 401 }, /ключ API не принят/],
    [{ status: 429 }, /через минуту/],
    [{ status: 500 }, /недоступен/],
  ]) {
    const { chat, events } = await setup(t, fake);
    const res = await chat(ask('Привет'));
    assert.match(events(res).at(-1).error, expected);
    assert.doesNotMatch(res.body, /secret detail/);
  }
});

test('в сводку не попадают Steam ID, а длинная история обрезается с вопроса', () => {
  const result = sampleMatch();
  assert.ok(!describeMatch(result).includes(result.players[0].id));
  const messages = Array.from({ length: 41 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  const kept = parseMessages({ messages });
  assert.equal(kept.length, 19);
  assert.deepEqual([kept[0].role, kept.at(-1).content], ['user', 'm40']);
});
