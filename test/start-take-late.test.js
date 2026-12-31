/**
 * start-take-late.test.js - the starts' take with no fight stays even on the written map (S048, the player's even-starts spec of 2026-10-12; his
 * words on the classic starts, S048: "the starts in classic seem really unbalanced"). planMap evens the takes, then the export's start-town road repair
 * clears scenery along its road and the walk grows (Coldshadow's Fantasy 36x36 two players two levels, seed 5: 12 pieces cleared, one start's
 * walk 33 tiles longer and a 30,000 Relic in it, 0.43 on 128c351), so the generator runs the same rule again on the finished objects. Seeds 1, 6, 8, 9
 * and 11 read uneven (0.35 to 0.78) without that second run on 83a99b6; seed 5 is the case above and reads 0.95 on 83a99b6. The walk and the values are the ones in start-take-even.test.js.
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
const RES = { wood: 300, ore: 300, mercury: 1000, sulfur: 1000, crystal: 1000, gems: 1000, gold: 750 };
const ART = { Treasure: 5000, Minor: 10000, Major: 20000, Relic: 30000 };
const valueOf = o => o.type === 'mine' ? VALUE[o.subtype] || 2500 : o.type === 'resource' ? RES[o.subtype] || 500 : o.type === 'randomResource' ? 750
	: o.type === 'campfire' ? 600 : o.type === 'spellScroll' ? 3000 : o.type === 'treasureChest' ? 1500 : /^randomArtifact/.test(o.type) ? ART[(o.type.match(/(Treasure|Minor|Major|Relic)$/) || [])[1]] || 10000 : 0;

function takesOf(M) {
	const W = M.W, H = M.H, takes = [];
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
	return takes;
}

for (const seed of [1, 5, 6, 8, 9, 11]) {
	test(`36x36 two players two levels Coldshadow's Fantasy seed ${seed}: the starts' take with no fight is even on the written map`, () => {
		const out = path.join(testTmp(), `vmapgen_take_late_${seed}_${process.pid}.vmap`);
		const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '36', '--h', '36', '--players', '2',
			'--underground', '1', '--template', "Coldshadow's Fantasy", '--seed', String(seed), '--out', out],
		{ encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
		try {
			assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
			const takes = takesOf(sight.load(out));
			assert.strictEqual(takes.length, 2);
			assert.ok(Math.min(...takes) >= 0.8 * Math.max(...takes), `takes with no fight ${takes.join(' and ')}`);
		} finally {
			for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* gone already */ }
		}
	});
}
