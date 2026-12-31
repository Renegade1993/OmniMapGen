'use strict';
// S752: the late pieces of a planned map (biome/niches.js) on small drawn grounds
const test = require('node:test'), assert = require('node:assert');
const { capKinds, layNiches, repeatKinds, cutDoors, closeRims, gatesToMiddle, keepApart } = require('../src/biome/niches');
const lcg = s => () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
const grid = rows => ({ W: rows[0].length, H: rows.length, wall: rows.join('').split('').map(ch => ch === '#') });

test('a niche takes the loose pieces, closes what its stack does not watch and keeps off a town', () => {
	const g = grid(['####################', '######....##########', '#.....##..........##', '#.....####........##', '#.....####........##', '#..................#', '#..................#', '####################']), N = g.W * g.H, stacks = [], moved = [], laid = [];
	const loot = [5, 6, 7, 8].map(x => ({ c: 5 * g.W + x, zone: 0, worth: 1000 })), at = new Set(loot.map(p => p.c));
	const r = layNiches({ W: g.W, H: g.H, zone: new Int32Array(N), zones: [0], open: c => !g.wall[c] && !at.has(c), keep: () => false, loot, stacks: [], towns: [6 * g.W + 17], groups: () => [4], walk: () => true, calm: () => true, close: (c, look) => { if (!look) { laid.push(c); g.wall[c] = true; } return true; }, move: (p, c) => { at.delete(p.c); at.add(c); moved.push(c); }, post: c => stacks.push(c), rng: lcg(7) });
	assert.equal(r.groups, 1); assert.equal(stacks.length, 1); assert.ok(moved.length >= 3); assert.equal(new Set(moved).size, moved.length);
	const far = (a, b) => Math.max(Math.abs(a % g.W - b % g.W), Math.abs(((a / g.W) | 0) - ((b / g.W) | 0)));
	assert.ok(moved.some(c => far(c, stacks[0]) === 1), 'the stack stands at the group'); assert.ok(moved.every(c => far(c, 6 * g.W + 17) >= 6 || far(moved[0], 6 * g.W + 17) >= 6));
	for (const c of moved) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const q = c + b * g.W + a; assert.ok(g.wall[q] || at.has(q) || far(q, stacks[0]) <= 1, 'no open tile beside the group but under the stack'); }
});

test('no niche where the ways would not hold', () => {
	const g = grid(['##########', '#........#', '#........#', '#........#', '##########']), N = 50, loot = [11, 12, 13].map(c => ({ c, zone: 0, worth: 1 }));
	const r = layNiches({ W: 10, H: 5, zone: new Int32Array(N), zones: [0], open: c => !g.wall[c], keep: () => false, loot, stacks: [], towns: [], groups: () => [3], walk: () => false, calm: () => true, close: () => true, move: () => assert.fail('moved'), post: () => assert.fail('posted'), rng: lcg(3) });
	assert.equal(r.groups, 0);
});

test('rare kinds become common ones only where they fit, and a kind changes whole or not at all', () => {
	const list = []; const add = (key, land, n, size) => { for (let i = 0; i < n; i++) list.push({ key, land: (land + i) % 4, size }); }; add('well', 0, 3, 2); add('stone', 1, 3, 2); add('a', 0, 1, 2); add('b', 1, 1, 3); add('big', 2, 1, 1); add('pair', 0, 2, 2);
	const fits = (b, d) => d.size <= b.size, seen = [], out = repeatKinds(list, lcg(5), fits, (b, d) => { assert.ok(fits(b, d)); seen.push(d.key); });
	assert.equal(out.length, seen.length); assert.ok(list.some(b => b.key === 'big'), 'nothing fits on the small one'); assert.ok(!list.some(b => b.key === 'a' && b.size !== 2)); assert.ok(new Set(list.map(b => b.key)).size <= 4);
	const pairs = list.filter(b => b.key === 'pair').length; assert.ok(pairs === 0 || pairs >= 2);
});

