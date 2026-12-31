/**
 * late-scenery.test.js - on a template map's surface the loot goes down before the scenery, as in the engine, and every zone line ends as closed as it was (S654, S166, S195; the lead, 2026-12-21: "every zone line as
 * closed as before ... nothing sealed"). latescenery.js alone on a level drawn here; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { liftScenery, layScenery, fillByDepth, profileFor, farCut } = require('../src/biome/latescenery');
const { blockingCells, visitableCells, footprintBlock, markApproach, OCCUPIED, RESERVED } = require('../src/biome/content');

const W = 60, H = 40, N = W * H, at = (x, y) => y * W + x, rngOf = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const entry = (type, x, y, tpl, subtype) => ({ instanceName: `${type}_${x}_${y}`, l: 0, x, y, type, subtype, template: { animation: tpl.animation, mask: tpl.mask } });
const isDecor = o => !/^(randomMonster|treasureChest|creatureBank)/.test(o.type), ROCK = { animation: 'rock', mask: ['B'] };
const CHEST = { animation: 'AVTchst0', mask: ['VA'], visitableFrom: ['+++', '+-+', '+++'] };

// two zones side by side, a wall three tiles deep on each side of the line at x 30 with one door at y 20, a way held open along y 20
function level() {
	const zone = Int32Array.from({ length: N }, (_, c) => (c % W < 30 ? 0 : 1)), blocked = new Uint8Array(N), objects = [];
	for (let y = 0; y < H; y++) for (let x = 27; x < 33; x++) if (Math.abs(y - 20) > 1) { objects.push(entry('rock', x, y, ROCK, 'object')); footprintBlock(ROCK, x, y, 0, W, H, blocked); }
	for (let x = 2; x < 58; x++) blocked[at(x, 20)] |= RESERVED;
	const spec = { treasure: [{ min: 1000, max: 4000, density: 8 }, { min: 9000, max: 20000, density: 2 }] };
	return { plan: { zone, objects, biomeTerrain: ['gr', 'gr'], zoneMeta: [{ spec }, { spec }], roadCells: new Set(), p: {} }, blocked };
}
const body = objs => { const s = new Set(); for (const o of objs) for (const [x, y] of blockingCells(o.template, o.x, o.y)) s.add(at(x, y)); return s; };
// steps across the line between two tiles nothing stands on
const across = objs => { const b = body(objs), out = new Set(); for (let y = 0; y < H; y++) for (const dy of [-1, 0, 1]) if (y + dy >= 0 && y + dy < H && !b.has(at(29, y)) && !b.has(at(30, y + dy))) out.add(y); return [...out]; };

test('nothing put down in between: every piece comes back where it stood', () => {
	const { plan, blocked } = level(), was = plan.objects.slice(), grid = blocked.slice();
	const st = liftScenery(plan, 0, W, H, blocked, isDecor);
	assert.strictEqual(plan.objects.length, 0);
	for (let y = 0; y < H; y++) if (Math.abs(y - 20) > 1) assert.ok(blocked[at(29, y)] & OCCUPIED && blocked[at(30, y)] & OCCUPIED, `line open at ${y} while the loot goes down`);
	// the engine shuts a border tile and its straight neighbour (ConnectionsPlacer::createBorder): two tiles, and no more of the wall
	assert.strictEqual(st.shut[at(28, 5)], 1, 'the second tile of the line is open');
	assert.ok(!(blocked[at(27, 5)] & OCCUPIED) || st.shut[at(27, 5)] === 2, 'the depth of the wall is ground, or too far from a way');
	const r = layScenery(plan, 0, W, H, blocked, st, rngOf(3), entry);
	assert.deepStrictEqual([r.back, r.gone, r.bare.length], [was.length, 0, 0]);
	assert.deepStrictEqual([...blocked], [...grid]);
});

test('200 levels with chests in the depth of the walls: the line is closed but for its door, no way in is built over', () => {
	for (let s = 1; s <= 200; s++) {
		const rng = rngOf(s * 7919), { plan, blocked } = level(), st = liftScenery(plan, 0, W, H, blocked, isDecor), chests = [];
		for (let k = 0; k < 14; k++) {
			const x = 26 + ((rng() * 8) | 0), y = 14 + ((rng() * 13) | 0), c = at(x, y); if (blocked[c]) continue;
			const o = { ...entry('treasureChest', x, y, CHEST, 'object'), template: CHEST }; plan.objects.push(o); chests.push(o); footprintBlock(CHEST, x, y, 0, W, H, blocked); markApproach(CHEST, x, y, 0, W, H, blocked);
		}
		const open = chests.map(o => visitableCells(o.template, o.x, o.y).flatMap(([vx, vy]) => [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]].map(([dx, dy]) => at(vx + dx, vy + dy))).filter(c => !(blocked[c] & OCCUPIED)));
		const r = layScenery(plan, 0, W, H, blocked, st, rng, entry);
		assert.deepStrictEqual(across(plan.objects).filter(y => Math.abs(y - 20) > 1), [], `seed ${s}: the line is open`);
		assert.strictEqual(r.bare.length, 0, `seed ${s}`);
		open.forEach((cells, i) => assert.ok(!cells.length || cells.some(c => !(blocked[c] & OCCUPIED)), `seed ${s}: chest ${i} is shut in`));
	}
});

test('the depth fill reaches stock\'s shares, keeps what it is told to keep and shuts no ground off', () => {
	const share = [0.6, 0.3, 0.25, 0.3], keepRow = 10;
	for (let s = 1; s <= 12; s++) {
		const { plan, blocked } = level(), r = fillByDepth(plan, 0, W, H, blocked, rngOf(s * 104729), entry, { profile: { ...profileFor('x'), share }, keep: c => ((c / W) | 0) === keepRow, isDecor });
		r.forEach((t, i) => assert.ok(t.after <= t.want + 12 && t.after >= Math.min(t.want, t.before) && t.after >= t.want - Math.max(4, 0.12 * t.land), `seed ${s} class ${i}: ${JSON.stringify(t)}`));
		const b = body(plan.objects), first = at(5, 20), seen = new Set([first]), q = [first];
		for (let x = 0; x < W; x++) if (x < 27 || x > 32) assert.ok(!b.has(at(x, keepRow)), 'a tile to keep is built on');
		for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = at(x + dx, y + dy); if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && !b.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } } }
		let cut = 0; for (let c = 0; c < N; c++) if (!b.has(c) && !seen.has(c)) cut++;
		assert.strictEqual(cut, 0, `seed ${s}: ${cut} tiles shut off`);
	}
});

test('the engine\'s cut: a poor zone\'s ground is shut nearer to its ways than a rich one\'s, a very rich one\'s nearer again', () => {
	assert.ok(Math.abs(farCut([{ min: 1000, max: 4000, density: 8 }, { min: 3000, max: 9000, density: 4 }, { min: 9000, max: 20000, density: 2 }]) - 31.5) < 0.1);
	assert.strictEqual(farCut([{ min: 10000, max: 20000, density: 11 }]), 81 * 0.45);
	assert.ok(farCut([{ min: 50000, max: 100000, density: 12 }]) < 81 * 0.45);
});

test('ground far from every way gets one, as the engine runs it: after that no tile the engine would reach is shut, and the new ways join the old', () => {
	const { freeReach } = require('../src/biome/latescenery');
	// one zone 60 by 40 with a single way along its left side: most of it is far from it
	const zone = new Int32Array(N), blocked = new Uint8Array(N), treasure = [{ min: 3000, max: 9000, density: 14 }, { min: 9000, max: 20000, density: 7 }, { min: 1000, max: 4000, density: 30 }];
	for (let y = 2; y < 38; y++) blocked[at(4, y)] |= RESERVED;
	const plan = { zone, objects: [], biomeTerrain: ['gr'], zoneMeta: [{ spec: { type: 'playerStart', treasure } }], roadCells: new Set(), p: {} }, st = liftScenery(plan, 0, W, H, blocked, isDecor, rngOf(5));
	assert.ok(st.counts.run >= 3, `${st.counts.run} ways`);
	const way = c => st.ways[c] || (blocked[c] & RESERVED), cut = farCut(treasure), reach = freeReach(treasure), near = (c, d) => { const x = c % W, y = (c / W) | 0, r = Math.ceil(Math.sqrt(d)); for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= d && x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && way(at(x + dx, y + dy))) return true; return false; };
	for (let y = 3; y <= H - 3; y++) for (let x = 3; x <= W - 3; x++) assert.ok(near(at(x, y), reach), `(${x},${y}) is far from every way`);
	for (let c = 0; c < N; c++) assert.strictEqual(st.shut[c] === 2, !near(c, cut), `tile ${c % W},${(c / W) | 0}`);
	const seen = new Set([at(4, 2)]), q = [at(4, 2)]; for (let h = 0; h < q.length; h++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = q[h] % W + dx, y = ((q[h] / W) | 0) + dy, n = at(x, y); if (x >= 0 && y >= 0 && x < W && y < H && !seen.has(n) && way(n)) { seen.add(n); q.push(n); } }
	for (let c = 0; c < N; c++) if (st.ways[c]) assert.ok(seen.has(c), 'a new way hangs loose');
});

test('the Scenery slider moves the inside and leaves the edge: nothing asked at 0, twice the share at 2, 1 as it was (S358)', () => {
	const run = scale => { const { plan, blocked } = level(); return fillByDepth(plan, 0, W, H, blocked, rngOf(11), entry, { profile: profileFor('Golems Aplenty'), isDecor, ...(scale === undefined ? {} : { scale }) }); };
	const [none, one, two, said] = [run(0), run(1), run(2), run(undefined)];
	assert.deepStrictEqual(said, one);
	for (let i = 1; i < one.length; i++) { assert.strictEqual(none[i].want, 0); assert.strictEqual(none[i].after, none[i].before, `class ${i} at 0`); if (one[i].land > 100) assert.ok(two[i].after > one[i].after, `class ${i}: ${two[i].after} against ${one[i].after}`); }
	assert.strictEqual(none[0].want, one[0].want); assert.strictEqual(two[0].want, one[0].want);
});

test('a start\'s land has its own share, and its scenery grows out of what stands: fewer lone pieces, more open ground (S881)', () => {
	const share = [0.6, 0.35, 0.35, 0.35], start = [0.6, 0.22, 0.22, 0.22], SEEDS = [[9, 9], [20, 8], [10, 30], [21, 31]];
	const run = (s, own) => {
		const { plan, blocked } = level(); plan.biomeTerrain = ['gr', 'dt']; for (const [x, y] of SEEDS) for (let k = 0; k < 6; k++) { const o = entry('rock', x + k % 3, y + ((k / 3) | 0), ROCK, 'object'); plan.objects.push(o); footprintBlock(ROCK, o.x, o.y, 0, W, H, blocked); }
		const r = fillByDepth(plan, 0, W, H, blocked, rngOf(s * 104729), entry, { profile: { ...profileFor('x'), share: own ? share : start, start: own ? start : null }, starts: [[14, 20]], isDecor }), b = body(plan.objects);
		const seen = new Set(); let lone = 0, wide = 0; for (const c of b) { if (seen.has(c) || c % W > 26) continue; const q = [c]; seen.add(c); for (let h = 0; h < q.length; h++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = q[h] + dy * W + dx; if (b.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } } if (q.length < 4 && q.every(n => n % W > 2 && n % W < 25 && n >= 3 * W && n < N - 3 * W)) lone++; }
		for (let y = 4; y < H - 4; y++) for (let x = 4; x < 25; x++) { let near = false; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) near = near || b.has(at(x + dx, y + dy)); if (!near) wide++; }
		let tight = 0; const free = (x, y) => x > 2 && x < 25 && y > 2 && y < H - 3 && !b.has(at(x, y)); for (let y = 3; y < H - 3; y++) for (let x = 3; x < 25; x++) if (free(x, y) && ![[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([i, j]) => free(x + i, y + j) && free(x + i + 1, y + j) && free(x + i, y + j + 1) && free(x + i + 1, y + j + 1))) tight++;
		return { r, lone, wide, tight };
	};
	const lone = [0, 0], wide = [0, 0], tight = [0, 0];
	for (let s = 1; s <= 6; s++) {
		const now = run(s, true), was = run(s, false); assert.strictEqual(now.r.length, 8); assert.strictEqual(was.r.length, 4);
		for (const i of [1, 2]) { const inn = now.r[i + 4], out = now.r[i]; assert.ok(inn.land && out.land); assert.ok(Math.abs(inn.after / inn.land - 0.22) < 0.05, `start ${inn.after} of ${inn.land}`); assert.ok(out.after / out.land > 0.29, `other ${out.after} of ${out.land}`); }
		lone[0] += now.lone; lone[1] += was.lone; wide[0] += now.wide; wide[1] += was.wide; tight[0] += now.tight; tight[1] += was.tight;
	}
	console.log(`# lone ${lone.join(' against ')}, wide ${wide.join(' against ')}, ways one tile wide ${tight.join(' against ')}`); assert.ok(lone[0] < 0.6 * lone[1], `lone clumps ${lone}`); assert.ok(wide[0] > wide[1], `open ground ${wide}`); assert.ok(tight[0] < 0.4 * tight[1], `ways one tile wide ${tight}`);
});
