import { findMistakes } from './mistakes.js';
import { PRE_DEATH_TICKS } from './constants.js';

export const TICK_RATE = 64;
export const TRADE_TICKS = 5 * TICK_RATE;

const T = 2;
const CT = 3;
const SURRENDER = new Set([17, 18]);
const REASONS = {
  1: 'Взрыв бомбы', 7: 'Бомба обезврежена', 8: 'Все T убиты', 9: 'Все CT убиты',
  12: 'Время вышло', 17: 'Сдача T', 18: 'Сдача CT',
};

const isSide = (n) => n === T || n === CT;
const sideName = (n) => (n === T ? 'T' : 'CT');
const round2 = (n) => Math.round(n * 100) / 100;
const round1 = (n) => Math.round(n * 10) / 10;

export class DemoError extends Error {}

function buildRounds(events) {
  // Одинаковый номер раунда встречается дважды после рестарта (ножевой раунд)
  // или отката: засчитывается последний вариант.
  const ends = new Map();
  for (const e of events.round_end) {
    if (e.is_warmup_period || !isSide(Number(e.winner))) continue;
    ends.set(e.total_rounds_played, e);
  }
  const starts = events.round_start.map((e) => e.tick).sort((a, b) => a - b);
  return [...ends.values()]
    .sort((a, b) => a.tick - b.tick)
    .map((end) => {
      const start = starts.findLast((t) => t < end.tick) ?? 0;
      const until = starts.find((t) => t > end.tick) ?? Infinity;
      const freeze = events.round_freeze_end.findLast((e) => e.tick >= start && e.tick < end.tick);
      const within = (e) => e.tick >= start && e.tick < until;
      return {
        start, until,
        end: end.tick,
        live: freeze?.tick ?? null,
        winner: Number(end.winner),
        reason: Number(end.reason),
        deaths: events.player_death.filter(within),
        hurts: events.player_hurt.filter(within),
        blinds: events.player_blind.filter(within),
        plant: events.bomb_planted.find(within) ?? null,
        defuse: events.bomb_defused.find(within) ?? null,
      };
    });
}

/** Определяет постоянные составы: команда A начинает матч за T. */
function assignTeams(rounds, snapshotsAt) {
  const team = new Map();
  let aSide = T;
  for (const r of rounds) {
    const sides = new Map();
    for (const row of r.live === null ? [] : snapshotsAt.get(r.live) ?? []) {
      if (isSide(row.team_num)) sides.set(row.steamid, row.team_num);
    }
    for (const d of r.deaths) {
      for (const who of ['user', 'attacker']) {
        const id = d[`${who}_steamid`];
        if (id && !sides.has(id) && isSide(d[`${who}_team_num`])) sides.set(id, d[`${who}_team_num`]);
      }
    }
    let votes = 0;
    for (const [id, side] of sides) {
      if (team.has(id)) votes += (team.get(id) === 'a') === (side === T) ? 1 : -1;
    }
    if (votes !== 0) aSide = votes > 0 ? T : CT;
    r.aSide = aSide;
    r.sides = sides;
    for (const [id, side] of sides) if (!team.has(id)) team.set(id, side === aSide ? 'a' : 'b');
  }
  return team;
}

function buyType(value, pistol) {
  if (pistol) return 'Пистолетный';
  if (value < 5000) return 'Эко';
  if (value < 20000) return 'Форс / полузакуп';
  return 'Полный закуп';
}