test('a way is cut where the wall is thin, with a stack in it, and never through a building', () => {
	const W = 30, H = 24, wall = new Set(), house = new Set(), zone = new Int32Array(W * H); for (let c = 0; c < W * H; c++) { const y = (c / W) | 0; zone[c] = y < 12 ? 0 : 1; if (y >= 10 && y <= 13) (c % W < 12 ? house : wall).add(c); }
	const posts = [], open = c => !wall.has(c) && !house.has(c), out = cutDoors({ W, H, zone, z: 1, to: 0, n: 2, open, scenery: c => (wall.has(c) ? [c] : null), keep: () => false, rng: lcg(9), post: c => posts.push(c), cut: (set, way) => { for (const c of way) { assert.ok(!house.has(c)); wall.delete(c); } } });
	assert.equal(out.length, 2); assert.equal(posts.length, 2); for (const c of posts) { assert.ok(open(c)); assert.ok(c % W >= 12); } assert.ok(Math.abs(out[0] % W - out[1] % W) >= 8);
});

test('nobody comes into a way from the side behind its stack', () => {
	// a wall ten tiles deep; in it, on the far land's side, a clearing that belongs to the near land and is joined to it: a way cut beside it had its stack in the middle row and the clearing opened into it past the stack (108x108, seed 488453321)
	const W = 26, H = 28, N = W * H, inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H; let cutAll = 0; for (let seed = 1; seed <= 30; seed++) {
		const wall = new Set(), zone = new Int32Array(N); for (let c = 0; c < N; c++) { const x = c % W, y = (c / W) | 0, den = y >= 15 && y <= 16 && x >= 12 && x <= 15, lane = y >= 8 && y < 15 && x === 14; zone[c] = y < 13 || den || lane ? 0 : 1; if (y >= 8 && y <= 17 && !den && !lane) wall.add(c); }
		const posts = [], out = cutDoors({ W, H, zone, z: 1, to: 0, n: 3, open: c => !wall.has(c), scenery: c => (wall.has(c) ? [c] : null), keep: c => c % W >= 12 && c % W <= 16 && c < 15 * W, rng: lcg(seed), post: c => posts.push(c), cut: (set, way) => { for (const c of way) wall.delete(c); } }); assert.equal(posts.length, out.length); cutAll += out.length;
		const ring = new Set(posts.flatMap(g => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => g + b * W + a)))), q = [0], seen = new Set(q); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, u = y * W + x; if (inMap(x, y) && !wall.has(u) && !ring.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } }
		assert.ok(![...seen].some(c => c >= 19 * W), `seed ${seed}: the far land is reached past every stack`);
	}
	assert.ok(cutAll >= 30, `${cutAll} ways on 30 grounds`);
});

test('a way keeps off a corner where the far land lies beside its mouth', () => {
	// the two lands touch at the left, under the ring of a stack that stands there (M); a way cut through the wall beside it opened, aslant at its mouth, onto the far land's ground outside that ring, and the start walked round both stacks (72x72, seed 573194608)
	const rows = ['000##########111111', '000##########111111', '000##########111111', 'M0###########111111', '111##########111111', '111##########111111', '1111111111111111111'], H = rows.length, W = rows[0].length, near = (c, f) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % W + a, y = ((c / W) | 0) + b; if (x >= 0 && y >= 0 && x < W && y < H) f(y * W + x); } }; let cutAll = 0;
	for (let seed = 1; seed <= 40; seed++) {
		const wall = Uint8Array.from(rows.join(''), k => (k === '#' ? 1 : 0)), zone = Int32Array.from({ length: W * H }, (_, c) => (c % W < 10 && c < 4 * W ? 0 : 1)), posts = [3 * W];
		cutAll += cutDoors({ W, H, zone, z: 1, to: 0, n: 1, open: c => !wall[c], scenery: c => (wall[c] ? [c] : null), keep: () => false, rng: lcg(seed), post: c => posts.push(c), cut: (set, way) => { for (const c of way) wall[c] = 0; } }).length;
		const ring = new Set(); for (const g of posts) near(g, u => ring.add(u)); const q = [0], seen = new Set(q); for (let h = 0; h < q.length; h++) near(q[h], u => { if (!wall[u] && !ring.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } });
		assert.ok(![...seen].some(c => zone[c] === 1 && c % W > 12), `seed ${seed}: the far land is reached past every stack`); assert.ok(!seen.has(4 * W + 2), `seed ${seed}: over the corner of the mouth`);
	}
	assert.ok(cutAll >= 20, `${cutAll} ways on 40 grounds`);
});

