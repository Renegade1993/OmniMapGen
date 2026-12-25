/**
 * fill-no-room.test.js - a zone with room for its town and its mines gets them (S684; the lead, 2026-12-22: "a start's cave zone that loses all seven mines and its second town must never leave the generator").
 * The guard that keeps a level's ground in one piece held it to the size it was last told of. A wall put down without telling it made that size too large, and from then on it refused every placement on the level.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), path = require('path'), { spawnSync } = require('child_process');
const { makeConnectivityGuard, OCCUPIED } = require('../src/biome/content'), { genEnv, testTmp } = require('./_vcmi');

const W = 20, H = 12, at = (x, y) => y * W + x;
test('a wall the guard was not told of does not make it refuse everything after it', () => {
	const blocked = new Uint8Array(W * H), g = makeConnectivityGuard(blocked, 0, W, H);
	assert.ok(g.accepts([at(3, 3)])); assert.ok(g.accepts([at(16, 8)]));
	// a corner of 24 tiles is walled off behind its back, by objects that did not ask
	for (let y = 0; y < 5; y++) blocked[at(4, y)] = OCCUPIED;
	for (let x = 0; x < 5; x++) blocked[at(x, 5)] = OCCUPIED;
	assert.ok(g.accepts([at(16, 8)]), 'one tile on open ground far from the wall');
	assert.strictEqual(g.size, W * H - 30);
});
test('ground is still never cut in two', () => {
	const blocked = new Uint8Array(W * H), g = makeConnectivityGuard(blocked, 0, W, H), line = Array.from({ length: H }, (_, y) => at(10, y));
	assert.ok(!g.accepts(line)); assert.ok(line.every(c => !blocked[c]), 'a refused placement leaves the grid as it was');
	for (let y = 0; y < 5; y++) blocked[at(4, y)] = OCCUPIED;
	for (let x = 0; x < 5; x++) blocked[at(x, 5)] = OCCUPIED;
	assert.ok(!g.accepts(line), 'nor after a wall it was not told of');
	assert.ok(g.accepts(line.slice(1)), 'with one tile left open the two halves hang together');
});
test('the flood of a placement that was tried and never laid is not taken for the ground', () => {
	const blocked = new Uint8Array(W * H), g = makeConnectivityGuard(blocked, 0, W, H);
	assert.ok(g.accepts([at(8, 8)]));   // asked, not laid
	for (const y of [0, 1, 2]) blocked[at(6, y)] = OCCUPIED;
	g.refresh();
	assert.strictEqual(g.size, W * H - 3); assert.ok(g.reachable[at(8, 8)] && !g.reachable[at(6, 1)]);
	assert.ok(g.accepts([at(8, 8)])); blocked[at(8, 8)] = OCCUPIED; g.refresh(); assert.strictEqual(g.size, W * H - 4, 'laid: the flood is used');
});
// a watch, not a proof of the mend: this seed lost eleven zones on every build from November 22nd to 0.3.38 and is whole on play1129 4ca8e7e already
test("Coldshadow's Fantasy 108x108, two levels, seed 1: no zone is left without its town or its mines", { timeout: 300000 }, () => {
	const out = path.join(testTmp(), `vmapgen_noroom_${process.pid}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--template', "Coldshadow's Fantasy", '--w', '108', '--h', '108', '--players', '4', '--underground', '1', '--seed', '1'],
		{ encoding: 'utf8', timeout: 280000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	assert.strictEqual(r.status, 0, r.stderr.slice(-600));
	const lost = r.stderr.split('\n').filter(s => { const m = /(\d+) of its (\d+) mine\(s\) found no room/.exec(s); return (m && m[1] === m[2] && +m[2] > 1) || /town found no room/.test(s); });
	assert.deepStrictEqual(lost, []);
});
