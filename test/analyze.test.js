import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, DemoError } from '../server/analyze.js';
import { sampleEvents, sampleMatch } from '../server/sample.js';

const S = 64;
const squad = { a1: 2, a2: 2, b1: 3, b2: 3 };
const base = (tick, attacker, user) => ({
  tick, total_rounds_played: 0, is_warmup_period: false,
  user_steamid: user, user_team_num: squad[user], user_last_place_name: 'Middle',
  attacker_steamid: attacker, attacker_team_num: squad[attacker], attacker_last_place_name: 'Middle',
});
const snap = (tick, positions = {}, extra = {}) => Object.entries(squad).map(([id, side]) => ({
  tick, steamid: id, name: id, team_num: side, team_clan_name: '', is_alive: true,
  X: positions[id] ?? 0, Y: 0, Z: 0, last_place_name: 'Middle', current_equip_value: 1000, inventory: [], ...extra[id],
}));
const demo = (events, snapshots) => ({
  map: 'de_mirage', server: '',
  events: {
    round_start: [{ tick: 0 }], round_freeze_end: [{ tick: 100 }],
    round_end: [{ tick: 9000, total_rounds_played: 0, is_warmup_period: false, winner: 2, reason: 9 }],
    player_death: [], player_hurt: [], player_blind: [], bomb_planted: [], bomb_defused: [], ...events,
  },
  snapshots: [...snap(100), ...snapshots],
});
const player = (r, id) => r.players.find((p) => p.id === id);

test('счёт сохраняется за командой после смены сторон', () => {
  const r = sampleMatch();
  assert.deepEqual([r.teams.a.score, r.teams.b.score, r.rounds.length], [13, 10, 23]);
  assert.deepEqual([r.rounds[11].sideA, r.rounds[12].sideA], ['T', 'CT']);
  assert.equal(r.rounds[12].buy.a, 'Пистолетный');
  assert.equal(r.players.filter((p) => p.team === 'a').length, 5);
  assert.equal(r.players.reduce((n, p) => n + p.mistakes, 0), r.mistakes.length);
});

test('размен засчитывается в KAST и не считается ошибкой', () => {
  const far = { a2: 5000 };
  const r = analyze(demo({
    player_death: [base(1000, 'b1', 'a1'), base(1000 + 3 * S, 'a2', 'b1')],
  }, [...snap(1000, far), ...snap(1000 + 3 * S, far)]));
  assert.equal(player(r, 'a1').kast, 100);
  assert.ok(!r.mistakes.some((m) => m.player === 'a1'));
});

test('смерть вдали от союзников без размена — ошибка', () => {
  const r = analyze(demo({ player_death: [base(1000, 'b1', 'a1')] }, snap(1000, { a2: 5250 })));
  assert.equal(r.mistakes.length, 1);
  assert.equal(r.mistakes[0].type, 'isolated_death');
  assert.match(r.mistakes[0].text, /100 м/);
  assert.equal(player(r, 'a1').kast, 0);
});

test('урон считается по разнице HP, без лишнего и без урона по своим', () => {
  const r = analyze(demo({
    player_hurt: [
      { ...base(500, 'a1', 'b1'), dmg_health: 35, health: 64 },
      { ...base(600, 'a1', 'b1'), dmg_health: 193, health: 0 },
      { ...base(700, 'a1', 'a2'), dmg_health: 30, health: 70 },
    ],
  }, []));
  assert.equal(player(r, 'a1').damage, 100);
  assert.deepEqual(r.mistakes.map((m) => m.type), ['team_damage']);
});

test('убийство союзника не считается фрагом', () => {
  const r = analyze(demo({ player_death: [base(1000, 'a1', 'a2')] }, snap(1000)));
  assert.equal(player(r, 'a1').kills, 0);
  assert.equal(player(r, 'a2').deaths, 1);
  assert.equal(r.mistakes[0].type, 'team_kill');
});

test('смерть под флешкой союзника записывается бросившему один раз', () => {
  const r = analyze(demo({
    player_blind: [{ ...base(950, 'a2', 'a1'), blind_duration: 3 }],
    player_death: [base(1000, 'b1', 'a1')],
  }, snap(1000)));
  assert.deepEqual(r.mistakes.map((m) => [m.type, m.player]), [['flash_death', 'a2']]);
});

test('переигранный раунд заменяет прежний, разминка не считается', () => {
  const end = (tick, winner, extra) => ({ tick, total_rounds_played: 0, is_warmup_period: false, winner, reason: 9, ...extra });
  const r = analyze(demo({
    round_start: [{ tick: 0 }, { tick: 4000 }],
    round_freeze_end: [{ tick: 100 }, { tick: 4100 }],
    round_end: [end(50, 3, { is_warmup_period: true }), end(3000, 3), end(8000, 2)],
    player_death: [base(1000, 'b1', 'a1')],
  }, snap(4100)));
  assert.deepEqual([r.teams.a.score, r.teams.b.score], [1, 0]);
  assert.equal(player(r, 'a1').deaths, 0);
});

test('сдача идёт в счёт, но не в статистику раундов', () => {
  const r = analyze(demo({
    round_start: [{ tick: 0 }, { tick: 9500 }],
    round_end: [
      { tick: 9000, total_rounds_played: 0, is_warmup_period: false, winner: 2, reason: 9 },
      { tick: 9600, total_rounds_played: 1, is_warmup_period: false, winner: 2, reason: 18 },
    ],
  }, []));
  assert.equal(r.teams.a.score, 2);
  assert.equal(r.rounds.length, 1);
  assert.equal(r.surrendered, 'b');
});

test('демка без раундов даёт понятную ошибку', () => {
  const raw = sampleEvents();
  raw.events.round_end = [];
  assert.throws(() => analyze(raw), DemoError);
});
