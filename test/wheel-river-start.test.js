/**
 * wheel-river-start.test.js
 *
 * S614 (the player, 2026-11-28, his playtest map seed 149843160, with a picture: "incorrect river start"): a river ended on grass one tile short of a water
 * wheel's pool. The wheel's pool is drawn over its bottom row, and its visiting tile (the A of the mask BBA) lies on it; the engine's RiverPlacer takes
 * that visiting position as the river node, so its river begins there. Ours kept off every visiting tile and began beside the building's body, a tile
 * off the pool (Opus Map Vision, 20 maps of Coldshadow's Fantasy 216: 131 of 137 river ends at a water wheel short of the pool, 6 meeting it).
 * generate.js now lets a river lie on a water wheel's visiting tile and starts the wheel's river there. 72x72, four players, seed 3 has two wheels.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const sight = require('../tools/mapsight/lib/sight');

const RIV = new Set(['rw', 'ri', 'rm', 'rl', 'ra', 'lr', 'ww', 'ut', 'pw', 'sr']), FLIPS = new Set(['_', '-', '|', '+']);
function layers(code) {
	code = String(code); let i = 2;
	while (i < code.length && /[0-9]/.test(code[i])) i++;
	if (FLIPS.has(code[i])) i++;
	const out = [];
	while (i + 2 < code.length) {
		const kind = code.slice(i, i + 2); let j = i + 2;
		while (j < code.length && /[0-9]/.test(code[j])) j++;
		if (!FLIPS.has(code[j])) break;
		out.push(kind); i = j + 1;
	}
	return out;
}

// the first seed from 3 whose map has two water wheels (any change to an earlier pass re-rolls the map: seed 3 had two on a34e1f2 and none on the combined play1129). 108x108 since S752: a planned map of 72x72 has as many wheels
// as the originals, one at the median, and none of seeds 3 to 14 had two
test('108x108 four players, the first seed from 3 with two water wheels: every water wheel has a river tile on its visiting tile', { timeout: 900000 }, () => {
	const out = path.join(testTmp(), `vmapgen_wheel_river_${process.pid}.vmap`);
	try {
		let M, wheels = [], seed = 3;
		for (; seed <= 14 && wheels.length < 2; seed++) {
			const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '108', '--h', '108', '--players', '4', '--seed', String(seed), '--out', out],
				{ encoding: 'utf8', timeout: 280000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
			assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
			M = sight.load(out);
			wheels = M.objs.filter(o => o.type === 'waterWheel');
		}
		assert.ok(wheels.length >= 2, `no map of seeds 3 to 14 has two water wheels (the last has ${wheels.length})`);
		// the visiting tile or another tile of the bottom row of the mask (BBA, the pool): a river tile there (round 2: where a stack's ring forbids the visiting tile the river begins under the pool)
		const bare = wheels.filter(o => {
			const m = o.template.mask, last = m[m.length - 1], cells = [];
			for (let j = 0; j < last.length; j++) if (last[j] === 'B' || last[j] === 'A') cells.push([o.x - (last.length - 1 - j), o.y]);
			return !cells.some(([x, y]) => layers(M.levels[o.l || 0].rows[y][x]).some(k => RIV.has(k)));
		});
		assert.strictEqual(bare.length, 0, `wheels with no river on the pool's tiles: ${bare.map(o => o.at).join(' ')}`);
	} finally {
		for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* gone already */ }
	}
});
