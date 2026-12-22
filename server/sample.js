import { analyze, TICK_RATE } from './analyze.js';
import { PRE_DEATH_TICKS } from './constants.js';

const NAMES = [
  ['Вектор', 'Искра', 'Байкал', 'Филин', 'Гром'],
  ['Комета', 'Север', 'Тайга', 'Рысь', 'Полюс'],
];
const PLACES = ['BombsiteA', 'BombsiteB', 'Middle', 'Connector', 'Jungle', 'PalaceInterior'];
// a — победа команды, начавшей за T. Итог 13:10.
const WINNERS = 'aabaababbaabbabababbaaa';

/** События вымышленного матча в том же виде, в каком их отдаёт extract(). */
export function sampleEvents() {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const int = (min, max) => min + Math.floor(rnd() * (max - min + 1));
  const events = {
    round_start: [], round_freeze_end: [], round_end: [], player_death: [],
    player_hurt: [], player_blind: [], bomb_planted: [], bomb_defused: [],
  };
  const snapshots = [];
  const squad = NAMES.map((names, t) => names.map((name, i) => ({ id: `sample-${t}-${i}`, name })));
  let tick = 0;

  [...WINNERS].forEach((winner, n) => {
    const sides = n < 12 ? [2, 3] : [3, 2];
    const people = squad.flatMap((team, t) => team.map((p) => ({
      ...p, side: sides[t], alive: true, hp: 100, place: PLACES[int(0, 5)],
      X: int(-1500, 1500), Y: int(-1500, 1500), Z: 0, nades: int(0, 4),
    })));
    const pistol = n === 0 || n === 12;
    const equip = [0, 1].map(() => (pistol ? 800 : [900, 3000, 5200, 5600][int(0, 3)]));
    const snap = (at) => people.forEach((p) => snapshots.push({
      tick: at, steamid: p.id, name: p.name, team_num: p.side, is_alive: p.alive,
      team_clan_name: p.id.startsWith('sample-0') ? 'Северный ветер' : 'Красный квадрат',
      X: p.X, Y: p.Y, Z: p.Z, last_place_name: p.place,
      current_equip_value: equip[p.id.startsWith('sample-0') ? 0 : 1],
      inventory: Array(p.nades).fill('Flashbang'),
    }));
    const pair = (at, attacker, user) => ({
      tick: at, total_rounds_played: n, is_warmup_period: false,
      user_steamid: user.id, user_team_num: user.side, user_last_place_name: user.place,
      attacker_steamid: attacker.id, attacker_team_num: attacker.side, attacker_last_place_name: attacker.place,
    });

    events.round_start.push({ tick });
    tick += 15 * TICK_RATE;
    events.round_freeze_end.push({ tick });
    snap(tick);

    const winSide = winner === 'a' ? sides[0] : sides[1];
    const alive = (side) => people.filter((p) => p.alive && p.side === side);
    let losses = int(0, 4);
    while (alive(5 - winSide).length) {
      tick += int(3, 14) * TICK_RATE;
      const winnerDies = losses > 0 && rnd() < 0.45;
      const from = alive(winnerDies ? 5 - winSide : winSide);
      const to = alive(winnerDies ? winSide : 5 - winSide);
      const attacker = from[int(0, from.length - 1)];
      const user = to[int(0, to.length - 1)];
      if (winnerDies) losses--;
      if (rnd() < 0.12 && from.length > 1) {
        const mate = from.find((p) => p !== attacker);
        events.player_blind.push({ ...pair(tick - 64, attacker, mate), blind_duration: 1.5 + rnd() * 2 });
      }
      snap(tick - PRE_DEATH_TICKS);
      user.alive = false;
      const assister = rnd() < 0.3 ? from.find((p) => p !== attacker) : null;
      events.player_hurt.push({ ...pair(tick, attacker, user), dmg_health: user.hp, health: 0 });
      events.player_death.push({
        ...pair(tick, attacker, user), headshot: rnd() < 0.45, weapon: attacker.side === 2 ? 'ak47' : 'm4a1',
        assister_steamid: assister?.id ?? null, assister_team_num: assister?.side ?? null,
      });
      snap(tick);
    }
    events.round_end.push({ tick, total_rounds_played: n, is_warmup_period: false, winner: winSide, reason: winSide === 2 ? 9 : 8 });
    tick += 7 * TICK_RATE;
  });
  return { map: 'de_mirage', server: '', events, snapshots };
}

export const sampleMatch = () => analyze(sampleEvents());
