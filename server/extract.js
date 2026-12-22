import demoparser from '@laihoe/demoparser2';

const { parseHeader, parseEvents, parseTicks } = demoparser;

import { PRE_DEATH_TICKS } from './constants.js';

const EVENTS = [
  'round_start', 'round_freeze_end', 'round_end', 'player_death',
  'player_hurt', 'player_blind', 'bomb_planted', 'bomb_defused',
];
const SNAPSHOT = [
  'team_num', 'team_clan_name', 'is_alive', 'X', 'Y', 'Z',
  'last_place_name', 'current_equip_value', 'inventory',
];

/** Читает .dem и возвращает только то, что нужно анализатору. */
export function extract(file) {
  const header = parseHeader(file);
  const all = parseEvents(file, EVENTS, ['team_num', 'last_place_name'], ['total_rounds_played', 'is_warmup_period']);
  const byName = Object.fromEntries(EVENTS.map((name) => [name, []]));
  for (const event of all) byName[event.event_name]?.push(event);

  const ticks = new Set();
  for (const e of byName.round_freeze_end) ticks.add(e.tick);
  for (const e of byName.player_death) {
    ticks.add(e.tick);
    ticks.add(Math.max(0, e.tick - PRE_DEATH_TICKS));
  }
  const snapshots = ticks.size ? parseTicks(file, SNAPSHOT, [...ticks].sort((a, b) => a - b)) : [];
  return { map: header.map_name, server: header.server_name, events: byName, snapshots };
}
