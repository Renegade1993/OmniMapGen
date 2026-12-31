'use strict';
// S752: each castle's own road (biome/ownroads.js), read on the 28 originals of Open Country's type: on the gate tile and on the mine's own door, in short steps, no two tiles that meet at a corner only
const test = require('node:test'), assert = require('node:assert'), { ownRoads, branches } = require('../src/biome/ownroads'), { xorshift } = require('../src/wfc/solver');
const W = 40, H = 40, at = (x, y) => y * W + x, wall = new Uint8Array(W * H); for (let y = 0; y < 30; y++) wall[at(20, y)] = 1;
const castle = { gate: at(10, 9), front: at(10, 10), land: 0, goals: [[{ door: at(30, 9), front: at(30, 10) }, { door: at(6, 19), front: at(6, 20) }], [{ door: at(16, 25), front: at(16, 26) }]] };

test('a castle\'s road joins its gate to the mine of each kind it comes to first, on open ground, joined at every step', () => {
	for (let seed = 1; seed <= 20; seed++) {
		const r = ownRoads({ W, H, castles: [castle], open: c => !wall[c], rng: xorshift(seed) }), c = r.cells; assert.equal(r.none, 0); assert.equal(r.roads.length, 1);
		for (const t of [castle.gate, castle.front, at(6, 19), at(6, 20), at(16, 25), at(16, 26)]) assert.ok(c.has(t), `seed ${seed}: ${t % W},${(t / W) | 0}`); assert.ok(!c.has(at(30, 9)), 'the nearer mine of the two');
		for (const t of c) assert.ok(!wall[t]); const seen = new Set([castle.gate]), q = [castle.gate]; for (let h = 0; h < q.length; h++) for (const u of [q[h] - 1, q[h] + 1, q[h] - W, q[h] + W]) if (c.has(u) && !seen.has(u)) { seen.add(u); q.push(u); }
		assert.equal(seen.size, c.size, 'one piece, side by side at every step'); assert.ok(c.size <= 60); }
});

test('the road steps as a drawn one does, and a mine shut in gets none', () => {
	const runs = []; for (let seed = 1; seed <= 20; seed++) { const c = ownRoads({ W, H, castles: [castle], open: t => !wall[t], rng: xorshift(seed) }).cells; for (const [d, len] of [[1, W], [W, H]]) for (let a = 0; a < 40; a++) { let n = 0; for (let b = 0; b <= len; b++) { const t = d === 1 ? at(b, a) : at(a, b); if (b < len && c.has(t)) n++; else { if (n > 1) runs.push(n); n = 0; } } } }
	runs.sort((a, b) => a - b); assert.ok(runs[runs.length >> 1] <= 4, `half of the straight runs ${runs[runs.length >> 1]} tiles`); assert.ok(runs[Math.round(0.95 * (runs.length - 1))] <= 12, `${runs.slice(-6)}`);
	const shut = new Uint8Array(wall); for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) if (Math.max(Math.abs(a), Math.abs(b)) === 2) shut[at(16 + a, 26 + b)] = 1; const r = ownRoads({ W, H, castles: [castle], open: t => !shut[t], rng: xorshift(3) }); assert.equal(r.none, 1); assert.deepEqual(r.why, ['no way']); assert.ok(r.cells.has(at(6, 19)));
});

test('no road steps over a corner onto a door: it ends before it', () => {
	const W = 24, H = 20, at = (x, y) => y * W + x, r = ownRoads({ W, H, castles: [{ gate: at(12, 5), front: at(12, 6), goals: [[{ door: at(4, 14), front: at(5, 15) }], [{ door: at(19, 14), front: at(19, 15) }]] }], open: () => true, rng: () => 0.5 });
	assert.ok(r.cells.has(at(12, 5)), 'the gate'); assert.ok(r.cells.has(at(19, 14)), 'the door straight above its road'); assert.ok(!r.cells.has(at(4, 14)), 'the door over a corner'); assert.ok(r.cells.has(at(5, 15)));
	for (const c of r.cells) for (const [a, b] of [[1, 1], [1, -1]]) { const d = c + b * W + a; if (r.cells.has(d)) assert.ok(r.cells.has(c + a) || r.cells.has(c + b * W), `a corner at ${c % W},${(c / W) | 0}`); }
});

