// node scripts/test-rules.mjs   (no token or network needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { gapFor, latestSeason, mapPositions, mirrorMatches, thGap, warOutcome, isHitDown, attackQuality, showsActivity, flagsFor, apiDate, daysBetween } from './lib/rules.mjs';

const triple = { stars: 3, dest: 100, starsGained: 3 };
const types = o =>
  flagsFor({ owed: 10, used: 10, missed: 0, hitDowns: 0, idleDays: 0, warsJoined: 5, warsEligible: 10, ...o })
    .map(f => `${f.type}:${f.level}`);

test('one level down is fine, two is hitting down', () => {
  assert.equal(isHitDown(thGap(15, 14, 16)), false);
  assert.equal(isHitDown(thGap(15, 13, 16)), true);
  assert.equal(isHitDown(thGap(15, 17, 17)), false);
});

test('hitting down is not held against someone with no closer target', () => {
  assert.equal(isHitDown(thGap(19, 17, 17)), false);
  assert.equal(isHitDown(thGap(19, 15, 17)), true);
});

test('a mirror attack is never hitting down and keeps full value', () => {
  const a = { attackerTH: 16, defenderTH: 12, enemyTopTH: 18 };
  assert.equal(isHitDown(gapFor(a)), true);
  assert.equal(isHitDown(gapFor({ ...a, mirror: true })), false);
  assert.equal(attackQuality(triple, gapFor({ ...a, mirror: true })), 100);
  assert.equal(gapFor({ ...a, defenderTH: 18, mirror: true }), 2);
});

test('recorded positions decide the mirror, give or take two spots', () => {
  const hit = p => ({ defenderTH: 12, defenderPosition: p });
  assert.deepEqual(mirrorMatches([hit(7), hit(9)], 7, [], 10), ['exact', 'near']);
  assert.deepEqual(mirrorMatches([hit(5), hit(4)], 7, [], 10), ['near', null]);
  assert.deepEqual(mirrorMatches([hit(1), { missed: true }], 5, [12, 12, 12, 12, 12], 5), [null, null]);
  assert.deepEqual(mapPositions([{ tag: 'b', mapPosition: 9 }, { tag: 'a', mapPosition: 2 }]), { a: 1, b: 2 });
});

test('older wars give one plausible mirror the benefit of the doubt', () => {
  const lineup = [18, 18, 17, 16, 16, 15, 13, 12, 11];
  const match = (a, pos) => mirrorMatches(a, pos, lineup, 9);
  assert.deepEqual(match([{ defenderTH: 11 }, { defenderTH: 13 }], 7), [null, 'likely']);
  assert.deepEqual(match([{ defenderTH: 11 }, { defenderTH: 13 }], 1), [null, null]);
  assert.deepEqual(match([{ missed: true }, { missed: true }], 7), [null, null]);
});

test('quality rewards good results on respectable targets', () => {
  assert.equal(attackQuality(triple, 0), 100);
  assert.equal(attackQuality(triple, 3), 100);
  assert.equal(attackQuality(triple, -1), 90);
  assert.equal(attackQuality(triple, -2), 50);
  assert.equal(attackQuality(triple, -5), 25);
  assert.equal(attackQuality({ stars: 2, dest: 80, starsGained: 2 }, 0), 70);
  assert.ok(attackQuality({ stars: 2, dest: 80, starsGained: 2 }, 2) > 70);
});

test('cleaning up a base counts, repeating a triple does not', () => {
  assert.equal(attackQuality({ ...triple, starsGained: 1 }, 0), 100);
  assert.equal(attackQuality({ ...triple, starsGained: 0 }, 0), 0);
});

test('activity survives the season reset and ignores trophies', () => {
  const base = { donations: 50, donationsReceived: 10, expLevel: 100, th: 14, trophies: 200 };
  assert.equal(showsActivity(base, base), false);
  assert.equal(showsActivity(base, { ...base, trophies: 150 }), false);
  assert.equal(showsActivity(base, { ...base, donations: 51 }), true);
  assert.equal(showsActivity(base, { ...base, donations: 0, donationsReceived: 0 }), false);
  assert.equal(showsActivity(base, { ...base, donations: 5, donationsReceived: 0 }), true);
  assert.equal(showsActivity(base, { ...base, expLevel: 101 }), true);
});

test('flags', () => {
  assert.deepEqual(types({}), []);
  assert.deepEqual(types({ missed: 1 }), ['missed:warn']);
  assert.deepEqual(types({ missed: 5 }), ['missed:high']);
  assert.deepEqual(types({ owed: 2, missed: 1 }), ['missed:high']);
  assert.deepEqual(types({ idleDays: 6 }), []);
  assert.deepEqual(types({ idleDays: 7 }), ['idle:warn']);
  assert.deepEqual(types({ idleDays: 14 }), ['idle:high']);
  assert.deepEqual(types({ hitDowns: 1 }), ['hitdown:warn']);
  assert.deepEqual(types({ hitDowns: 5 }), ['hitdown:high']);
  assert.deepEqual(types({ warsJoined: 0, owed: 0 }), ['nowars:info']);
  assert.deepEqual(types({ warsJoined: 0, warsEligible: 2, owed: 0 }), []);
});

test('stars decide a war and destruction breaks ties', () => {
  const r = (ourStars, theirStars, ourDestruction, theirDestruction) =>
    warOutcome({ ourStars, theirStars, ourDestruction, theirDestruction });
  assert.equal(r(80, 79, 50, 99), 'won');
  assert.equal(r(80, 80, 90, 95), 'lost');
  assert.equal(r(0, 0, 0, 0), 'draw');
});

test('latest league season stops at the gap before it', () => {
  const wars = ['2026-11-09', '2026-11-10', '2026-12-04', '2026-12-05', '2026-12-07'].map(endDate => ({ endDate }));
  assert.equal(latestSeason(wars).length, 3);
  assert.equal(latestSeason(wars.slice(0, 1)).length, 1);
  assert.deepEqual(latestSeason([]), []);
});

test('dates', () => {
  assert.equal(apiDate('20261226T212100.000Z'), '2026-12-26');
  assert.equal(daysBetween('2026-12-26', '2027-01-02'), 7);
});