test('the rim of a group of three is closed but for its mouth', () => {
	const W = 9, H = 7, shut = new Set(), loot = new Set([3 * W + 3, 3 * W + 4, 3 * W + 5]), n = closeRims({ W, H, loot: c => loot.has(c), open: c => !shut.has(c) && !loot.has(c), keep: c => c === 2 * W + 4, watched: c => ((c / W) | 0) === 4, walk: () => true, calm: () => true, close: c => { shut.add(c); return true; } });
	assert.equal(n, 6); assert.ok(!shut.has(2 * W + 4));
});

test('every country gets a way into the open ground of the middle, a stack on it, and the landmark one without', () => {
	// two countries above and below a middle walled off from both; a pocket in the middle with the landmark's door
	const g = grid(['............', '............', '############', '############', '#.......##.#', '#.......####', '############', '............', '............']), W = g.W, H = g.H, zone = Int32Array.from({ length: W * H }, (_, c) => { const y = (c / W) | 0; return y < 3 ? 0 : y < 7 ? 2 : 1; });
	const held = new Set(), posts = [], door = 4 * W + 10, r = gatesToMiddle({ W, H, zone, lands: [{ door }, 0, 1], mid: 2, open: c => !g.wall[c], scenery: c => (g.wall[c] ? [c] : null), cut: (set, way) => { for (const c of way) g.wall[c] = false; }, post: c => posts.push(c), hold: c => held.add(c) });
	assert.deepEqual(r.none, []); assert.equal(r.cut.length, 3); assert.equal(posts.length, 2, 'one stack a country, none at the landmark');
	const seen = new Set([0]), q = [0]; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, u = y * W + x; if (x < 0 || y < 0 || x >= W || y >= H || g.wall[u] || seen.has(u)) continue; seen.add(u); q.push(u); }
	assert.ok(seen.has(door)); assert.ok(seen.has(8 * W + 3)); for (const c of held) assert.ok(!g.wall[c]);
});

test('no way is cut through what is no scenery', () => {
	const W = 6, H = 5, wall = c => ((c / W) | 0) === 2, r = gatesToMiddle({ W, H, zone: Int32Array.from({ length: 30 }, (_, c) => (((c / W) | 0) < 3 ? 0 : 1)), lands: [0], mid: 1, open: c => !wall(c), scenery: () => null, cut: () => assert.fail('cut'), post: () => assert.fail('posted') });
	assert.deepEqual(r.none, [0]);
});

test('a start that could walk into another land is shut in with scenery, or a stack where the way must stay', () => {
	const W = 9, H = 6, zone = Int32Array.from({ length: 54 }, (_, c) => (c % W < 5 ? 0 : 1));
	for (const may of [true, false]) {
		const wall = new Set([0, 1, 3, 4, 5].map(y => y * W + 5)), stacks = [], calm = c => !wall.has(c) && !stacks.some(s => Math.max(Math.abs(c % W - s % W), Math.abs(((c / W) | 0) - ((s / W) | 0))) <= 1);
		const r = keepApart({ W, H, zone, from: [[2 * W, 0], [2 * W + 8, 1]], calm, mine: (l, z) => l === z, shut: c => may && !!wall.add(c), post: c => !!stacks.push(c) });
		assert.equal(r.left, 0); assert.equal(may ? r.shut : r.posted, 1); const seen = new Set([2 * W]), q = [2 * W]; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, c = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && calm(c) && !seen.has(c)) { seen.add(c); q.push(c); } } for (const c of seen) assert.equal(zone[c], 0);
	}
});

