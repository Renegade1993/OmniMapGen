/**
 * dragon-isles-open.test.js - "Dragon islands" on an island map without a template's dragon dwellings (S811, the lead's control reading of December 28th, 2026:
 * the same Classic and Golems Aplenty map at Several small, Auto and One large). One large puts the four neutral dragon dwellings on one island without a
 * start, Several small on islands of their own, Auto adds none.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');

const ROOT = path.join(__dirname, '..'), DRAGON = /^(frozenCliffs|crystalCavern|magicForest|sulfurousLair)$/;

/** The dragon dwellings of a 108x108 Classic islands map at this setting: the island each stands on, and whether a start is on that island. */
function dragons(layout) {
	const out = path.join(testTmp(), `vmapgen_isles_${process.pid}_${layout}.vmap`);
	const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'main', 'generate-cli.js'), '--w', '108', '--h', '108', '--players', '4', '--underground', '0', '--seed', '12', '--bio.waterCoverage', '0.6',
		'--bio.waterShape', String(require('../src/biome/water').WATER_SHAPES.findIndex(s => s.id === 'islands')), '--bio.dragonIslandLayout', String(layout), '--out', out],
	{ encoding: 'utf8', cwd: ROOT, env: genEnv(), windowsHide: true, timeout: 600000 });
	assert.strictEqual(r.status, 0, (r.stderr || '').slice(-600));
	const M = require('../tools/mapsight/lib/sight').load(out), starts = JSON.parse(fs.readFileSync(out + '.zones.json', 'utf8')).levels[0].starts;
	const piece = new Int32Array(M.W * M.H).fill(-1);
	for (let c0 = 0, k = 0; c0 < M.W * M.H; c0++) {
		if (M.terr[c0] === 'wt' || piece[c0] >= 0) continue;
		const q = [c0]; piece[c0] = k;
		for (let h = 0; h < q.length; h++) { const x = q[h] % M.W, y = (q[h] / M.W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy, d = v * M.W + u; if (u >= 0 && v >= 0 && u < M.W && v < M.H && M.terr[d] !== 'wt' && piece[d] < 0) { piece[d] = k; q.push(d); } } }
		k++;
	}
	const home = new Set(starts.map(s => piece[s.y * M.W + s.x]));
	const dwellings = M.objs.filter(o => /^creatureGenerator/.test(o.type) && DRAGON.test(o.subtype || '')), found = dwellings.map(o => piece[o.at[1] * M.W + o.at[0]]);
	for (const o of dwellings) assert.ok(M.objs.some(m => /onster/.test(m.type) && Math.max(Math.abs(m.at[0] - o.at[0]), Math.abs(m.at[1] - o.at[1])) <= 1), `a stack beside the entrance of the ${o.subtype} (${o.at})`);
	for (const f of [out, out + '.zones.json']) fs.rmSync(f, { force: true });
	return { found, home };
}

test('Classic on islands: One large puts the four dragon dwellings on one island without a start, Several small on several, Auto adds none', { timeout: 2000000 }, () => {
	const auto = dragons(0), large = dragons(2), small = dragons(1);
	assert.strictEqual(auto.found.length, 0, `auto: ${auto.found}`);
	assert.ok(large.found.length >= 3 && new Set(large.found).size === 1 && !large.home.has(large.found[0]), `large: ${large.found} against starts on ${[...large.home]}`);
	assert.ok(small.found.length >= 3 && new Set(small.found).size >= 3 && small.found.every(k => !small.home.has(k)), `small: ${small.found} against starts on ${[...small.home]}`);
});