export function analyze({ map, server, events, snapshots }) {
  const allRounds = buildRounds(events);
  if (!allRounds.length) throw new DemoError('В демке нет ни одного завершённого раунда.');

  const snapshotsAt = Map.groupBy(snapshots, (row) => row.tick);
  const teamOf = assignTeams(allRounds, snapshotsAt);
  const names = new Map();
  const clans = { a: '', b: '' };
  for (const row of snapshots) {
    if (row.name) names.set(row.steamid, row.name);
    const team = teamOf.get(row.steamid);
    if (team && row.team_clan_name) clans[team] ||= row.team_clan_name;
  }

  const players = new Map();
  for (const [id, team] of teamOf) {
    players.set(id, {
      id, team, name: names.get(id) ?? 'Игрок', rounds: 0, kills: 0, deaths: 0, assists: 0,
      headshots: 0, damage: 0, kast: 0, openingKills: 0, openingDeaths: 0, mistakes: 0,
    });
  }

  const score = { a: 0, b: 0 };
  const rounds = [];
  const mistakes = [];
  let surrendered = null;
  let previousASide = null;

  for (const r of allRounds) {
    const winner = r.winner === r.aSide ? 'a' : 'b';
    score[winner]++;
    if (SURRENDER.has(r.reason)) {
      surrendered = winner === 'a' ? 'b' : 'a';
      if (r.live === null) continue; // раунд не начался, в статистику не идёт
    }

    const number = rounds.length + 1;
    const live = r.live ?? r.start;
    const lineup = (snapshotsAt.get(live) ?? []).filter((row) => isSide(row.team_num));
    const active = new Set(lineup.map((row) => row.steamid));
    for (const id of r.sides.keys()) active.add(id);
    const credited = new Set();

    const died = new Set();
    r.deaths.forEach((d) => {
      const victim = players.get(d.user_steamid);
      if (!victim) return;
      died.add(victim.id);
      victim.deaths++;
      const enemy = isSide(d.attacker_team_num) && d.attacker_team_num !== d.user_team_num;
      const attacker = players.get(d.attacker_steamid);
      if (enemy && attacker) {
        attacker.kills++;
        if (d.headshot) attacker.headshots++;
        credited.add(attacker.id);
      }
      const assister = players.get(d.assister_steamid);
      if (assister && d.assister_team_num !== d.user_team_num) {
        assister.assists++;
        credited.add(assister.id);
      }
      d.traded = enemy && r.deaths.some((other) =>
        other.user_steamid === d.attacker_steamid && other.attacker_team_num === d.user_team_num &&
        other.tick >= d.tick && other.tick - d.tick <= TRADE_TICKS);
      if (d.traded) credited.add(victim.id);
    });

    const opening = r.deaths.find((d) =>
      isSide(d.attacker_team_num) && d.attacker_team_num !== d.user_team_num && d.tick <= r.end);
    if (opening) {
      const killer = players.get(opening.attacker_steamid);
      const victim = players.get(opening.user_steamid);
      if (killer) killer.openingKills++;
      if (victim) victim.openingDeaths++;
    }

    // Считаем по разнице HP: dmg_health округлён вниз и включает урон сверх здоровья.
    const hp = new Map();
    for (const h of r.hurts) {
      const before = hp.get(h.user_steamid) ?? 100;
      h.dealt = Math.max(0, before - h.health);
      hp.set(h.user_steamid, h.health);
      const attacker = players.get(h.attacker_steamid);
      if (attacker && isSide(h.attacker_team_num) && h.attacker_team_num !== h.user_team_num) attacker.damage += h.dealt;
    }

    for (const id of active) {
      const p = players.get(id);
      p.rounds++;
      if (credited.has(id) || !died.has(id)) p.kast++;
    }

    const pistol = previousASide === null || (previousASide !== r.aSide && number === 13);
    previousASide = r.aSide;
    const equip = { a: 0, b: 0 };
    for (const row of lineup) equip[teamOf.get(row.steamid)] += row.current_equip_value ?? 0;

    rounds.push({
      number, winner,
      winnerSide: sideName(r.winner),
      sideA: sideName(r.aSide),
      reason: REASONS[r.reason] ?? 'Раунд завершён',
      durationSec: Math.round((r.end - live) / TICK_RATE),
      score: { ...score },
      buy: { a: buyType(equip.a, pistol), b: buyType(equip.b, pistol) },
      equip,
      planted: Boolean(r.plant),
      defused: Boolean(r.defuse),
      opening: opening && {
        killer: opening.attacker_steamid, victim: opening.user_steamid,
        weapon: opening.weapon, timeSec: Math.round((opening.tick - live) / TICK_RATE),
      },
    });
    mistakes.push(...findMistakes({ round: r, number, live, snapshotsAt, teamOf, names, preDeathTicks: PRE_DEATH_TICKS, tickRate: TICK_RATE }));
  }

  if (!rounds.length) throw new DemoError('В демке нет ни одного сыгранного раунда.');

  mistakes.forEach((m, i) => {
    m.id = i + 1;
    players.get(m.player).mistakes++;
  });

  return {
    map, server,
    teams: {
      a: { name: clans.a || 'Команда A', score: score.a, startSide: 'T' },
      b: { name: clans.b || 'Команда B', score: score.b, startSide: 'CT' },
    },
    surrendered,
    durationSec: Math.round((allRounds.at(-1).end - (allRounds[0].live ?? allRounds[0].start)) / TICK_RATE),
    players: [...players.values()].filter((p) => p.rounds > 0).map(finishPlayer)
      .sort((x, y) => x.team.localeCompare(y.team) || y.rating - x.rating),
    rounds,
    mistakes,
  };
}

function finishPlayer({ damage, kast, headshots, ...p }) {
  const kpr = p.kills / p.rounds;
  const dpr = p.deaths / p.rounds;
  const apr = p.assists / p.rounds;
  const adr = damage / p.rounds;
  const kastPct = (kast / p.rounds) * 100;
  // Точная формула HLTV закрыта; это известное приближение Rating 2.0.
  const impact = 2.13 * kpr + 0.42 * apr - 0.41;
  const rating = 0.0073 * kastPct + 0.3591 * kpr - 0.5329 * dpr + 0.2372 * impact + 0.0032 * adr + 0.1587;
  return {
    ...p, damage,
    adr: round1(adr),
    kast: Math.round(kastPct),
    hsPct: p.kills ? Math.round((headshots / p.kills) * 100) : 0,
    rating: round2(Math.max(0, rating)),
  };
}
