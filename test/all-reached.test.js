/**
 * all-reached.test.js - every thing on a finished map that a hero can enter is come to from a start, on foot or by a boat the player can get (tools/mapsight/lib/reach.js, the game's own step rule).
 * Islands 36x36, two players, seed 11: scenery that closed a zone line stood on both shore tiles under a shipyard, and nobody could use it; with seed 5 a start's
 * boat lay behind scenery and it could not leave its island (2026-12-25).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const { load } = require('../tools/mapsight/lib/sight');
const { reach } = require('../tools/mapsight/lib/reach');

const ISLANDS = ['--bio.waterShape', '5', '--bio.waterContent', '2', '--bio.waterCoverage', '0.45'];
for (const [name, w, players, under, seed, more] of [['Islands 36x36', 36, 2, 0, 11, ISLANDS], ['Islands 36x36', 36, 2, 0, 5, ISLANDS], ['Classic 72x72, two levels', 72, 3, 1, 4, []]])
	test(`${name}, ${players} players, seed ${seed}: everything a hero can enter is reached`, { timeout: 200000 }, () => {
		const out = path.join(testTmp(), `vmapgen_reached_${process.pid}_${w}_${seed}.vmap`);
		const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', '0', '--w', String(w), '--h', String(w), '--players', String(players), '--seed', String(seed), '--underground', String(under), ...more],
			{ encoding: 'utf8', timeout: 180000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
		assert.strictEqual(r.status, 0, (r.stderr || '').slice(-600));
		const { alone, missed } = reach(load(out));
		assert.deepStrictEqual(missed.map(o => `${o.type}:${o.subtype} (${o.at}) level ${o.l}`), []);
		assert.deepStrictEqual(alone, [], 'every start comes to another start');
	});
