/**
 * river-ends-caves.test.js - a cave river ends at something that is still there when the map is written (S679; the player, 2026-10-12: "strange creek beginning and ends"). The last scenery pass takes off every piece that hangs over
 * underground rock (generate.js sceneryEndFate); a river laid to such a lake or mountain stopped at bare rock or open floor: 35 of 243 cave ends on 20 two-level Coldshadow 200 maps, the engine's 0 of 172.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), path = require('path'), { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi'), sight = require('../tools/mapsight/lib/sight');
const RIVER = /(rw|ri|rm|rl|ra|lr|ww|ut|pw|sr)[0-9]/;

// a watch, not the proof: none of twelve seeds of this size failed before the mend (1 to 11 on fe5aeb8); the proof is the 20 seeds of size 200. Seed 5 has the most cave river ends of them, six
for (const seed of [5]) test(`Coldshadow's Fantasy 108x108 two levels, seed ${seed}: every river end below stands beside a mountain, a lake, the edge or a wheel`, { timeout: 200000 }, () => {
	const out = path.join(testTmp(), `vmapgen_riverends_${process.pid}_${seed}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', '0', '--template', "Coldshadow's Fantasy", '--w', '108', '--h', '108', '--players', '4', '--seed', String(seed), '--underground', '1', '--rivers', '1'],
		{ encoding: 'utf8', timeout: 180000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	assert.strictEqual(r.status, 0, r.stderr.slice(-600));
	const M = sight.load(out), { W, H } = M, l = 1, river = (x, y) => x >= 0 && y >= 0 && x < W && y < H && RIVER.test(String(M.levels[l].rows[y][x]).slice(2)), N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]], at = new Set();
	for (const o of M.objs) if (o.l === l && /^(mountain|lake|waterWheel)/.test(o.type)) o.template.mask.forEach((row, j) => [...row].forEach((k, i) => { if (k !== '0' && k !== 'V') at.add((o.x - (row.length - 1 - i)) + ',' + (o.y - (o.template.mask.length - 1 - j))); }));
	const bare = []; let ends = 0;
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		if (!river(x, y) || N4.filter(([a, b]) => river(x + a, y + b)).length > 1) continue; ends++;
		if (x && y && x < W - 1 && y < H - 1 && !at.has(x + ',' + y) && !N4.some(([a, b]) => at.has((x + a) + ',' + (y + b)))) bare.push(`(${x},${y})`);
	}
	assert.ok(ends >= 2, `${ends} river ends below`); assert.deepStrictEqual(bare, [], `${bare.length} of ${ends} river ends below at nothing`);
});