test('an opening where nothing can stand does not end the search: the wide one behind it is closed', () => {
	// land 0 on the left, land 1 on the right, a wall between them with a hollow of two tiles at the top that nothing may be laid in, and a gap of three tiles lower down
	const W = 11, H = 12, zone = Int32Array.from({ length: W * H }, (_, c) => (c % W < 5 ? 0 : 1)), wall = new Set(); for (let y = 0; y < H; y++) if (y !== 1 && !(y >= 6 && y <= 8)) wall.add(y * W + 5); for (const y of [0, 1, 2]) wall.add(y * W + 7); wall.add(2 * W + 6); wall.add(6); const never = new Set([1 * W + 5, 1 * W + 6, 1 * W + 4]);
	const calm = c => !wall.has(c), r = keepApart({ W, H, zone, from: [[4 * W, 0]], calm, mine: (l, z) => l === z, shut: c => !never.has(c) && !!wall.add(c), post: () => false });
	assert.equal(r.left, 0, 'the hollow is two tiles, no land'); assert.ok(r.shut >= 3); const seen = new Set([4 * W]), q = [4 * W]; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, c = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && calm(c) && !seen.has(c)) { seen.add(c); q.push(c); } } assert.ok([...seen].filter(c => zone[c] === 1).length <= 2);
	// where neither goes anywhere it says so and where
	const open = keepApart({ W, H, zone, from: [[4 * W, 0]], calm: () => true, mine: (l, z) => l === z, shut: () => false, post: () => false }); assert.equal(open.left, 1); assert.equal(open.steps.length, 1);
});

test('a kind that comes too often gives way to rarer ones, where they fit', () => {
	const list = []; for (let i = 0; i < 20; i++) list.push({ key: 'shrine', size: i < 16 ? 2 : 1 }); for (let i = 0; i < 6; i++) list.push({ key: `k${i % 3}`, size: 2 });
	const n = k => list.filter(b => b.key === k).length, out = capKinds(list, lcg(4), (b, d) => d.size <= b.size, () => {}, 12); assert.ok(out.length > 0); assert.ok(n('shrine') >= 12 && n('shrine') < 20); for (const k of ['k0', 'k1', 'k2']) assert.ok(n(k) <= 7);
	assert.equal(capKinds(list.map(b => ({ ...b, key: 'one' })), lcg(4), () => true, () => {}, 12).length, 0, 'nothing to change into');
});

test('the ring of a niche\'s stack is asked for whole, with the treasure that lies in it', () => {
	const g = grid(['##########', '#........#', '#........#', '###....###', '##########']), W = g.W, loot = [21, 22, 23, 24].map(c => ({ c, zone: 0, worth: 5 })), at = new Set(loot.map(p => p.c)); let asked = 0;
	layNiches({ W, H: g.H, zone: new Int32Array(50), zones: [0], open: c => !g.wall[c] && !at.has(c), keep: () => false, loot, stacks: [], towns: [], groups: () => [3], walk: () => true, calm: cells => { if (loot.some(p => cells.includes(p.c))) asked++; return false; }, close: () => true, move: () => {}, post: () => {}, rng: lcg(3) });
	assert.ok(asked > 0);
});

test('guarded places come to the originals\' numbers: no kind that fits everywhere takes the map', () => {
	const { bankShares, BANK_SHARE } = require('../src/biome/niches'); assert.ok(Math.abs(Object.values(BANK_SHARE).reduce((a, b) => a + b, 0) - 1) < 0.03);
	for (let seed = 1; seed <= 12; seed++) {
		const kinds = Object.keys(BANK_SHARE), list = Array.from({ length: 40 }, (_, i) => ({ kind: i % 5 < 3 ? 'dragonFlyHive' : kinds[1 + (i % 7)], land: i % 4 })), before = list.filter(b => b.kind === 'dragonFlyHive').length, n = bankShares(list, lcg(seed), () => true), of = k => list.filter(b => b.kind === k).length;
		assert.ok(before >= 24 && of('dragonFlyHive') <= 6, `seed ${seed}: ${before} hives, now ${of('dragonFlyHive')}`); assert.ok(of('crypt') >= 6, `${of('crypt')} crypts`); assert.ok(n >= before - 6);
		// the lands give up theirs evenly
		const left = [0, 1, 2, 3].map(z => list.filter(b => b.land === z && b.kind === 'dragonFlyHive').length); assert.ok(Math.max(...left) - Math.min(...left) <= 3, left.join());
	}
	// where nothing else finds room they stay, and the search ends
	const stuck = Array.from({ length: 12 }, () => ({ kind: 'dragonFlyHive', land: 0 })); assert.strictEqual(bankShares(stuck, lcg(3), () => false), 0);
});

