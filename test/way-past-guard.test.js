/**
 * way-past-guard.test.js - a guard standing on a dear pile's approach tile counts as the pile's way in (a hero beats it and steps there), so
 * the pile's last free tile is closed instead of kept open for a flyer. closeApproaches would not close an object's last free approach tile,
 * and a guard's tile was not free: on the player's small underground map seed 1750425234 two piles at (6,5) and (7,5) on level 1 kept a dead-end
 * tile below them open while their guard stood above, and 11 of 36 dear piles stood open. 36x36 two players two levels seed 4: 5 of 37
 * open before, 1 after.
 * A rate over seeds 1 to 8 since 2026-10-18 (the lead: never re-pin a lucky seed). One seed swings: seed 4 alone read 5.4% on 305b6a6 and
 * 13.6% with the building-pinch rule, while the eight seeds read 8.8% and 8.6% (23 of 261 and 23 of 268). Bar: under 12%.
 * Seeds 1 to 24 and a bar set from the noise since 2026-10-20 (the Opus Reviewer, pass 210: 12% sat inside eight seeds' noise, HEAD 11.1% and a tip
 * 12.4%, one pile apart). On the dmbpack-b15 install HEAD 0086185 opens 95 of 746 (12.7%) and opus-fg1020 7a277c1 86 of 760 (11.3%); one seed
 * reads 0% to 29%. With about 750 piles a binomial spread is 1.2 points: the bar is HEAD's rate and two spreads, 15%.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const { runChecks } = require('../tools/harness/playtest_checks');

// S341 follow-up (2026-11-19): 48 seeds, and a floor of 6 piles a seed. Under Classic's size bands and feel draw (the defaults since 9877c4b) a 36x36 map has fewer dear piles
// (seeds 1 to 24: 196 of them, seeds 25 to 48: 228, so about 8.8 a seed against the 12 the floor asked for) and the rate holds: seeds 25 to 48 open 49 of 228 (21.5%), bar 28%
const SEEDS = Array.from({ length: 48 }, (_, i) => i + 1);
// stock's own rate since 2026-11-01 (the Opus Reviewer's ruling, roster\REVIEW-1101-stock-guards.md): the way-past-guard measure (.tmp\m1023\
// open_rate.js) on the 98 VCMI 1.7.5 engine maps opens 2,125 of 7,474 dear piles (28.4%; 36x36 rests on 15 piles, so the pooled rate for every
// size); stock guards a pile with one guard and closes the rest with blockers, which leaves more piles open than the old 15% bar allowed
// 20 percent since 2026-12-27 (the lead, on the Reviewer's reading of this test's run: 29 of 242 piles open on 1f735f8f, 12 percent)
const BAR = 0.20;

test('36x36 two players two levels, seeds 1 to 24: dear piles open under stock\'s 28%', { timeout: 1800000 }, t => {
	let open = 0, piles = 0, empty = 0;
	for (const seed of SEEDS) {
		const out = path.join(testTmp(), `vmapgen_way_past_guard_${process.pid}_${seed}.vmap`);
		const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '36', '--h', '36', '--players', '2',
			'--underground', '1', '--seed', String(seed), '--out', out], { encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
		try {
			assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
			const a = runChecks(out, ['approach-open']).checks['approach-open'];
			if (a.skipped) { empty++; continue; }   // neither dear loot nor a dwelling: nothing to count (seed 34; 3 of the 27 originals of 36x36)
			open +=Math.round(a.nums.piles * a.nums.nPiles); piles += a.nums.nPiles;
		} finally {
			for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* gone already */ }
		}
	}
	t.diagnostic(`dear piles open ${open} of ${piles} (${(100 * open / piles).toFixed(1)}%)`);
	// a floor so the rate rests on enough piles: 12 a seed since loot follows the stock comparison maps' density (the player's M-35; 0aec0a8 reads
	// 340 piles over the 24 seeds, the stock guard rule 379; the old 20 a seed was the denser fill's)
	// 4 a seed since 2026-12-26: a planned map has the dear loot of the original it follows (S752), 4.9 a map on these seeds and 3.6 on the 27 originals of 36x36; the bar is as it was (35 of 237 open, 14.8%)
	assert.ok(piles >= 4 * SEEDS.length, `piles ${piles}`);
	assert.ok(empty <= Math.ceil(SEEDS.length / 9), `maps with neither dear loot nor a dwelling ${empty}, the originals 1 of 9`);
	assert.ok(open / piles < BAR, `dear piles open ${open} of ${piles} (${(100 * open / piles).toFixed(1)}%), bar ${100 * BAR}%`);
});
