'use strict';
// S752, S050 (the player: "WHY CAN'T WE MAKE THE GUARDS EXACTLY LIKE THEY ARE ON THE MAN-MADE OR VCMI MADE MAPS"): which mines and small dwellings have a stack, the treasure rooms behind one and the ways between the lands, as many as on the original a planned map follows
const test = require('node:test'), assert = require('node:assert');
const { chooseGuarded, seatsFor, roomsBehind, waysBetween, spareWay } = require('../src/biome/ownguards'), { carveRooms } = require('../src/biome/niches'), { makersStyle } = require('../src/biome/artpass'), { drawCharacter } = require('../src/biome/bodies');
const dice = s => () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const grid = rows => { const W = rows[0].length, H = rows.length; return { W, H, at: c => rows[(c / W) | 0][c % W], where: ch => rows.flatMap((r, y) => [...r].map((q, x) => (q === ch ? y * W + x : -1)).filter(c => c >= 0)) }; };

test('every player\'s country gets the same number of guarded mines, near the share of the original', () => {
	for (let seed = 1; seed <= 40; seed++) {
		const items = []; for (let land = 0; land < 4; land++) for (const kind of ['gem', 'crystal', 'sulfur', 'mercury', 'gold']) items.push({ land, kind, has: kind === 'gold', must: kind === 'gold' }); for (let i = 0; i < 10; i++) items.push({ land: -1, kind: 'gem', has: false });
		const out = chooseGuarded({ items, share: 0.8, rng: dice(seed) }), each = [0, 1, 2, 3].map(z => items.filter(i => i.land === z && out.has(i)).length);
		assert.strictEqual(new Set(each).size, 1, `seed ${seed}: ${each}`); assert.ok(each[0] >= 3 && each[0] <= 5); assert.strictEqual(items.filter(i => i.land < 0 && out.has(i)).length, 8); assert.ok(items.filter(i => i.must).every(i => out.has(i)));
	}
});

test('a mine with no room for a stack is never chosen, one whose stack must stay always is', () => {
	const items = [{ land: 0, kind: 'a', never: true }, { land: 0, kind: 'b' }, { land: 1, kind: 'a' }, { land: 1, kind: 'b', has: true, must: true }], all = chooseGuarded({ items, share: 1, rng: dice(3) }), none = chooseGuarded({ items, share: 0, rng: dice(3) });
	assert.ok(!all.has(items[0]) && all.has(items[1]) && all.has(items[2]) && all.has(items[3])); assert.deepStrictEqual([...none], [items[3]]);
});

test('the stack stands where it sees most of the way in', () => {
	const W = 9, H = 9, door = 4 * W + 4, front = [5 * W + 3, 5 * W + 4, 5 * W + 5]; assert.strictEqual(seatsFor({ W, H, door, front, ok: c => c > 4 * W + 8, rng: dice(1) })[0], 5 * W + 4); assert.deepStrictEqual(seatsFor({ W, H, door, front, ok: () => false, rng: dice(1) }), []);
});

test('a room behind one stack is found with what lies in it, open country is none', () => {
	const g = grid(['############', '#..#.......#', '#..s.......#', '####.......#', '#..........#', '############']), stacks = g.where('s'), open = c => g.at(c) !== '#', loot = new Set([g.W + 1, 2 * g.W + 1, g.W + 5]);
	const r = roomsBehind({ W: g.W, H: g.H, open, stacks, loot: c => loot.has(c), most: 20 }); assert.strictEqual(r.length, 1); assert.strictEqual(r[0].loot, 2);
	assert.strictEqual(roomsBehind({ W: g.W, H: g.H, open, stacks: [4 * g.W + 5], loot: c => loot.has(c), most: 20 }).length, 0);
});

test('of the ways between the lands the second one goes first, a needed pair keeps one, and a country two in all', () => {
	const g = grid(['aaa#bbb#ccc', 'aaaabbbbccc', 'aaa#bbb#ccc', 'aaaabbb#ccc', 'aaa#bbb#ccc']), land = c => ({ a: 0, b: 1, c: 2 }[g.at(c)] ?? -1), ways = waysBetween({ W: g.W, H: g.H, open: c => g.at(c) !== '#', land, stacks: [g.W + 3] });
	assert.deepStrictEqual(ways.map(w => [w.a, w.b, w.stacks.length]), [[0, 1, 1], [1, 2, 0]]);   // the two openings between a and b lie so near each other that they are one place
	const two = [{ a: 0, b: 1 }, { a: 0, b: 1 }, { a: 0, b: 2 }, { a: 1, b: 2 }, { a: 0, b: 3 }, { a: 1, b: 3 }], home = z => z < 2, needed = (a, b) => home(a) !== home(b), rest = two.slice(), gone = []; for (;;) { const w = spareWay({ ways: rest, home, needed, tried: new Set(), rng: dice(5) }); if (!w) break; gone.push(w); rest.splice(rest.indexOf(w), 1); }
	assert.deepStrictEqual(gone, [two[0], two[1]].filter(w => gone.includes(w))); assert.strictEqual(gone.length, 2); assert.strictEqual(rest.length, 4);
});