test('the same thing lies beside itself as often as drawn, each piece in its own pool, and nothing is gained or lost', () => {
	const { pairLoot } = require('../src/biome/niches'), W = 40, rngOf = s => () => (s = (s * 16807) % 2147483647) / 2147483647, kinds = ['chest', 'resource wood', 'resource ore', 'resource gems', 'resource gold'];
	for (let seed = 1; seed <= 12; seed++) {
		// forty groups of two to four things in two lands, and an artifact that stays in every tenth
		const r = rngOf(seed * 977), list = []; for (let k = 0; k < 40; k++) { const x = 1 + 5 * (k % 7), y = 1 + 5 * ((k / 7) | 0), n = 2 + ((r() * 3) | 0); for (let i = 0; i < n; i++) list.push({ c: (y + (i >> 1)) * W + x + (i & 1), kind: k % 10 === 0 && !i ? 'artifact' : kinds[(r() * 5) | 0], pool: k % 10 === 0 && !i ? null : `${x < 18 ? 0 : 1}|0` }); }
		for (const goal of [0, 45, 70]) { const { order, alike } = pairLoot({ list, W, goal, rng: rngOf(seed) }); assert.ok(Math.abs(alike[1] - goal) < 4 || (goal === 0 && alike[1] < 3), `seed ${seed}: ${alike.map(v => v.toFixed(0)).join(' to ')} percent, ${goal} drawn`); assert.deepStrictEqual([...order].sort((a, b) => a - b), list.map((_, i) => i));
			order.forEach((k, i) => { assert.strictEqual(list[k].pool, list[i].pool, 'a piece left its pool'); if (list[i].pool === null) assert.strictEqual(k, i); }); }
	}
	assert.deepStrictEqual(pairLoot({ list: [{ c: 5, kind: 'chest', pool: 'a' }], W, goal: 50, rng: rngOf(3) }).order, [0]);
});

test('a heap at a mine\'s door is of the mine\'s own, and it stays so while the places are traded', () => {
	const { pairLoot } = require('../src/biome/niches'), W = 50, rngOf = s => () => (s = (s * 16807) % 2147483647) / 2147483647, kinds = ['treasureChest', 'resource wood', 'resource ore', 'resource gems', 'resource gold'];
	for (let seed = 1; seed <= 12; seed++) {
		const r = rngOf(seed * 733), list = []; for (let k = 0; k < 30; k++) for (let i = 0; i < 2; i++) list.push({ c: (2 + 4 * ((k / 10) | 0)) * W + 2 + 4 * (k % 10) + i, kind: kinds[(r() * 5) | 0], pool: k % 10 < 5 ? 'a' : 'b', wants: k % 6 === 0 ? ['resource wood', 'treasureChest'] : null });
		const bad = order => order.filter((k, i) => list[i].wants && !list[i].wants.includes(list[k].kind)).length, { order, alike } = pairLoot({ list, W, goal: 60, rng: rngOf(seed) }); assert.strictEqual(bad(order), 0, `seed ${seed}: ${bad(list.map((_, i) => i))} foreign heaps at the mines, ${bad(order)} after`); assert.ok(alike[1] > 50, `seed ${seed}: ${alike[1].toFixed(0)} percent alike`);
	}
});

