const UNITS_PER_METER = 52.5;
const FAR_UNITS = 1000;
const MIN_FLASH_SEC = 1.5;
const MIN_TEAM_DAMAGE = 20;
const MANY_GRENADES = 3;

const GRENADES = new Set([
  'Flashbang', 'Smoke Grenade', 'High Explosive Grenade', 'Molotov', 'Incendiary Grenade', 'Decoy Grenade',
]);

const PLACES = {
  BombsiteA: 'плент A', BombsiteB: 'плент B', CTSpawn: 'спавн CT', TSpawn: 'спавн T',
  Middle: 'мид', Connector: 'коннектор', Jungle: 'джангл', PalaceInterior: 'палас', Catwalk: 'кэт',
};

function place(name) {
  if (!name) return null;
  return PLACES[name] ?? name.replace(/([a-z])([A-Z])/g, '$1 $2');
}

const distance = (a, b) => Math.hypot(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
const seconds = (n) => n.toFixed(1).replace('.', ',');

/** Правила опираются только на факты из демки, без догадок о намерениях игрока. */
export function findMistakes({ round, number, live, snapshotsAt, teamOf, names, preDeathTicks, tickRate }) {
  const found = [];
  const add = (event, player, type, severity, title, text, advice) => {
    if (!teamOf.has(player)) return;
    found.push({
      player, type, severity, title, text, advice,
      round: number,
      side: round.sides.get(player) === 2 ? 'T' : 'CT',
      timeSec: Math.max(0, Math.round((event.tick - live) / tickRate)),
      tick: event.tick,
      place: place(event.user_steamid === player ? event.user_last_place_name : event.attacker_last_place_name),
    });
  };
  const nick = (id) => names.get(id) ?? 'игрок';
  const sameTeam = (e) => e.attacker_steamid && e.attacker_steamid !== e.user_steamid &&
    e.attacker_team_num === e.user_team_num;
  const inPlay = (e) => e.tick >= live && e.tick <= round.end;

  const deaths = round.deaths.filter(inPlay);
  const blinds = round.blinds.filter(inPlay);

  for (const d of deaths) {
    const id = d.user_steamid;
    const byEnemy = d.attacker_steamid && d.attacker_team_num !== d.user_team_num;

    if (sameTeam(d)) {
      add(d, d.attacker_steamid, 'team_kill', 'high', 'Убийство союзника',
        `Убит союзник ${nick(id)}.`, 'Проверяйте линию огня перед стрельбой и броском гранаты.');
      continue;
    }
    if (!byEnemy) continue;

    const now = snapshotsAt.get(d.tick) ?? [];
    const me = now.find((row) => row.steamid === id);
    const mates = now.filter((row) => row.steamid !== id && row.is_alive && row.team_num === d.user_team_num);
    if (me && mates.length && !d.traded) {
      const nearest = Math.min(...mates.map((row) => distance(me, row)));
      if (nearest > FAR_UNITS) {
        add(d, id, 'isolated_death', 'medium', 'Смерть без размена',
          `${nick(d.attacker_steamid)} выиграл дуэль, размена за 5 секунд не было. Ближайший живой союзник был в ${Math.round(nearest / UNITS_PER_METER)} м.`,
          'Держитесь так, чтобы союзник мог сразу разменять вас, или избегайте дуэли до его подхода.');
      }
    }

    const flash = blinds.findLast((b) => b.user_steamid === id && b.tick <= d.tick &&
      b.tick + b.blind_duration * tickRate >= d.tick && b.blind_duration >= MIN_FLASH_SEC &&
      b.attacker_team_num === d.user_team_num);
    if (flash) {
      const own = flash.attacker_steamid === id;
      add(d, flash.attacker_steamid, 'flash_death', 'high',
        own ? 'Смерть от своей флешки' : 'Флешка привела к смерти союзника',
        own ? 'Вы ослепили себя и погибли до восстановления зрения.'
          : `${nick(id)} погиб, пока был ослеплён вашей флешкой.`,
        'Предупреждайте о броске и используйте поп-флешки, которые не раскрываются перед своими.');
      flash.reported = true;
    }

    const before = (snapshotsAt.get(Math.max(0, d.tick - preDeathTicks)) ?? []).find((row) => row.steamid === id);
    const unused = (before?.inventory ?? []).filter((item) => GRENADES.has(item)).length;
    if (unused >= MANY_GRENADES) {
      add(d, id, 'unused_utility', 'low', 'Гранаты не использованы',
        `В момент смерти оставалось гранат: ${unused}.`,
        'Используйте гранаты до выхода на контакт: они дают информацию и закрывают опасные углы.');
    }
  }

  for (const b of blinds) {
    if (sameTeam(b) && b.blind_duration >= MIN_FLASH_SEC && !b.reported) {
      add(b, b.attacker_steamid, 'team_flash', 'low', 'Ослеплён союзник',
        `${nick(b.user_steamid)} ослеплён на ${seconds(b.blind_duration)} с.`,
        'Предупреждайте о броске и меняйте точку раскрытия флешки.');
    }
  }

  const teamDamage = new Map();
  for (const h of round.hurts.filter(inPlay)) {
    if (!sameTeam(h)) continue;
    const key = `${h.attacker_steamid}:${h.user_steamid}`;
    const entry = teamDamage.get(key) ?? { event: h, total: 0 };
    entry.total += h.dealt;
    teamDamage.set(key, entry);
  }
  for (const { event, total } of teamDamage.values()) {
    const killed = deaths.some((d) => d.attacker_steamid === event.attacker_steamid && d.user_steamid === event.user_steamid);
    if (total >= MIN_TEAM_DAMAGE && !killed) {
      add(event, event.attacker_steamid, 'team_damage', 'medium', 'Урон по союзнику',
        `${nick(event.user_steamid)} потерял ${total} HP от вашего огня.`,
        'Не стреляйте через союзников и не бросайте HE и молотовы на их позиции.');
    }
  }

  return found.sort((a, b) => a.tick - b.tick);
}
