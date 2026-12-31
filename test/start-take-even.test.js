/**
 * start-take-even.test.js - two starts take about the same with no fight, and leave past about the same guards (the player, 2026-10-12, his
 * small Coldshadow seed 1099575901: "a really nasty start for me. significantly less resources in my biome, + a lot more creature
 * value blocking me from anything substantive below....compared to blue"). Measured on the written map: the walk from each start
 * town's door over open ground and pickups that never steps into a guard's ring, and the mines, piles, chests and artifacts it
 * reaches; and the way out the generator's start fairness line reports. 36x36 two players two levels Coldshadow's Fantasy, core
 * content, seed 1099575901: blue took 0.77 of red's take and red's way out cost 1.54 times blue's before (now at most 1.3).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const sight = require('../tools/mapsight/lib/sight');

const VALUE = { sawmill: 2000, orePit: 2000, alchemistLab: 3000, sulfurDune: 3000, crystalCavern: 3000, gemPond: 3000, goldMine: 5000 };
// the values plan.js evenStartTakes weighs a take with: wood and ore are worth less than the dear resources, an artifact by its tier, a campfire 600 and a spell scroll 3000
// (db493a3 counted both from the start; this table left them out, so the test measured 13550 against 20250 on the player's seed where the generator saw 17150 against 21450, 2026-11-07)
const RES = { wood: 300, ore: 300, mercury: 1000, sulfur: 1000, crystal: 1000, gems: 1000, gold: 750 };
const ART = { Treasure: 5000, Minor: 10000, Major: 20000, Relic: 30000 };
const valueOf = o => o.type === 'mine' ? VALUE[o.subtype] || 2500 : o.type === 'resource' ? RES[o.subtype] || 500 : o.type === 'randomResource' ? 750
	: o.type === 'campfire' ? 600 : o.type === 'spellScroll' ? 3000 : o.type === 'treasureChest' ? 1500 : /^randomArtifact/.test(o.type) ? ART[(o.type.match(/(Treasure|Minor|Major|Relic)$/) || [])[1]] || 10000 : 0;

// the take of each start (no fight) and the generator's fairness line, for one seed of the small two-level two-player Coldshadow
function measure(seed) {
	const out = path.join(testTmp(), `vmapgen_take_even_${process.pid}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '36', '--h', '36', '--players', '2',
		'--underground', '1', '--template', "Coldshadow's Fantasy", '--seed', String(seed), '--out', out],
	{ encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	try {
		assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
		const M = sight.load(out), W = M.W, H = M.H;
		const takes = [];
		for (const s of sight.starts(M)) {
			const town = M.objs.find(o => o.cls === 'town' && o.l === s.l && Math.max(Math.abs(o.at[0] - s.at[0]), Math.abs(o.at[1] - s.at[1])) <= 1);
			const ring = new Set();
			for (const m of M.monsters) if (m.l === s.l) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (M.inb(m.at[0] + dx, m.at[1] + dy)) ring.add(M.idx(m.l, m.at[0] + dx, m.at[1] + dy));
			const pick = new Set();
			for (const o of M.objs) if (o.pickup) for (const [x, y] of o.cells) if (M.inb(x, y)) pick.add(M.idx(o.l, x, y));
			const seen = new Set(M.approach(town).filter(i => M.ground(i) && !M.blocked[i] && !ring.has(i))), q = [...seen];
			while (q.length) {
				const i = q.pop(), c = i % (W * H), x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					if (!M.inb(x + dx, y + dy)) continue;
					const n = M.idx(s.l, x + dx, y + dy);
					if (seen.has(n) || ring.has(n) || !M.ground(n) || (M.blocked[n] && !pick.has(n))) continue;
					seen.add(n); q.push(n);
				}
			}
			let value = 0;
			for (const o of M.objs) {
				if (o.l !== s.l || !valueOf(o)) continue;
				if (M.approach(o).some(i => seen.has(i)) || (o.pickup && o.cells.some(([x, y]) => seen.has(M.idx(o.l, x, y))))) value += valueOf(o);
			}
			takes.push(value);
		}
		assert.strictEqual(takes.length, 2);
		const fair = (r.stderr || '').split(/\r?\n/).find(s => s.includes('[gen] start fairness:'));
		return { takes, fair };
	} finally {
		for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* gone already */ }
	}
}

