/**
 * planned-special.test.js (S752, S350, 2026-12-25)
 *
 * The special buildings (trading posts, universities, sanctuaries, hill forts, cartographers; the player's "Special buildings" slider) keep their kind on a planned map. The plan makes fewer kinds of building and each more often; a special one
 * comes once or twice, so it was the first to be made into something frequent: the sanctuary of seed 771200413 and the university of 771200415 were gone. Makes two maps, with the slider at three times its amount so that some stand.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const S = require('../tools/mapsight/lib/sight.js');
const KEPT = /^(tradingPost|university|sanctuary|hillFort|cartographer)/;

for (const [seed, players] of [[771200413, 4], [771200415, 6]]) test(`seed ${seed}, 72x72 for ${players}: every special building the fill placed stands on the finished map`, () => {
	const out = path.join(testTmp(), `vmapgen_special_${process.pid}_${seed}.vmap`), r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--declaremods', '0', '--noart', '1', '--w', '72', '--h', '72', '--players', String(players), '--humans', String(players), '--bio.compOnly', '0', '--bio.specialDensity', '3', '--template', 'Classic Scenarios', '--bio.scenario', '2', '--seed', String(seed), '--out', out], { encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	try {
		assert.strictEqual(r.status, 0, r.stderr.slice(-600)); const said = /the plan's buildings: .*, (\d+) special one\(s\) left as they are/.exec(r.stderr); assert.ok(said, 'a planned map, and it says how many it left');
		const left = S.load(out).objs.filter(o => !(o.l || 0) && KEPT.test(o.type)).length; assert.ok(Number(said[1]) >= 1, 'some stand at three times the amount'); assert.ok(left >= Number(said[1]), `${said[1]} placed, ${left} on the finished map`);
	} finally { for (const f of [out, out + '.zones.json', out.replace(/\.vmap$/, '.zonedump.json')]) fs.rmSync(f, { force: true }); }
});
