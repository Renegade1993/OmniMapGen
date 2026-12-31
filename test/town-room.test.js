/**
 * town-room.test.js - a land that owes a town has room for it, and a town whose land has no spot goes to another (S754, 2026-12-26). 8XM8 108x108 for seven, seed 1001, had 15 of its 16 towns (zone-towns.test.js): the size
 * draw had cut a land of 243 tiles to 124, beside a start. Classic 72x72 on two levels, seed 12, had one of the towns drawn for its area less, for a land of 34 tiles.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { townLandLeast } = require('../src/biome/plan'), { genEnv, testTmp } = require('./_vcmi');

test('the least a land with a town is drawn to: the tiles a town needs over the tiles the land has', () => {
	const Z = (n, more) => Array.from({ length: n }, (_, k) => ({ id: k + 1, type: 'treasure', size: 20, ...(k ? {} : more) }));
	const first = (n, land, more, scale) => townLandLeast(Z(n, more), land, scale)[0], town = { neutralTowns: { towns: 1 } };
	assert.ok(first(48, 11664, town) > 0.98, '243 tiles a land: hardly drawn smaller'); assert.strictEqual(first(48, 5000, town), 1, 'never past the template\'s own size');
	assert.ok(first(20, 40000, town) < 0.13, '2,000 tiles a land: the draw, which ends at a third, is not touched'); assert.strictEqual(first(48, 11664, {}), 0); assert.strictEqual(first(48, 11664, town, 0), 0, 'no neutral towns asked for');
	const own = { type: 'playerStart', playerTowns: { castles: 1 } }; assert.strictEqual(first(48, 11664, { ...own, owner: 'red' }), 0, 'a seated start\'s own castle'); assert.ok(first(48, 11664, own) > 0.98, 'the castle of a start nobody takes is a neutral town');
	assert.ok(first(20, 11664, { neutralTowns: { castles: 1, towns: 1 } }) > 1.9 * first(20, 11664, town));
});

test('Classic: the town of a land with no spot stands in another', { timeout: 300000 }, () => {
	const { spawnSync } = require('child_process'), out = path.join(testTmp(), `vmapgen_town_room_${process.pid}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '72', '--h', '72', '--players', '4', '--seed', '12', '--declaremods', '0', '--underground', '1', '--out', out], { encoding: 'utf8', timeout: 280000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	try {
		assert.strictEqual(r.status, 0, r.stderr.slice(-600)); assert.match(r.stderr, /no cell fits a neutral town in zone \d+ .*tried instead in zone \d+/, 'the premise: a land without a spot');
		assert.strictEqual((r.stderr.match(/no cell fits a neutral town/g) || []).length, 1); assert.strictEqual(require('../src/preview/render').readVmap(out).objects.filter(o => /town/i.test(o.type)).length, 8);
	} finally { for (const f of [out, out + '.zones.json']) fs.rmSync(f, { force: true }); }
});