test('loot is gathered into heaps of three and more until the drawn share lies in them, every piece in its own land and none in a heap of more than eight', () => {
	const { gatherLoot } = require('../src/biome/niches'), W = 60, H = 60, rngOf = s => () => (s = (s * 16807) % 2147483647) / 2147483647, far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
	const heapsOf = tiles => { const at = new Set(tiles), seen = new Set(), out = []; for (const c0 of at) { if (seen.has(c0)) continue; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (const u of at) if (!seen.has(u) && far(u, g[h]) === 1) { seen.add(u); g.push(u); } out.push(g.length); } return out; };
	let rows = 0, big = 0; for (let seed = 1; seed <= 8; seed++) {
		// 120 things strewn over two lands, one of ten may not move; every seventh tile is taken
		const r = rngOf(seed * 911), list = [], used = new Set(), pool = c => (c % W < 30 ? 'a' : 'b'); while (list.length < 120) { const c = (r() * W * H) | 0; if (used.has(c) || c % 7 === 0) continue; used.add(c); list.push({ c, pool: list.length % 10 ? pool(c) : null }); }
		const was = list.map(p => p.c), now = was.slice(), moves = [];
		for (const goal of [0, 35, 70]) { const copy = list.map(p => ({ ...p })), lie = was.slice(), said = gatherLoot({ list: copy, W, H, goal, rng: rngOf(seed), open: (c, p) => c % 7 !== 0 && pool(c) === p, move: (i, to) => { lie[i] = to; } }), h = heapsOf(lie), share = 100 * h.filter(n => n >= 3).reduce((a, b) => a + b, 0) / 120;
			assert.ok(Math.abs(share - said[1]) < 1e-9 && said[1] >= Math.min(goal, said[0]) && share <= Math.max(goal, said[0]) + 8, `seed ${seed}, ${goal}: ${said.map(v => v.toFixed(0)).join(' to ')}, read ${share.toFixed(0)}`); if (goal) assert.ok(share >= goal - 1, `seed ${seed}: ${share.toFixed(0)} of ${goal}`);
			assert.strictEqual(new Set(lie).size, 120, 'two things on one tile'); lie.forEach((c, i) => { assert.ok(c % 7 !== 0); if (list[i].pool === null) assert.strictEqual(c, was[i]); else assert.strictEqual(pool(c), list[i].pool, 'a piece left its land'); }); if (goal === 70) { assert.ok(Math.max(...h) <= 9, `a heap of ${Math.max(...h)}`); const at = new Set(lie); for (const c of lie) for (const d of [1, W, W + 1, W - 1]) if (!at.has(c - d) && at.has(c + d) && at.has(c + 2 * d) && far(c, c + d) === 1 && far(c + d, c + 2 * d) === 1) rows++; big += h.filter(n => n >= 3).length; } }
	}
	assert.ok(rows > 0.6 * big, `${rows} rows of three and more in ${big} heaps`);
});

test('no stack of a niche or a treasure room stands on ground that belongs to another guard alone', () => {
	const { layNiches: lay, carveRooms } = require('../src/biome/niches'), W = 40, H = 40, N = W * H, wall = c => c % W < 14 && ((c / W) | 0) < 30, bar = c => ((c / W) | 0) < 20, loot = () => Array.from({ length: 12 }, (_, i) => ({ c: 30 * W + 20 + i, zone: 0, worth: 1000 }));
	for (let s = 1; s <= 12; s++) { const posted = []; const args = { W, H, zone: new Int32Array(N), zones: [0], open: c => !wall(c), keep: () => false, stacks: [], towns: [], walk: () => true, calm: () => true, close: () => true, move: () => {}, post: c => posted.push(c), rng: lcg(s), bar }; lay({ ...args, loot: loot(), groups: () => [3, 3] }); carveRooms({ ...args, stacks: [], loot: loot(), groups: () => [3, 3], wood: wall, near: () => true, cut: () => {} }); assert.ok(posted.length, `seed ${s}: none`); assert.ok(posted.every(c => !bar(c)), `seed ${s}`); }
});