test('a castle\'s road goes on to the next doors of its land until it has the tiles its map\'s original has, and stops there', () => {
	const more = [[30, 22], [28, 34], [8, 34], [33, 14], [4, 10]].map(([x, y]) => ({ door: at(x, y - 1), front: at(x, y) })), run = (share, seed) => ownRoads({ W, H, castles: [{ ...castle, share, more }], open: c => !wall[c], rng: xorshift(seed) });
	for (let seed = 1; seed <= 12; seed++) { let last = 0; for (const share of [12, 40, 70, 100]) { const r = run(share, seed), n = r.cells.size; assert.ok(n >= last, `seed ${seed}: ${n} tiles at ${share}, ${last} at less`); last = n; assert.ok(n <= share + 22 && n >= Math.min(share, 60) - 22, `seed ${seed}: ${n} tiles for ${share}`);
		const seen = new Set([castle.gate]), q = [castle.gate]; for (let h = 0; h < q.length; h++) for (const u of [q[h] - 1, q[h] + 1, q[h] - W, q[h] + W]) if (r.cells.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } assert.equal(seen.size, n, 'one piece'); if (share >= 70) assert.ok(r.on >= 1, 'a further door'); } }
	const plain = ownRoads({ W, H, castles: [castle], open: c => !wall[c], rng: xorshift(5) }); assert.equal(plain.on, 0, 'without a number the two mines and nothing else');
});

test('no branch leaves a building through its closed back: the way to the next door starts before it (S780)', () => {
	const W = 30, H = 30, at = (x, y) => y * W + x, net = new Set(); for (let x = 1; x < 29; x++) net.add(at(x, 26)); const wheel = { door: at(12, 17), front: at(12, 18) }, idol = { door: at(10, 9), front: at(10, 10) }, solid = new Set([wheel.door, idol.door, at(11, 17), at(13, 17)]);
	let both = 0; for (let seed = 1; seed <= 20; seed++) { const r = branches({ W, H, cells: net, goals: [wheel, idol], open: c => !solid.has(c), shut: c => solid.has(c), rng: xorshift(seed), want: 90, most: 40 }); if (r.laid < 2) continue; both++;
		assert.ok(r.cells.has(wheel.door) && r.cells.has(idol.front)); const own = [...r.cells].filter(c => c !== wheel.door && c !== idol.door), seen = new Set([own[0]]), q = [own[0]]; for (let h = 0; h < q.length; h++) for (const u of [q[h] - 1, q[h] + 1, q[h] - W, q[h] + W]) if (r.cells.has(u) && !solid.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } assert.equal(seen.size, own.length, `seed ${seed}: one piece without the doors`); }
	assert.ok(both >= 10, `${both} of 20 with both doors`);
});

test('a net gets branches to the doors beside it, inside one land, and no more than its number', () => {
	const net = new Set(); for (let x = 2; x < 38; x++) net.add(at(x, 34)); const land = c => (c % W < 20 ? 0 : 1), goals = [[6, 24], [12, 20], [30, 25], [25, 12], [35, 20]].map(([x, y]) => ({ door: at(x, y - 1), front: at(x, y) }));
	for (let seed = 1; seed <= 12; seed++) for (const want of [36, 60, 90]) { const r = branches({ W, H, cells: net, goals, open: c => !wall[c], land, rng: xorshift(seed), want, most: 40 }); for (const c of net) assert.ok(r.cells.has(c)); assert.ok(r.cells.size <= want + 20, `${r.cells.size} for ${want}`); if (want === 36) assert.equal(r.laid, 0); if (want === 90) assert.ok(r.laid >= 2, `${r.laid} branches`);
		for (const [c, root] of r.from) { assert.ok(net.has(root), 'it knows the road it leaves'); assert.equal(land(c), land(root), 'inside one land'); } }
});
