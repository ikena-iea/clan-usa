// The rules behind every number and flag on the site.
// Pure functions: no network, no filesystem. Tested by scripts/test-rules.mjs.

export const CONFIG = {
  WAR_WINDOW: 10,        // how many recent regular wars count
  SEASON_GAP_DAYS: 5,    // a longer gap between league wars means a new season
  HIT_DOWN_LEVELS: 2,    // this many Town Halls below you (or more) is "hitting down"
  MIRROR_REACH: 2,       // map spots either side of the mirror that are still fair game
  IDLE_DAYS: 7,          // days without any sign of activity before the idle flag
  IDLE_DAYS_HIGH: 14,    // ...before it turns serious
  HIGH_RATE: 0.5,        // missing, or hitting down with, this share of attacks is serious
  MIN_WARS_TO_JUDGE: 3,  // wars of one size needed before calling it a good or bad one
  NEW_DAYS: 14,          // tagged "New" for this long after first being seen
  MIN_WARS_FOR_BENCH: 3, // wars someone must have been around for before "no recent wars"
};

const DAY = 86400000;

export function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

export function daysBetween(isoA, isoB) {
  return Math.round((Date.parse(isoB) - Date.parse(isoA)) / DAY);
}

export function shiftDays(iso, n) {
  return new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
}

// Clash timestamps look like 20261226T212100.000Z
export function apiDate(t) {
  return t && t.length >= 8 ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : null;
}

// Stars decide a war; destruction breaks a tie.
export function warOutcome({ ourStars, theirStars, ourDestruction, theirDestruction }) {
  const lead = ourStars - theirStars || ourDestruction - theirDestruction;
  return lead > 0 ? 'won' : lead < 0 ? 'lost' : 'draw';
}

// League wars run back to back, so the latest season is everything at the end of
// the list without a long gap. `wars` is oldest first, each with an endDate.
export function latestSeason(wars) {
  let start = wars.length - 1;
  while (start > 0 && daysBetween(wars[start - 1].endDate, wars[start].endDate) <= CONFIG.SEASON_GAP_DAYS) start--;
  return wars.slice(Math.max(0, start));
}

// Levels between attacker and defender; negative means hitting down.
//
// If the strongest enemy is weaker than the attacker, the attacker is compared
// with that enemy instead. A TH19 facing a clan that tops out at TH17 has no
// choice but to hit down, and should not be marked for it.
export function thGap(attackerTH, defenderTH, enemyTopTH) {
  if (!attackerTH || !defenderTH) return 0;
  const reference = enemyTopTH ? Math.min(attackerTH, enemyTopTH) : attackerTH;
  return defenderTH - reference;
}

export function isHitDown(gap) {
  return gap <= -CONFIG.HIT_DOWN_LEVELS;
}

// A mirror attack (your map position against the same position on their side, or
// within MIRROR_REACH of it) is always fair, however low its Town Hall.
export function gapFor({ attackerTH, defenderTH, enemyTopTH, mirror }) {
  const gap = thGap(attackerTH, defenderTH, enemyTopTH);
  return mirror ? Math.max(0, gap) : gap;
}

// The API's mapPosition can have holes in it. Renumber a side 1..N as in game.
export function mapPositions(members) {
  return Object.fromEntries(
    [...members].sort((a, b) => a.mapPosition - b.mapPosition).map((m, i) => [m.tag, i + 1])
  );
}

// Which of one player's attacks in a war hit their mirror, or close enough to it
// to be fair? Returns one entry per attack: 'exact', 'near', 'likely' or null.
//
// Wars archived since positions were recorded give a real answer. For older
// ones, `enemyTHs` (enemy Town Halls, strongest first) stands in for the map,
// and one attack that could have been at or near the mirror gets the benefit of
// the doubt. Town Hall order matches map order to within one level about 97% of
// the time.
export function mirrorMatches(attacks, position, enemyTHs, teamSize) {
  const reach = CONFIG.MIRROR_REACH;
  const matches = attacks.map(a => {
    if (!position || !a.defenderPosition) return null;
    const off = Math.abs(a.defenderPosition - position);
    return off === 0 ? 'exact' : off <= reach ? 'near' : null;
  });
  if (attacks.some(a => a.defenderPosition) || !position || enemyTHs.length === 0) return matches;

  // Bases nobody attacked are missing from the list, which shifts it by up to
  // that many places.
  const unseen = Math.max(0, teamSize - enemyTHs.length);
  const at = i => enemyTHs[clamp(i, 0, enemyTHs.length - 1)];
  const high = at(position - 1 - reach - unseen) + 1;
  const low = at(position - 1 + reach) - 1;

  let best = -1;
  let bestOff = Infinity;
  attacks.forEach((a, i) => {
    if (a.missed || a.defenderTH < low || a.defenderTH > high) return;
    const off = Math.abs(a.defenderTH - at(position - 1));
    if (off < bestOff) [best, bestOff] = [i, off];
  });
  if (best >= 0) matches[best] = 'likely';
  return matches;
}

export function targetMultiplier(gap) {
  if (gap >= 0) return Math.min(1.3, 1 + gap * 0.1);
  if (gap === -1) return 0.9;
  if (gap === -2) return 0.5;
  return 0.25;
}

// Quality of one used attack, 0-100: how good the result was, times how
// respectable the target was. Tripling an even match is 100.
export function attackQuality(a, gap) {
  // Re-tripling a base that already had three stars wins the clan nothing.
  if (a.stars === 3 && a.starsGained === 0) return 0;
  const result = (a.stars || 0) * 25 + (a.dest || 0) * 0.25;
  return clamp(result * targetMultiplier(gap), 0, 100);
}

// Did this player do anything between two daily snapshots?
// Trophies are left out: they move when a player is attacked while offline.
export function showsActivity(prev, now) {
  // Donation counters restart each season, so after a drop anything above zero
  // happened since the restart.
  const grew = key => (now[key] < prev[key] ? now[key] > 0 : now[key] > prev[key]);
  return (
    grew('donations') ||
    grew('donationsReceived') ||
    (now.expLevel || 0) > (prev.expLevel || 0) ||
    (now.th || 0) > (prev.th || 0)
  );
}

// Flags, most important first. level: 'high' | 'warn' | 'info'
export function flagsFor({ owed, used, missed, hitDowns, idleDays, warsJoined, warsEligible }) {
  const flags = [];
  if (missed > 0) {
    flags.push({ type: 'missed', level: missed / owed >= CONFIG.HIGH_RATE ? 'high' : 'warn' });
  }
  if (idleDays !== null && idleDays >= CONFIG.IDLE_DAYS) {
    flags.push({ type: 'idle', level: idleDays >= CONFIG.IDLE_DAYS_HIGH ? 'high' : 'warn' });
  }
  if (hitDowns > 0) {
    flags.push({ type: 'hitdown', level: hitDowns / used >= CONFIG.HIGH_RATE ? 'high' : 'warn' });
  }
  if (warsJoined === 0 && warsEligible >= CONFIG.MIN_WARS_FOR_BENCH) {
    flags.push({ type: 'nowars', level: 'info' });
  }
  return flags;
}
