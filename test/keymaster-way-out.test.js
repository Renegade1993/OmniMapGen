/**
 * keymaster-way-out.test.js - S638 and S042 (the player, 2026-11-02: "I swore the only path through to the rest of the map was through another player's area"): a
 * keymaster area (src/biome/keymaster.js) is never put on the only way out of a start that enters no other start's zone. No map is generated here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { addKeymasterPockets, doorsOf } = require('../src/biome/keymaster');

const W = 48, H = 40;
const TOWN = { animation: 'AVTOWN', editorAnimation: '', mask: ['VBBBV', 'BBBBB', 'BBABB'], visitableFrom: ['---', '+-+', '+++'] };

/**
 * Start 0 top left, start 1 top right, zone 2 under start 0 (the only zone of an area's size), zone 3 the rest with the middle of the map. Walls between
 * them with one-tile doors: 0 to 1, 0 to 2, 2 to 3, 1 to 3; `own` adds one from start 0 to zone 3.
 */
function map(own) {
	const zone = new Int32Array(W * H), openMask = new Uint8Array(W * H).fill(1);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const c = y * W + x;
		zone[c] = y <= 13 ? (x <= 23 ? 0 : 1) : y <= 27 && x <= 23 ? 2 : 3;
		if (y === 13 || (x === 23 && y < 27) || (y === 27 && x <= 23)) openMask[c] = 0;
	}
	for (const [x, y] of [[23, 6], [10, 13], [10, 27], [36, 13], ...(own ? [[23, 13]] : [])]) openMask[y * W + x] = 1;
	const objects = [[12, 5], [38, 5]].map(([x, y]) => ({ l: 0, x, y, type: 'randomTown', subtype: 'object', template: TOWN }));
	let s = 7;
	const rng = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
	return { objects, plans: [{ zone, classes: ['player', 'player', 'standard', 'standard'], openMask, p: {}, roadCells: new Set() }], W, H, starts: [{ x: 12, y: 5 }, { x: 38, y: 5 }], rng, count: 1 };
}

test('an area that would leave a start no way but through another start\'s zone is not made, and the log says why', () => {
	const m = map(false), line = addKeymasterPockets(m);
	assert.match(line, /found no place .*"shutsIn":1/);
	assert.strictEqual(m.objects.length, 2, 'nothing was put on the map');
});

test('an area is not made when shutting it leaves a start under half of the open ground that is no other start\'s', () => {
	// start 0 with a door of its own to zone 3, the starts' zones cut to rows 4 to 12 and zone 3 to a strip round the middle: with zone 2 shut a start has 284 of 583 tiles
	const m = map(true), { zone, openMask } = m.plans[0];
	for (let c = 0; c < W * H; c++) { const x = c % W, y = (c / W) | 0; if (zone[c] < 2 ? y < 4 : zone[c] === 3 && (y > 24 || x > 30)) openMask[c] = 0; }
	for (const [x, y, o] of [[10, 27, 0], [36, 13, 0], [28, 13, 1], [23, 20, 1]]) openMask[y * W + x] = o;
	const line = addKeymasterPockets(m);
	assert.match(line, /found no place .*"half":1/);
	assert.strictEqual(m.objects.length, 2, 'nothing was put on the map');
});

test('with a way of its own to the middle the same start keeps the area beside it', () => {
	const m = map(true), line = addKeymasterPockets(m);
	assert.match(line, /pocket zone 2 .* shut by \d+ border guard/);
	const tent = m.objects.find(o => o.type === 'keymasterTent');
	assert.strictEqual(m.plans[0].zone[tent.y * W + tent.x], 3);
});

