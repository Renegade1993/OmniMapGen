/**
 * teleport-road-late.test.js - the originals' rule for roads at portals (S477). Until 2026-11-22 this test asked that every subterranean gate and
 * monolith have road on or beside its visiting tile when road can reach it (mapsight teleportsOffRoad); the originals do the opposite: the door has a road
 * on about one portal in ten (two-way monoliths 9.8 percent, gates 9.3, one-way 3.4 of 1,116 portal objects, the Checker's table), and the player said "its not
 * necessary to put a road to every portal, but every portal to a road should go to a portal with a road" (S046) and "the road connects to the monolith's
 * front by running underneath it" (S053). So on 72x72 four players two levels seed 12: no door with a road whose pair's door has none, and no road over
 * the picture's other cells. The road still arrives from the late passes where a portal carries one (the gate (49,23) on level 1 of this seed was the old case).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const sight = require('../tools/mapsight/lib/sight');
const { portalRoadHalves, portalPictureRoads } = require('../tools/mapsight/lib/check');

test('72x72 four players two levels seed 12: a door with a road has a pair with one, and no road lies over a portal\'s picture', () => {
	const out = path.join(testTmp(), `vmapgen_teleport_late_${process.pid}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '72', '--h', '72', '--players', '4',
		'--underground', '1', '--seed', '12', '--out', out], { encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	try {
		assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
		const M = sight.load(out), name = o => `${o.type} (${o.at}) L${o.l}`;
		assert.deepStrictEqual(portalRoadHalves(M).map(name), []);
		// a road over a picture that no way round could replace is put back and counted (gateroad.js portalPictureRoads); no other may lie there
		const left = [...r.stderr.matchAll(/level (\d): road taken off the picture of gates and monoliths at the end: .*, (\d+) left/g)].reduce((n, m) => n + +m[2], 0);
		assert.ok(portalPictureRoads(M).length <= left, `${portalPictureRoads(M).map(name)}; ${left} left by the generator`);
	} finally {
		for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* gone already */ }
	}
});