test('a treasure room is dug into the thick of the wood: shut all round, one way in with its stack', () => {
	const W = 24, H = 24, wood = new Uint8Array(W * H), cut = new Set(), at = [], posts = []; for (let y = 6; y < 18; y++) for (let x = 6; x < 18; x++) wood[y * W + x] = 1;
	const loot = [1, 2, 3, 4, 5].map(i => ({ worth: i * 500, zone: 0, c: i })), r = carveRooms({ W, H, zone: new Int32Array(W * H), zones: [0], wood: c => !!wood[c], open: c => !wood[c], near: () => true, stacks: [], towns: [], groups: () => [4], loot, calm: () => true, cut: l => l.forEach(c => { wood[c] = 0; cut.add(c); }), move: (p, c) => at.push(c), post: g => posts.push(g), rng: dice(7) });
	assert.strictEqual(r.rooms, 1); assert.strictEqual(r.pieces, 4); assert.strictEqual(posts.length, 1); assert.ok(at.every(c => cut.has(c)) && new Set(at).size === 4);
	const rooms = roomsBehind({ W, H, open: c => !wood[c], stacks: posts, loot: c => at.includes(c) }); assert.strictEqual(rooms.length, 1); assert.strictEqual(rooms[0].loot, 4);
});

test('a ground takes the mix of scenery of the drawn original, one the original does not have the makers\' usual row with the original\'s leaning', () => {
	const MAKERS = require('../src/biome/makers.json'), own = drawCharacter(578009076), stone = MAKERS.keys.indexOf('rock'), s = makersStyle(dice(1), own); assert.ok(own.mix && own.mix.all.length === MAKERS.keys.length);
	for (const g of Object.keys(MAKERS.shares)) { const row = s.shares(g), sum = MAKERS.keys.reduce((a, k) => a + row[k], 0); assert.ok(Math.abs(sum - 100) < 0.01, `${g}: ${sum}`); if (own.mix[g]) MAKERS.keys.forEach((k, i) => assert.ok(Math.abs(row[k] - 100 * own.mix[g][i] / own.mix[g].reduce((a, b) => a + b, 0)) < 0.01)); }
	// an original with many stones has more of them on a ground it does not show than one with few
	const all = Array.from({ length: 200 }, (_, i) => drawCharacter(i + 1)).filter(c => !c.mix.lv).sort((a, b) => a.mix.all[stone] - b.mix.all[stone]); assert.ok(makersStyle(dice(1), all[all.length - 1]).shares('lv').rock > makersStyle(dice(1), all[0]).shares('lv').rock);
});

test('a planned map has the special buildings of the original it follows, and as many; without one each kind is drawn by itself', () => {
	const { draw } = require('../src/biome/special'), OWN = require('../src/biome/ownkinds.json').special, name = s => (s.oneWay ? 'oneWay' : /^abandoned/.test(s.type) || s.subtype === 'abandoned' ? 'abandonedMine' : s.type.replace('DUPLICATE', '')), rare = rate => Math.round(20 * rate);
	assert.strictEqual(OWN.length, require('../src/biome/characters.json').rows.length); let signs = 0;
	OWN.forEach((its, row) => { const out = draw({ rare, rng: dice(row), lever: 1, underground: false, terrain: 'grass', seed: row, own: { rare, rng: dice(row + 99) }, row }), n = {}; for (const s of out) n[name(s)] = (n[name(s)] || 0) + 1;
		for (const k in n) assert.ok(its[k], `row ${row}: a ${k}, which its original has not`); assert.strictEqual(n.sign || 0, Math.round(20 * (its.sign || 0)), `row ${row}: signs`); if (n.sign) signs++; });
	assert.ok(signs >= 9 && signs <= 12, `signs on ${signs} of 35`);
	let by = 0; for (let seed = 1; seed <= 60; seed++) if (draw({ rare, rng: dice(seed), lever: 1, underground: false, terrain: 'grass', seed }).some(s => s.type === 'sign')) by++; assert.ok(by > 12 && by < 40, `signs on ${by} of 60 without a plan`);
});