test('the tent never takes the last way in to a building', () => {
	// two places for the tent, every other tile a road: at (30,20) its body lies on the one tile the bank at (31,19) is entered from
	const free = (x, y) => (x >= 28 && x <= 30 && y >= 19 && y <= 21) || (x >= 36 && x <= 38 && y >= 30 && y <= 32), spots = new Set();
	for (let seed = 1; seed <= 20; seed++) {
		const m = map(true); let s = seed * 7919; m.rng = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
		for (let c = 0; c < W * H; c++) if (!free(c % W, (c / W) | 0)) m.plans[0].roadCells.add(c);
		m.objects.push({ l: 0, x: 31, y: 19, type: 'creatureBank', subtype: 'object', template: { animation: 'b', mask: ['A'], visitableFrom: ['---', '---', '+++'] } }, ...[[31, 20], [32, 20]].map(([x, y]) => ({ l: 0, x, y, type: 'rock', subtype: 'object', template: { animation: 'r', mask: ['B'] } })));
		addKeymasterPockets(m); const t = m.objects.find(o => o.type === 'keymasterTent'); assert.ok(t, `seed ${seed}: the area is made`); spots.add(t.x + ',' + t.y);
	}
	assert.deepStrictEqual([...spots], ['38,31']);
});

test('the tent stands where every start still comes to the others, to the tent and to the middle (S752, S638)', () => {
	// zone 3 joins the two starts by rows 14 to 16 alone, just high enough for a tent: 24 draws, and the walk done anew with the tent there
	for (let seed = 1; seed <= 24; seed++) {
		const m = map(true), pl = m.plans[0]; pl.openMask[6 * W + 23] = 0; for (let y = 17; y <= 19; y++) for (let x = 24; x < W; x++) if (x !== 26) pl.openMask[y * W + x] = 0;
		let s = seed * 7919; m.rng = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
		assert.match(addKeymasterPockets(m), /pocket zone 2 .* shut by/, `seed ${seed}`); const tent = m.objects.find(o => o.type === 'keymasterTent'), no = new Set([tent.y * W + tent.x, tent.y * W + tent.x - 1]);
		const seen = new Set([6 * W + 12]), q = [...seen]; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const c = q[h] + b * W + a; if (!seen.has(c) && pl.openMask[c] && pl.zone[c] !== 2 && !no.has(c)) { seen.add(c); q.push(c); } }
		assert.ok(seen.has(6 * W + 38) && seen.has((tent.y + 1) * W + tent.x), `seed ${seed}: the tent at ${tent.x},${tent.y}`);
	}
});

// a planned map (S752, 2026-12-25): its lands are full, so the tent gets a glade cut into the scenery and the loot on the area's border moves into the area
const tree = (x, y) => ({ l: 0, x, y, type: 'oakTrees', subtype: 'object', template: { animation: 't', mask: ['B'], visitableFrom: ['---', '---', '---'] } });
/** zone 3 full of trees but for its column 26 and row 28, by which every start comes to it; a heap on the area's door to zone 3 */
const full = () => { const m = map(true), pl = m.plans[0]; for (let c = 0; c < W * H; c++) { const x = c % W, y = (c / W) | 0; if (pl.zone[c] === 3 && pl.openMask[c] && x !== 26 && y !== 28 && y !== 14) m.objects.push(tree(x, y)); }
	m.objects.push({ l: 0, x: 10, y: 27, type: 'resource', subtype: 'wood', template: { animation: 'w', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } }); return Object.assign(m, { only: new Set([2]), most: 24 }); };