// the player's seed: the way out costs at most 1.3 times the other's (the pass that cuts or raises the gate; it holds whatever the content the seed draws)
test("36x36 two players two levels Coldshadow's Fantasy seed 1099575901: the starts' ways out are even", () => {
	const { fair } = measure(1099575901);
	const gates = [...fair.matchAll(/gate (\d+)(?: cut to (\d+))?(?: raised to (\d+))?/g)].map(m => Number(m[3] || m[2] || m[1]));
	assert.strictEqual(gates.length, 2, fair);
	assert.ok(Math.max(...gates) <= 1.3 * Math.min(...gates) + 1, fair);
});

// the take with no fight (the player, 2026-10-12): one seed of the generator's evening pass is a draw, not a rule (on 2026-12-01 the player's seed re-rolled to 0.70 after S608 and S616, and the base reads
// 0.75, 0.82, 1.00, 1.00, 0.89, 0.81 on seeds 11 to 16, play1129 0.96, 0.99, 0.98, 0.99, 0.46, 0.70): the median of the smaller take over the larger across the player's seed and seeds 11 to 17 is at least 0.8
// 2026-12-03 (Factory Checker H1; the lead's ruling after MapGen Dev traced a 0.79 median on this test to commit 37d4c9f, S048): the eight-seed median
// turned on one pinned seed. Seed 15 read 1.00 before 37d4c9f only because both starts shared one no-fight region (the old S048 defect), so the 1.00 was not a
// real fairness, and one seed flips a median of eight. The bar stays the median at least 0.8. The sample is now 48 seeds: the player's seed, seeds 11 to 17 (the old
// eight) and seeds 21 to 60 (the 40 MapGen measured with take36.js). MapGen Dev's 40-seed read (seeds 21 to 60) before 37d4c9f against after: median 0.83 to
// 0.86, p20 0.49 to 0.68, p10 0.36 to 0.51, lowest 0.26 both. The 10th percentile is reported here, not gated. This is not a regression guard for 37d4c9f: 0f81ac0 passes at 0.825, and the old 1.00 on seed 15 was the shared region, not real fairness; the test guards real fairness on this sample.
// 2026-12-03 15:4x (MapGen Dev, S680, the lead's ruling on the player's "Yes, vary them exactly like stock's, even if one start is bigger than another" and S681): the start zones now draw their
// sizes like stock's (plan.js startSigma 0.2: the start zone's size cv across the players 0.111 to 0.186, stock 0.188), so the starts' take is no longer held to 0.8. The bar is now
// stock's own value: the median smaller-over-larger take of the engine's 40 two-player two-level Coldshadow 144 maps (census/stock_maps, take_files.js) is 0.655 (p10 0.52, lowest 0.29),
// so the median must be at least 0.65. On these 48 seeds the draw reads median 0.765, p10 0.41, lowest 0.18 (before it 0.853, 0.49, 0.26). The old bar was 0.8; p10 stays reported only.
const TAKE_SEEDS = [1099575901, 11, 12, 13, 14, 15, 16, 17];
for (let s = 21; s <= 60; s++) TAKE_SEEDS.push(s);
test("36x36 two players two levels Coldshadow's Fantasy, the player's seed, seeds 11 to 17 and seeds 21 to 60: the starts' take with no fight is as even as stock's (median ratio at least 0.65, stock's 0.655, over 48 seeds)", { timeout: 3600000 }, t => {
	const ratios = TAKE_SEEDS.map(s => { const { takes } = measure(s); return Math.min(...takes) / Math.max(...takes); }).sort((a, b) => a - b);
	const n = ratios.length, median = (ratios[n / 2 - 1] + ratios[n / 2]) / 2, p10 = ratios[Math.floor(0.1 * (n - 1))];
	t.diagnostic(`median ${median.toFixed(3)}, p10 ${p10.toFixed(3)} (reported), lowest ${ratios[0].toFixed(3)} over ${n} seeds`);
	assert.ok(median >= 0.65, `median ratio ${median.toFixed(2)} over ${n} seeds (p10 ${p10.toFixed(2)}, lowest ${ratios[0].toFixed(2)})`);
});
