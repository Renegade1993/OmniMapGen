/**
 * closed-land.test.js (S882, S824)
 *
 * The land behind border guards on a planned map: one guard to a way in, also where the road leaves aslant beside a second way (biome/keymaster.js; three stood in a row on seed 649725946 at 64,10 to 64,12), and no way past the guard.
 * And the last roads (biome/roadarms.js): no new passage from ground to ground where one is not wanted, beside a sawmill or an ore pit, and of several draws the first stands unless another is clearly nearer to the original. No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { addKeymasterPockets } = require('../src/biome/keymaster');
const { fullestRoads, throughRoads } = require('../src/biome/roadarms');
const { xorshift } = require('../src/wfc/solver');

const W = 48, H = 30, at = (x, y) => y * W + x, tree = c => ({ instanceName: `t_${c}`, l: 0, x: c % W, y: (c / W) | 0, type: 'oakTrees', subtype: 'object', template: { animation: 'x', mask: ['B'], visitableFrom: [] } });
const round = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => [c % W + a, ((c / W) | 0) + b])).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => at(x, y)).filter(u => u !== c);

/** A start's land, the middle and the closed land from x 32 on; a wall of trees between the last two but for the tiles of `gap`. road: tiles with a road. */
function world(gap, road, stacks = [], loot = []) {
	const zone = new Int32Array(W * H), open = new Set(gap.map(p => at(...p))), objects = []; for (let c = 0; c < W * H; c++) zone[c] = c % W < 14 ? 0 : c % W < 32 ? 1 : 2;
	for (let y = 0; y < H; y++) for (let x = 30; x <= 33; x++) if (!open.has(at(x, y))) objects.push(tree(at(x, y)));
	for (const [x, y] of stacks) objects.push({ instanceName: `m_${x}_${y}`, l: 0, x, y, type: 'randomMonsterLevel4', subtype: 'object', template: { animation: 'm', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } });
	for (const [x, y] of loot) objects.push({ instanceName: `c_${x}_${y}`, l: 0, x, y, type: 'treasureChest', subtype: 'object', template: { animation: 'c', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } });
	const plan = { zone, classes: { 0: 'player', 1: 'treasure', 2: 'treasure' }, roadCells: new Set(road.map(p => at(...p))), objects: objects.slice() }, blocked = () => new Set(objects.filter(o => o.type === 'oakTrees').map(o => at(o.x, o.y)));
	const said = addKeymasterPockets({ objects, plans: [plan], W, H, starts: [{ x: 5, y: 12 }], rng: xorshift(7), count: 1, only: new Set([2]), most: 24, clear: { can: () => false, cut: () => {}, shut: c => { if (blocked().has(c)) return false; objects.push(tree(c)); return true; } } });
	const guards = objects.filter(o => o.type === 'borderGuard').map(o => at(o.x, o.y)), walk = on => { const no = blocked(); if (on) for (const g of guards) no.add(g); const q = [at(5, 13)], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of round(q[h])) if (!no.has(u) && !met.has(u)) { met.add(u); q.push(u); } return met; };
	return { said, guards, inside: on => [...walk(on)].filter(c => c % W >= 34).length, own: on => [...walk(on)].filter(c => zone[c] === 2).length, objects };
}

test('a way in where the road leaves aslant beside a second way has one border guard, and nobody comes past it', () => {
	// the road comes down x 32 and turns out to the west at y 12; at y 11 the ground beside it is open on both sides
	const gap = [[32, 8], [33, 8], [32, 9], [32, 10], [32, 11], [32, 12], [31, 11], [30, 11], [31, 12], [30, 12], [33, 11]], road = [[33, 8], [32, 8], [32, 9], [32, 10], [32, 11], [32, 12], [31, 12], [30, 12], [29, 12]];
	// a stack beside the way; and loot on it where the roads were laid anew since the plan, so that its list does not know those tiles for road: there the old step gave up and set three guards
	for (const [stacks, loot] of [[[], []], [[[31, 11]], []], [[[31, 11]], [[32, 11], [32, 12]]]]) {
		const w = world(gap, loot.length ? road.filter(([x, y]) => x !== 32 || y < 11) : road, stacks, loot); assert.ok(/shut by/.test(w.said || ''), `no closed land was made: ${w.said}`);
		assert.strictEqual(w.guards.length, 1, `${w.guards.length} guards at ${w.guards.map(c => `${c % W},${(c / W) | 0}`).join(' ')}`);
		assert.strictEqual(w.inside(true), 0, 'the closed land is walked into past its guard'); assert.strictEqual(w.own(true), 0, 'road before the guard still counted as closed land'); assert.ok(w.inside(false) >= 300, 'the closed land is shut for good, the guard gone or not');
	}
});

// two grounds side by side, a road in the left one alone
const two = c => (c % W < 24 ? 0 : 1), line = (x0, y0, x1, y1) => { const l = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) l.push(at(x, y)); return l; }, net = new Set([...line(4, 4, 4, 25), ...line(4, 14, 20, 14)]);
const args = { W, H, cells: net, open: () => true, piece: two, want: 160, passes: 4 }, crossings = R => [...R].filter(c => R.has(c + 1) && two(c) !== two(c + 1)).map(c => (c / W) | 0);

test('no new passage from ground to ground where none is wanted', () => {
	let some = 0; for (let seed = 1; seed <= 12; seed++) { const free = throughRoads({ ...args, cells: new Set(net), rng: xorshift(seed * 31) }), shy = throughRoads({ ...args, cells: new Set(net), shy: c => ((c / W) | 0) < 18, rng: xorshift(seed * 31) }); if (crossings(free.cells).some(y => y < 18)) some++; assert.ok(crossings(shy.cells).every(y => y >= 18), `seed ${seed}: a passage at ${crossings(shy.cells)}`); }
	assert.ok(some >= 4, `without the rule only ${some} of 12 cross there: the test shows nothing`);
});

test('of several draws the first stands unless another is clearly better, and the old roads stay', () => {
	const score = R => { const n = crossings(R).length; return Math.min(args.want, R.size) - (n === 1 ? 50 : 0) - (n === 0 ? 0 : 0); };
	for (let seed = 1; seed <= 12; seed++) { const one = throughRoads({ ...args, cells: new Set(net), rng: xorshift(seed * 17) }), best = fullestRoads(args.rng ? args : { ...args, rng: xorshift(seed * 17) }, { rngs: k => xorshift(seed * 17 + 1000 * k) });
		for (const c of net) assert.ok(best.cells.has(c)); if (best.draw === 0) assert.deepStrictEqual([...best.cells].sort(), [...one.cells].sort()); else assert.ok(score(best.cells) >= score(one.cells) + 20, `seed ${seed}: draw ${best.draw} with ${score(best.cells)} for ${score(one.cells)}`); }
	assert.strictEqual(net.size, 38, 'the net handed in was changed');
});
