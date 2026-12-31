// Reads history/ and writes players.json for the site. No API calls.

import fs from 'fs';
import path from 'path';
import {
  CONFIG,
  apiDate,
  attackQuality,
  daysBetween,
  flagsFor,
  gapFor,
  isHitDown,
  latestSeason,
  mapPositions,
  mirrorIndex,
  shiftDays,
  showsActivity,
  warOutcome,
} from './lib/rules.mjs';

function loadDir(name) {
  const dir = path.join('history', name);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

const round = (x, dp = 0) => Math.round(x * 10 ** dp) / 10 ** dp;

const snapshots = loadDir('members');
if (snapshots.length === 0) {
  console.error('No member snapshots yet. Run collect.mjs first.');
  process.exit(1);
}
const latest = snapshots.at(-1);
const today = latest.date;
const firstSeen = JSON.parse(fs.readFileSync('history/first-seen.json', 'utf8'));

const allWars = loadDir('wars').sort((a, b) => a.endTime.localeCompare(b.endTime)).map(w => {
  const enemyTHs = w.opponentTHs || attackedTHs(w);
  return {
    ...w,
    endDate: apiDate(w.endTime),
    enemyTHs,
    enemyTopTH: enemyTHs[0] || 0,
    positions: mapPositions(w.roster),
  };
});

// Older archives lack the enemy lineup, but the first hit on each base can be
// told apart (it gained everything it scored), which recovers nearly all of it.
function attackedTHs(w) {
  return w.attacks
    .filter(a => !a.missed && a.starsGained === a.stars && Math.abs(a.destGained - a.dest) < 0.02)
    .map(a => a.defenderTH)
    .sort((a, b) => b - a);
}

// --- last sign of activity per player ---------------------------------------

const lastActive = {};
function active(tag, date, via) {
  if (!lastActive[tag] || date > lastActive[tag].date) lastActive[tag] = { date, via };
}

for (let i = 1; i < snapshots.length; i++) {
  const before = new Map(snapshots[i - 1].members.map(m => [m.tag, m]));
  for (const m of snapshots[i].members) {
    const prev = before.get(m.tag);
    if (!prev) active(m.tag, snapshots[i].date, 'joined the clan');
    else if (showsActivity(prev, m)) active(m.tag, snapshots[i].date, 'donations or levelling');
  }
}
for (const w of allWars) {
  for (const a of w.attacks) if (!a.missed) active(a.attackerTag, apiDate(w.endTime), 'war attack');
}
for (const r of loadDir('raids')) {
  for (const m of r.members) if (m.attacksUsed > 0) active(m.tag, apiDate(r.endTime), 'raid weekend');
}

// --- who was in the clan when each war was declared ---------------------------

const roster = new Map(snapshots.map(s => [s.date, new Set(s.members.map(m => m.tag))]));
// Prep plus battle day is two days, so that is when the lineup was picked.
const inClanFor = (tag, war) => roster.get(shiftDays(war.endDate, -2))?.has(tag) ?? false;

// --- players ----------------------------------------------------------------

// Regular and league wars get separate views: league wars give one attack
// instead of two and come as a week-long season.
function buildView(wars) {
  const players = latest.members.map(m => {
    let owed = 0;
    let used = 0;
    let stars = 0;
    let quality = 0;
    let hitDowns = 0;
    let warsJoined = 0;
    let warsEligible = 0;

    // One entry per war in the window: null = not in the clan then,
    // [] = in the clan but not picked, otherwise the attacks owed.
    const history = wars.map(w => {
      if (!w.roster.some(r => r.tag === m.tag)) {
        if (!inClanFor(m.tag, w)) return null;
        warsEligible++;
        return [];
      }
      warsEligible++;
      warsJoined++;
      const attacks = w.attacks.filter(a => a.attackerTag === m.tag);
      const mirrorAt = mirrorIndex(attacks, w.positions[m.tag], w.enemyTHs, w.teamSize);
      return attacks
        .map((a, i) => {
          owed++;
          if (a.missed) return { missed: true };
          const mirror = i === mirrorAt;
          const gap = gapFor({ ...a, enemyTopTH: w.enemyTopTH, mirror });
          const q = attackQuality(a, gap);
          const hitDown = isHitDown(gap);
          used++;
          stars += a.stars;
          quality += q;
          if (hitDown) hitDowns++;
          return {
            stars: a.stars,
            dest: round(a.dest),
            th: a.attackerTH,
            targetTH: a.defenderTH,
            quality: round(q),
            ...(hitDown && { hitDown }),
            ...(mirror && { mirror: a.defenderPosition ? 'exact' : 'likely' }),
            ...(a.stars === 3 && a.starsGained === 0 && { repeat: true }),
          };
        });
    });

    const seen = firstSeen[m.tag]?.firstSeen || today;
    const last = lastActive[m.tag] || null;
    const idleDays = daysBetween(last ? last.date : seen, today);
    const missed = owed - used;

    return {
      tag: m.tag,
      name: m.name,
      role: m.role,
      th: m.th,
      isNew: daysBetween(seen, today) < CONFIG.NEW_DAYS,
      lastActive: last,
      idleDays,
      warsJoined,
      warsEligible,
      owed,
      used,
      missed,
      hitDowns,
      avgStars: used ? round(stars / used, 1) : null,
      quality: used ? round(quality / used) : null,
      flags: flagsFor({ owed, used, missed, hitDowns, idleDays, warsJoined, warsEligible }),
      history,
    };
  });

  return {
    wars: wars.map(w => ({
      endDate: w.endDate,
      opponent: w.opponent.name,
      teamSize: w.teamSize,
      outcome: warOutcome(w.result),
      ourStars: w.result.ourStars,
      theirStars: w.result.theirStars,
      ourDestruction: round(w.result.ourDestruction, 1),
      theirDestruction: round(w.result.theirDestruction, 1),
      owed: w.attacks.length,
      used: w.attacks.filter(a => !a.missed).length,
      // Everyone who missed, including people who have since left.
      missedBy: Object.values(
        w.attacks
          .filter(a => a.missed)
          .reduce((acc, a) => {
            (acc[a.attackerTag] ||= { name: a.attackerName, count: 0 }).count++;
            return acc;
          }, {})
      ).sort((a, b) => b.count - a.count),
    })),
    players,
  };
}

const regular = allWars.filter(w => w.source === 'regular');
const league = allWars.filter(w => w.source === 'cwl');

// Every war on record, oldest first: by size for regular wars, by season for
// league wars, which are all one size.
const outcomes = wars => wars.map(w => warOutcome(w.result));

const bySize = [...new Set(regular.map(w => w.teamSize))]
  .sort((a, b) => a - b)
  .map(teamSize => ({ teamSize, outcomes: outcomes(regular.filter(w => w.teamSize === teamSize)) }));

const bySeason = [];
for (let rest = league; rest.length; ) {
  const season = latestSeason(rest);
  bySeason.push({ season: season[0].endDate, outcomes: outcomes(season) });
  rest = rest.slice(0, -season.length);
}

const views = {
  regular: { ...buildView(regular.slice(-CONFIG.WAR_WINDOW)), record: bySize },
  cwl: { ...buildView(latestSeason(league)), record: bySeason },
};

fs.writeFileSync(
  'players.json',
  JSON.stringify({ generatedAt: new Date().toISOString(), config: CONFIG, views }, null, 1)
);

for (const [name, { wars, players }] of Object.entries(views)) {
  const count = type => players.filter(p => p.flags.some(f => f.type === type)).length;
  console.log(
    `${name}: ${players.length} players, ${wars.length} wars. Flagged: ` +
      `${count('missed')} missed attacks, ${count('hitdown')} hit down, ` +
      `${count('idle')} idle, ${count('nowars')} not in any.`
  );
}
