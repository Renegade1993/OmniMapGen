/**
 * town-walls.test.js - a road leaves a town's gate straight and keeps off its walls (src/biome/townwalls.js; S727). No map is made: one zone, a town, link ends on every side of it.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { wallCost, wallTiles, pictureTiles, offWalls } = require('../src/biome/townwalls'), { zoneTree } = require('../src/biome/roadsplines'), { xorshift } = require('../src/wfc/solver');
const W = 44, H = 44, at = (x, y) => y * W + x, gate = [22, 22], stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
const town = c => { const x = c % W, y = (c / W) | 0; return Math.abs(x - gate[0]) <= 2 && y >= gate[1] - 2 && y <= gate[1]; }, cells = []; for (let c = 0; c < W * H; c++) cells.push(c);
const tree = (seed, ends, walls) => zoneTree({ W, H, open: c => !town(c), zoneCells: cells.filter(c => !town(c)), town: at(gate[0], gate[1] + 1), ends: ends.map(([x, y]) => at(x, y)), rng: stream(seed), free: true, ...(walls ? { cost: c => 1 + walls[c] } : {}) });

test('roads to every side keep off the walls and the picture, and still join the gate', () => {
	const add = wallCost([gate], W, H), wall = new Set([...wallTiles(gate, W, H), ...pictureTiles(gate, W, H)]), ends = [[22, 3], [3, 20], [40, 18], [20, 41]]; let on = 0, was = 0, straight = 0, n = 0;
	for (let seed = 1; seed <= 20; seed++) for (const e of ends) {
		const t = tree(seed, [e], add), o = tree(seed, [e], null); assert.ok(t.has(at(...e)) && t.has(at(gate[0], gate[1] + 1)), `seed ${seed}: no road from ${e}`); n++;
		const seen = new Set([at(gate[0], gate[1] + 1)]), q = [...seen]; for (let h = 0; h < q.length; h++) for (const d of [1, -1, W, -W]) if (t.has(q[h] + d) && !seen.has(q[h] + d)) { seen.add(q[h] + d); q.push(q[h] + d); } assert.ok(seen.has(at(...e)), 'one road');
		on += [...t].filter(c => wall.has(c)).length; was += [...o].filter(c => wall.has(c)).length; if (t.has(at(gate[0], gate[1] + 2))) straight++;
	}
	assert.ok(on / n < 0.3, `${(on / n).toFixed(2)} tiles at the wall a road, before ${(was / n).toFixed(2)}`); assert.ok(was / n > 2 * on / n); assert.strictEqual(straight, n, 'two tiles straight out of the gate');
});

test('a road along the wall is laid round it, and stays where no other way is', () => {
	const old = () => { const r = new Set([at(...gate)]); for (let x = 19; x <= 22; x++) r.add(at(x, 23)); for (let y = 19; y <= 23; y++) r.add(at(19, y)); for (let y = 5; y <= 18; y++) r.add(at(19, y)); return r; }, zone = new Int16Array(W * H), wall = new Set(wallTiles(gate, W, H));
	const joined = r => { const s = new Set([at(...gate)]), q = [...s]; for (let h = 0; h < q.length; h++) for (const d of [1, -1, W, -W]) if (r.has(q[h] + d) && !s.has(q[h] + d)) { s.add(q[h] + d); q.push(q[h] + d); } return s.has(at(19, 5)); };
	const a = old(), r = offWalls({ roads: a, W, H, gates: [gate], zone, open: c => !town(c) }); assert.ok(r.moved > 0 && joined(a)); assert.strictEqual([...a].filter(c => wall.has(c)).length, 0); assert.ok(a.has(at(22, 24)), 'straight out of the gate');
	const b = old(), was = [...b].sort().join(), r2 = offWalls({ roads: b, W, H, gates: [gate], zone, open: c => !town(c) && c % W >= 19 && c % W <= 26 && (b.has(c) || c % W > 22) && ((c / W) | 0) > 17 }); assert.ok(joined(b)); if (!r2.moved) assert.strictEqual([...b].sort().join(), was);
	const c = old(), r3 = offWalls({ roads: c, W, H, gates: [gate], zone, open: () => false }); assert.deepStrictEqual([r3.moved, r3.left, c.size], [0, 1, old().size]);
});

test('an arm that ends at the wall goes, unless something is entered from it', () => {
	const make = () => { const r = new Set(); for (let y = 10; y <= 30; y++) r.add(at(18, y)); r.add(at(19, 21)); r.add(at(22, 23)); r.add(at(22, 24)); return r; }, zone = new Int16Array(W * H), a = make(), b = make();
	offWalls({ roads: a, W, H, gates: [gate], zone, open: c => !town(c) }); assert.ok(!a.has(at(19, 21)) && a.has(at(18, 21)) && a.has(at(22, 23)));
	offWalls({ roads: b, W, H, gates: [gate], zone, open: c => !town(c), doors: [[at(19, 20), at(19, 21)]] }); assert.ok(b.has(at(19, 21)));
});

test('the last step of a long straight run keeps off a town\'s walls', () => {
	const { stepLateRuns } = require('../src/biome/roadruns'), run = refuse => { const roadCells = new Set(); for (let x = 5; x < 37; x++) roadCells.add(at(x, 30)); const r = stepLateRuns({ roadCells, zone: new Int16Array(W * H), objects: [], p: {} }, W, H, 0, { blockingCells: () => [], visitableCells: () => [], ...(refuse ? { refuse } : {}) }); return [r, roadCells]; };
	const [a, ra] = run(null); assert.ok(a.stepped > 0 && a.left === 0); assert.ok([...ra].some(c => ((c / W) | 0) !== 30));
	const [b, rb] = run(c => c < 30 * W); assert.ok(b.stepped > 0 && ![...rb].some(c => c < 30 * W), 'only to the side that is free');
	const [c, rc] = run(() => true); assert.deepStrictEqual([c.stepped, rc.size], [0, 32]);
});

const nets = R => { const left = new Set(R); let n = 0; while (left.size) { const q = [left.values().next().value]; left.delete(q[0]); n++; for (let h = 0; h < q.length; h++) for (const d of [1, -1, W, -W, W + 1, W - 1, 1 - W, -W - 1]) if (left.delete(q[h] + d)) q.push(q[h] + d); } return n; };

test('a trunk that meets the wall corner to corner is no arm: the net stays one (MapGen Dev, 2026-12-24)', () => {
	const make = () => { const r = new Set([at(22, 23), at(22, 24)]); for (let y = 5; y <= 17; y++) r.add(at(18, y)); for (let y = 18; y <= 24; y++) r.add(at(19, y)); for (let y = 25; y <= 38; y++) r.add(at(18, y)); for (let x = 19; x <= 22; x++) r.add(at(x, 24)); return r; }, zone = new Int16Array(W * H), wall = new Set([...wallTiles(gate, W, H), ...pictureTiles(gate, W, H)]);
	assert.strictEqual(nets(make()), 1);
	for (const open of [c => !town(c), () => false]) { const r = make(), n = [...r].filter(c => wall.has(c)).length; offWalls({ roads: r, W, H, gates: [gate], zone, open }); assert.strictEqual(nets(r), 1); assert.ok([...r].filter(c => wall.has(c)).length <= n); for (const e of [at(18, 5), at(18, 38), at(22, 23)]) assert.ok(r.has(e)); }
});

test('a road that ends on a front tile beside the gate stays at the gate', () => {
	for (const s of [-1, 1]) { const r = new Set(); for (let x = 1; x <= 12; x++) r.add(at(gate[0] + s * x, 23)); offWalls({ roads: r, W, H, gates: [gate], zone: new Int16Array(W * H), open: c => !town(c) }); assert.ok([-1, 0, 1].some(d => r.has(at(gate[0] + d, 23))), 'a front tile keeps its road'); assert.strictEqual(nets(r), 1); }
});

test('no roads drawn by chance are parted, and every place keeps its road', () => {
	const rnd = stream(77), zone = new Int16Array(W * H); let moved = 0;
	for (let k = 0; k < 150; k++) {
		const r = new Set([at(22, 23)]); let last = [22, 23]; for (let j = 0; j < 5; j++) { const to = [2 + Math.floor(rnd() * 40), 2 + Math.floor(rnd() * 40)]; let [x, y] = last; while (x !== to[0] || y !== to[1]) { const dx = Math.sign(to[0] - x), dy = Math.sign(to[1] - y); if (dx && dy && rnd() < 0.5) { x += dx; y += dy; } else if (dx && (!dy || rnd() < 0.5)) x += dx; else y += dy; if (!town(at(x, y))) r.add(at(x, y)); } last = to; }
		const ends = [...r].filter(() => rnd() < 0.03).map(c => [c]), n = nets(r); moved += offWalls({ roads: r, W, H, gates: [gate], zone, doors: ends, open: c => !town(c) && rnd() < 2 }).moved;
		assert.ok(nets(r) <= n, `draw ${k}: ${n} nets, ${nets(r)} after`); for (const d of ends) assert.ok(d.some(c => r.has(c)), `draw ${k}: a place lost its road`); assert.ok([-1, 0, 1].some(d => r.has(at(22 + d, 23))));
	}
	assert.ok(moved > 500);
});

test('a road taken off a wall does not land on the beach beside it (S190)', () => {
	const { shoreTerm } = require('../src/biome/roadplan'), water = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < 14; x++) water[y * W + x] = 1; const zone = new Int16Array(W * H), beach = r => [...r].filter(c => c % W === 14).length;
	const lay = shore => { const r = new Set([at(...gate)]); for (let x = 19; x <= 22; x++) r.add(at(x, 23)); for (let y = 5; y <= 23; y++) r.add(at(19, y)); const o = offWalls({ roads: r, W, H, gates: [gate], zone, open: c => !town(c) && !water[c], shore }); assert.ok(o.moved > 0, `${shore ? "with" : "without"} the term: ${JSON.stringify(o)}`); return r; };
	const a = lay(null), b = lay(shoreTerm(water, W, H, [8, 3, 1.5])); assert.ok(beach(b) <= beach(a) && beach(b) === 0, `${beach(a)} and ${beach(b)} tiles on the beach`); assert.strictEqual(nets(b), 1);
});