test('on a planned map the tent gets a glade where no place is open, and loot on the border moves into the area', () => {
	const without = full(), n = without.objects.length; assert.match(addKeymasterPockets(without), /found no place .*"occupied":1/); assert.strictEqual(without.objects.length, n);
	const m = full(), cut = [], used = new Set(), trees = c => m.objects.filter(o => o.type === 'oakTrees' && o.y * W + o.x === c);
	const line = addKeymasterPockets({ ...m, used, clear: { can: c => trees(c).length > 0, cut: cells => { for (const c of cells) for (const o of trees(c)) { cut.push(c); m.objects.splice(m.objects.indexOf(o), 1); } } } });
	assert.match(line, /pocket zone 2 .* shut by \d+ border guard/); assert.deepStrictEqual([...used], [2]);
	const heap = m.objects.find(o => o.type === 'resource'), tent = m.objects.find(o => o.type === 'keymasterTent'), guards = m.objects.filter(o => o.type === 'borderGuard'), zone = m.plans[0].zone;
	assert.strictEqual(zone[heap.y * W + heap.x], 2); assert.ok(guards.every(g => Math.max(Math.abs(g.x - heap.x), Math.abs(g.y - heap.y)) > 1), 'the heap lies off the guards'); assert.strictEqual(zone[tent.y * W + tent.x], 3); assert.ok(cut.length > 0 && cut.length <= 3, `${cut.length} trees cut`);
	assert.ok(!m.objects.some(o => o.type === 'oakTrees' && o.x >= tent.x - 1 && o.x <= tent.x && (o.y === tent.y || o.y === tent.y + 1)), 'the tent and the tiles before it are free');
});
test('an area keeps one way for each land beside it, one tile wide, at the way cut for it', () => {
	// a land of 20 by 12 whose upper border is open on 9 tiles and on 2, its right border on 6
	const zone = new Int32Array(W * H).fill(0), shut = new Set(); for (let y = 10; y < 22; y++) for (let x = 5; x < 25; x++) zone[y * W + x] = 2; for (let y = 0; y < H; y++) for (let x = 25; x < W; x++) zone[y * W + x] = 1;
	for (let x = 4; x < 26; x++) { if (!(x >= 6 && x < 15) && !(x === 20 || x === 21)) shut.add(9 * W + x); shut.add(22 * W + x); } for (let y = 9; y < 23; y++) { shut.add(y * W + 4); if (y < 12 || y > 17) shut.add(y * W + 25); }
	const open = c => !shut.has(c), at = c => [c % W, (c / W) | 0], ways = opts => { const d = doorsOf({ W, H, zone, z: 2, open, ...opts }); for (const c of d.close) assert.ok(!d.keep.has(c)); return [...d.keep].map(at); };
	const a = ways({}), up = a.filter(([, y]) => y === 10), right = a.filter(([x]) => x === 24); assert.ok(up.length >= 1 && up.length <= 2 && up.every(([x]) => x >= 19), `the narrow way: ${JSON.stringify(up)}`); assert.ok(right.length >= 1 && right.length <= 2); assert.strictEqual(a.length, 2, 'one tile to a way');
	const b = ways({ at: [10 * W + 9] }).filter(([, y]) => y === 10); assert.ok(b.length >= 1 && b.length <= 2 && b.every(([x]) => x < 19), `the way that was cut: ${JSON.stringify(b)}`);
});

test('the tent does not part the starts: it never stands in the only way between them', () => {
	// the starts come to each other by row 14 of zone 3 alone (no door between their zones); a glade there costs as few trees as one beside the way. Found on a finished map: Classic 108x108, four players, two starts on either side of the tent (S752, 2026-12-26)
	for (let seed = 1; seed <= 24; seed++) {
		const m = full(), pl = m.plans[0]; pl.openMask[6 * W + 23] = 0; let s = seed * 7919; m.rng = () => { s = (s * 48271) % 2147483647; return s / 2147483647; }; const trees = c => m.objects.filter(o => o.type === 'oakTrees' && o.y * W + o.x === c);
		assert.match(addKeymasterPockets({ ...m, clear: { can: c => trees(c).length > 0, cut: cells => { for (const c of cells) for (const o of trees(c)) m.objects.splice(m.objects.indexOf(o), 1); } } }), /pocket zone 2 .* shut by/, `seed ${seed}`);
		const tent = m.objects.find(o => o.type === 'keymasterTent'), hard = new Set(); for (const o of m.objects) if (o.type !== 'resource') o.template.mask.forEach((r, i) => [...r].forEach((k, j) => { if (/[BA]/.test(k)) hard.add((o.y - (o.template.mask.length - 1 - i)) * W + o.x - (r.length - 1 - j)); }));
		const seen = new Set([6 * W + 12]), q = [...seen]; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const c = q[h] + b * W + a; if (!seen.has(c) && pl.openMask[c] && !hard.has(c)) { seen.add(c); q.push(c); } }
		assert.ok(seen.has(6 * W + 38), `seed ${seed}: the tent at ${tent.x},${tent.y} parts the starts`); assert.ok(seen.has((tent.y + 1) * W + tent.x), `seed ${seed}: nobody comes to the tent`);
	}
});
