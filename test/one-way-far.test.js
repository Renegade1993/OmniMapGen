// S189 (K 11-13: "the portals still lead way too close to each other/generally don't have very good randomization in terms of distance
// between each pair still"): a one-way exit stands a quarter of the side or more from every entrance of its colour, at distances that
// vary, never in a start zone; where no place is far enough it takes the farthest one and says so.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const content = require('../src/biome/content');

const W = 64, H = 64;
const tpl = { animation: 'AVXmn1x0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] };
const pairs = n => Array.from({ length: n }, (_, k) => ({
	entry: { subtype: 'monolith' + (k % 8 + 1), x: 4 + 7 * (k % 8), y: 4 + 6 * Math.floor(k / 8), pairId: 'oneway_' + k },
	exit: { type: 'monolithOneWayExit', subtype: 'monolith' + (k % 8 + 1), tpl },
}));
const rngOf = seed => { let h = seed; return () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; }; };
const share = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) / ((W + H) / 2);
function run(list, isStartCell) {
	const out = list.map(p => p.entry);
	const said = content.placeOneWayExits(list, out, { blocked: new Uint8Array(W * H), W, H, l: 0, rng: rngOf(12345), reachable: null,
		connectivity: null, water: null, openMask: null, isStartCell });
	return { said, exits: out.filter(o => o.type === 'monolithOneWayExit') };
}

test('one-way exits stand a quarter of the side or more from every entrance of their colour, at distances that vary', () => {
	const list = pairs(16);
	const { exits } = run(list, null);
	assert.strictEqual(exits.length, 16);
	const shares = exits.map((e, i) => Math.min(...list.filter(p => p.entry.subtype === e.subtype).map(p => share(p.entry, e)))).sort((a, b) => a - b);
	assert.ok(shares[0] >= 0.25, `nearest ${shares[0]}`);
	assert.ok(shares[14] - shares[1] >= 0.2, `spread ${shares[1]} to ${shares[14]}`);
});

test('no exit in a start zone, and where no place is far enough the farthest one is taken and named', () => {
	const list = pairs(1);
	const near = i => share(list[0].entry, { x: i % W, y: Math.floor(i / W) }) >= 0.2;   // everything from a fifth of the side on is a start
	const { said, exits } = run(list, near);
	assert.strictEqual(exits.length, 1);
	const s = share(list[0].entry, exits[0]);
	assert.ok(s < 0.2 && s > 0.15, `share ${s}`);
	assert.ok(/no place a quarter away/.test(said), said);
});

test('the finished map is asked which exits no start walks to: walled ground counts, ground behind a two-way monolith does not', () => {
	const rock = (l, c) => c % W === 20 || c % W === 40;   // two walls from top to bottom cut the map into three strips
	const at = (type, subtype, x, y) => ({ type, subtype, x, y, l: 0, template: tpl, options: {} });
	const town = { ...at('town', 'castle', 5, 5), options: { owner: 'red' } };
	const objects = [town, at('monolithTwoWay', 'monolith1', 10, 10), at('monolithTwoWay', 'monolith1', 30, 10),
		at('monolithOneWayExit', 'monolith1', 30, 40), at('monolithOneWayExit', 'monolith2', 50, 40)];
	const r = content.stuckOneWayExits(objects, W, H, 1, rock);
	assert.strictEqual(r.exits, 2);
	assert.deepStrictEqual(r.stuck.map(o => [o.x, o.y]), [[50, 40]]);
});

test('neither end of a one-way portal is taken out to open a shut pocket, a building in the same place is', () => {
	const { openSealedByObjects } = require('../src/biome/plan'), { OCCUPIED } = content, N = 20;
	for (const [type, stays] of [['monolithOneWayExit', true], ['monolithOneWayEntrance', true], ['learningStone', false]]) {
		// rock down to row 9 but for a nook at (10,8) that the object at (10,9) shuts
		const blocked = new Uint8Array(N * N);
		for (let y = 0; y <= 9; y++) for (let x = 0; x < N; x++) if (!(x === 10 && y === 8)) blocked[y * N + x] = OCCUPIED;
		const o = { instanceName: 'o', type, subtype: 'object', l: 0, x: 10, y: 9, template: tpl }, objects = [o];
		openSealedByObjects(objects, N, N, 0, blocked, [{ x: 10, y: 15 }]);
		assert.strictEqual(objects.includes(o), stays, type);
	}
});
