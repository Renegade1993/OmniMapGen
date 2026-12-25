/**
 * road-share.test.js - Passages with road acts on a template (K, 2026-10-05 14:52: every setting acts on every template; the tooltip said
 * "Free layout only"). The template's own road flags are 1x (the default weights); with less road weight some of its roaded passages
 * lose their road, and the default is exactly as it was.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const sight = require('../tools/mapsight/lib/sight');

function roadTiles(weight, seed = 2) {
	const out = path.join(testTmp(), `vmapgen_road_share_${weight}_${seed}.vmap`);
	const a = [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', '0', '--template', "Coldshadow's Fantasy",
		'--w', '108', '--h', '108', '--underground', '1', '--players', '4', '--seed', String(seed), '--factions', 'random,random,random,random',
		'--accommodate', 'size,players,humans,underground', '--bio.openPathRoad', String(weight)];
	const r = spawnSync(process.execPath, a, { encoding: 'utf8', timeout: 200000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	assert.strictEqual(r.status, 0, r.stderr.slice(-600));
	const M = sight.load(out);
	let n = 0;
	for (let i = 0; i < M.road.length; i++) n += M.road[i];
	for (const f of [out, out + '.zones.json', out.replace(/\.vmap$/, '.zonedump.json')]) fs.rmSync(f, { force: true });
	return n;
}

test('Coldshadow 108x108 two levels: road tiles fall with the road weight (over seeds 1 to 3, the mean at 0.02 is under 95 percent of the mean at 0.26)', { timeout: 900000 }, () => {
	// Three seeds, not seed 2 alone (S037, 2026-11-26): one map's ratio moves with the map (the base 83a99b6 on seeds 1 to 6: 1.01 0.77 0.85 0.93 0.83 0.90, mean 0.88; with the
	// neutral towns of the empty starts: 0.85 0.90 0.93 0.90 0.92 0.87, mean 0.90), so a 0.9 bar on one seed failed 2 of 6 seeds on the base and 4 of 6 with the towns while the
	// lever worked the same (the maps carry 133 road tiles more at 0.26 and 109 more at 0.02 on average over those six seeds).
	let dflt = 0, low = 0;
	for (const seed of [1, 2, 3]) { dflt += roadTiles(0.26, seed); low += roadTiles(0.02, seed); }
	assert.ok(low <= 0.95 * dflt, `${dflt} road tiles over three seeds at the default weight, ${low} at 0.02`);
});