test('buildings of one kind change places inside their land until they stand as far apart as asked, none is lost', () => {
	const { partKinds } = require('../src/biome/niches'), W = 72, kinds = 'abcdefgh'.split(''), list = Array.from({ length: 48 }, (_, i) => ({ c: (4 + 9 * ((i / 8) | 0)) * W + 4 + 9 * (i % 8), key: kinds[(i / 6) | 0], pool: String((i % 8) < 4 ? 0 : 1) })), map = list.map(b => b.key), many = z => list.filter(b => b.pool === z).map(b => b.key).sort().join(''), was = ['0', '1'].map(many);
	const r = partKinds({ list, W, goal: [5, 40], rng: lcg(3), swap: (i, j) => { [map[i], map[j]] = [map[j], map[i]]; } }); assert.ok(r.from[0] > 80 && r.to[0] <= 12, r.from.concat(r.to).join(' ')); assert.ok(r.swaps > 5); assert.deepStrictEqual(['0', '1'].map(many), was); assert.deepStrictEqual(map, list.map(b => b.key));
	const none = partKinds({ list, W, goal: [100, 100], rng: lcg(3), swap: () => assert.fail('nothing to do') }); assert.strictEqual(none.swaps, 0);
});

test('heaps are random as often as asked in every land, and at a mine of its own kind no more often than on the originals', () => {
	const { nameLoot } = require('../src/biome/niches'); let own = 0, mines = 0; for (let s = 1; s <= 40; s++) {
		const list = []; for (let z = 0; z < 4; z++) { for (let i = 0; i < 25; i++) list.push({ kind: ['wood', 'ore', 'gems', 'random'][i % 4], land: z, mine: null }); for (let m = 0; m < 5; m++) for (let k = 0; k < 2; k++) list.push({ kind: 'mercury', land: z, mine: { id: 10 * z + m, own: 'mercury', dear: true, d: k + 1 } }); }
		const now = nameLoot({ list, share: 60, deck: ['wood', 'ore', 'gems', 'mercury'], rng: lcg(s) }); assert.strictEqual(now.length, list.length); for (let z = 0; z < 4; z++) { const l = now.filter((_, i) => list[i].land === z), n = l.filter(k => k === 'random').length / l.length; assert.ok(Math.abs(n - 0.6) < 0.06, `seed ${s}, land ${z}: ${n}`); }
		for (let id = 0; id < 40; id++) { const l = now.filter((_, i) => list[i].mine && list[i].mine.id === id); if (!l.length) continue; mines++; if (l.includes('mercury')) own++; } }
	assert.ok(own / mines > 0.42 && own / mines < 0.6, `${(100 * own / mines).toFixed(0)} percent of the mines have a heap of their own`); assert.ok(nameLoot({ list: [{ kind: 'random', land: 0, mine: null }], share: 0, deck: ['gold'], rng: lcg(1) }).every(k => k === 'gold'));
});

test('treasure is gathered or strewn until it lies as unevenly as asked, every heap whole and in its own land', () => {
	const { evenLoot } = require('../src/biome/niches'), W = 72, H = 72; for (const goal of [0.7, 3]) for (let s = 1; s <= 6; s++) {
		const r1 = lcg(s), used = new Set(), list = []; while (list.length < 90) { const c = (2 + ((r1() * 68) | 0)) * W + 2 + ((r1() * 68) | 0); if ([0, 1, W, W + 1, -1, -W, W - 1, 1 - W, -W - 1].some(d => used.has(c + d))) continue; used.add(c); list.push({ c, pool: c % W < 36 ? 'a' : 'b' }); }
		const at = list.map(p => p.c), [from, to] = evenLoot({ list, W, H, ground: () => true, open: (c, pool) => (c % W < 36 ? 'a' : 'b') === pool, goal, rng: r1, move: (i, c) => { at[i] = c; } }); assert.ok(Math.abs(to - goal) < 0.2, `goal ${goal}, seed ${s}: ${from.toFixed(2)} -> ${to.toFixed(2)}`); assert.deepStrictEqual(at, list.map(p => p.c)); assert.strictEqual(new Set(at).size, 90); assert.ok(list.every(p => (p.c % W < 36 ? 'a' : 'b') === p.pool)); }
});
