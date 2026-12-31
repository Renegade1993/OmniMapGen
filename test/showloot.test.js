/**
 * showloot.test.js - what lies on the map is seen (S731, the player's ring round one artifact a third hidden by a mountain; S616: "some loot items are too close to other objects and thus are too difficult to see"). The last pass over the
 * objects as they will be written (showloot.js): each of its five ways on a map drawn for it, with pictures made of whole tiles, and what it may not do: open what was shut, or touch what is in sight.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { showLoot } = require('../src/biome/showloot'), C = require('../src/biome/content'), real = require('../src/biome/pictures');

const ALL = ['+++', '+-+', '+++'], FULL = Uint32Array.from({ length: 32 }, () => 0xffffffff), W = 24, H = 24;
/** A picture is the tiles it fills, from the anchor. */
const HALF = FULL.map((v, k) => (k < 16 ? v : 0)), ART = { awning: [[0, 0], [0, -1, true], [0, 1]], small: [[0, 0]], tall: [[0, 0], [0, -1]], bank: [[0, 0], [0, -1], [0, 1]], thin: [[0, 0]], bird: [[0, 0], [-1, -1]], cat: [[0, 0]] };
const pics = { spriteOf: a => ART[a] && { a }, coverage: (x, y, s) => new Map(ART[s.a].map(([dx, dy, half]) => [`${x + dx},${y + dy}`, half ? HALF : FULL])), drawnBefore: real.drawnBefore, pop: real.pop };
const put = (type, x, y, animation, mask, more = {}) => ({ type, subtype: 'object', x, y, l: 0, instanceName: `${type}_${x}_${y}_0`, template: { animation, mask, visitableFrom: ALL }, ...more });
const chest = (x, y) => put('treasureChest', x, y, 'small', ['A']), relic = (x, y) => put('randomArtifactRelic', x, y, 'small', ['A']), hill = (x, y, a = 'tall') => ({ ...put('mountain', x, y, a, ['B']), template: { animation: a, mask: ['B'] } }), house = (x, y) => put('creatureBank', x, y, 'bank', ['A']), stack = (x, y, a = 'cat') => put('monster', x, y, a, ['A'], { options: { amount: 5 } });
const run = (o, { walls = [], swap = null, worth } = {}) => { const shut = new Set(walls.map(String)), r = showLoot(o, { W, H, NL: 1, C, pics, roots: ['x'], ground: (l, c) => !shut.has(`${c % W},${(c / W) | 0}`), road: () => false, code: () => 'gr', zone: () => 0, swap, ...(worth ? { worth } : {}) }); return [r.seen, r.creature, r.moved, r.scenery, r.traded, r.gone, r.left]; };
const cage = (x, y, but = []) => { const w = []; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) if (Math.max(Math.abs(a), Math.abs(b)) === 2 || !(a === 0 && b === 0)) if (!but.some(([u, v]) => u === a && v === b)) w.push([x + a, y + b]); return w; };

test('what is in sight stays as it is', () => { const o = [chest(5, 5), hill(9, 9), stack(5, 6)], was = JSON.stringify(o); assert.deepStrictEqual(run(o), [0, 0, 0, 0, 0, 0, 0]); assert.strictEqual(JSON.stringify(o), was); });

// river-road.test.js, seed 1 at 108x108, and road-network-off-free.test.js, seed 1 (December 29th): the map was not made, the ground of a tile above its first row was asked for
test('scenery that hangs over the map\'s edge does not end the pass', () => {
	const asked = [], rows = (l, c) => { asked.push(c); assert.ok(c >= 0 && c < W * H, `the ground of tile ${c} asked for`); return 'gr'; }, wood = (x, y, m) => ({ ...put('mountain', x, y, 'tall', m), template: { animation: 'tall', mask: m } });
	for (const o of [wood(5, 0, ['B', 'B']), wood(0, 7, ['BB']), wood(W, 9, ['BB']), wood(4, H, ['B', 'B'])]) { showLoot([chest(12, 12), o], { W, H, NL: 1, C, pics, roots: ['x'], ground: () => true, road: () => false, code: rows, zone: () => 0 }); }
	assert.ok(asked.length > 0);
});

// the 21 Classic maps after the first reading of the pass (December 27th): a campfire moved onto snow, a relic traded away left its guard over nothing, a river may have lost the mountain it ended at
test('never onto another ground, never leaving a stack with nothing near it, never taking the mountain a river ends at', () => {
	const go = (o, { walls = [], river = () => false, code = () => 'gr' } = {}) => { const shut = new Set(walls.map(String)), r = showLoot(o, { W, H, NL: 1, C, pics, roots: ['x'], ground: (l, c) => !shut.has(`${c % W},${(c / W) | 0}`), road: () => false, code, river, zone: () => 0 }); return [r.seen, r.creature, r.moved, r.scenery, r.traded, r.gone, r.left]; };
	const a = [chest(5, 5), hill(5, 6), stack(4, 5)]; assert.deepStrictEqual(go(a, { code: (l, c) => (c === 5 * W + 5 ? 'gr' : 'sn') }), [1, 0, 0, 0, 0, 1, 0], 'hidden whole: it goes, though its stack is left with nothing else'); assert.ok(!a.some(q => q.type === 'treasureChest'));
	const b = [chest(5, 5), hill(5, 6), hill(20, 20, 'thin')]; assert.deepStrictEqual(go(b, { walls: cage(5, 5, [[0, 1]]), river: (l, c) => c === 6 * W + 6 }), [1, 0, 0, 0, 0, 1, 0]); assert.ok(b.some(q => q.x === 5 && q.y === 6 && q.template.animation === 'tall'), 'the mountain stays');
	const c = [relic(5, 5), hill(5, 6), stack(4, 5), chest(15, 15), stack(15, 16)]; assert.deepStrictEqual(go(c, { walls: cage(5, 5, [[0, 1]]), river: (l, k) => k === 6 * W + 6 }), [1, 0, 0, 0, 0, 1, 0], 'the chest would not be seen in the relic\'s place, and a relic hidden whole comes off'); assert.ok(!c.some(q => /Relic/.test(q.type)));
});

// S586B, the player: "Both: wider doorways and no wide creature on a narrow one." The planner widened the ways between two lands alone
test('a way one tile wide at a stack gets a second tile beside it; a nook, a wider way and a river\'s mountain stay as they are', () => {
	const rocks = list => list.map(([x, y]) => hill(x, y, 'thin')), line = (y, but = []) => Array.from({ length: 9 }, (_, k) => 8 + k).filter(x => !but.includes(x)).map(x => [x, y]);
	// open ground left and right, and between them a way along row 10, rows 9 and 11 of one-tile scenery beside it, the stack in the middle
	const make = () => [stack(12, 10), ...rocks([...line(9), ...line(11)])], walls = []; for (let y = 0; y < H; y++) if (y < 9 || y > 11) for (let x = 8; x <= 16; x++) walls.push([x, y]);
	const go = (o, more = {}) => { const shut = new Set(walls.map(String)); return showLoot(o, { W, H, NL: 1, C, pics, roots: ['x'], ground: (l, c) => !shut.has(`${c % W},${(c / W) | 0}`), road: () => false, code: () => 'gr', zone: () => 0, widen: true, ...more }); };
	let o = make(), was = o.length, r = go(o); assert.deepStrictEqual([r.narrow, r.widened, was - o.length], [1, 1, 1], 'one tile of scenery fewer'); const gone = make().filter(q => !o.some(p => p.x === q.x && p.y === q.y));
	assert.ok(Math.max(Math.abs(gone[0].x - 12), Math.abs(gone[0].y - 10)) === 1, 'beside the stack, so inside its ring');
	o = make(); r = go(o, { widen: false }); assert.strictEqual(o.length, was);
	o = [stack(12, 10), ...rocks([...line(9, [12]), ...line(11)])]; assert.strictEqual(go(o).narrow, 0, 'two tiles wide already');
	o = make().map(q => (q.type === 'mountain' ? hill(q.x, q.y, 'tall') : q)); assert.strictEqual(go(o, { river: () => true }).widened, 0, 'a river may end at any of them');
});

test('a creature over a chest becomes one whose picture leaves it free', () => {
	const m = stack(6, 6, 'bird'), o = [chest(5, 5), m]; assert.deepStrictEqual(run(o, { swap: (q, x, y, good) => { for (const a of ['bird', 'cat']) { const t = { ...q.template, animation: a }; if (good(t, x, y)) { q.template = t; return { mods: ['m'] }; } } return null; } }), [1, 1, 0, 0, 0, 0, 0]);
	assert.strictEqual(m.template.animation, 'cat'); assert.deepStrictEqual([o[0].x, o[0].y], [5, 5]);
});

test('a chest behind a hill goes to a free tile by the same stack', () => {
	const o = [chest(5, 5), hill(5, 6), stack(4, 5)]; assert.deepStrictEqual(run(o), [1, 0, 1, 0, 0, 0, 0]); assert.ok(Math.max(Math.abs(o[0].x - 4), Math.abs(o[0].y - 5)) === 1, 'in the ring of the stack that watched it'); assert.strictEqual(o[0].instanceName, `treasureChest_${o[0].x}_${o[0].y}_0`);
});

test('with no tile near by the hill is laid anew from a piece of the same ground that does not cover it', () => {
	const o = [chest(5, 5), hill(5, 6), hill(20, 20, 'thin')]; assert.deepStrictEqual(run(o, { walls: cage(5, 5, [[0, 1]]) }), [1, 0, 0, 1, 0, 0, 0]);
	const at = o.filter(q => q.x === 5 && q.y === 6); assert.deepStrictEqual(at.map(q => q.template.animation), ['thin'], 'the tile stays blocked'); assert.strictEqual(o.length, 3);
});

test('a cheap one under a building goes; a dear one takes the place of a cheap one in sight, behind stacks of three quarters of its own\'s worth', () => {
	const w = cage(5, 5, [[0, 1]]); let o = [chest(5, 5), house(5, 6)]; assert.deepStrictEqual(run(o, { walls: w }), [1, 0, 0, 0, 0, 1, 0]); assert.deepStrictEqual(o.map(q => q.type), ['creatureBank']);
	// the way to it is the house's own forecourt, where nothing is put down
	const r = relic(5, 5), k = chest(15, 15); o = [r, house(5, 6), k, chest(18, 18)]; assert.deepStrictEqual(run(o, { walls: cage(5, 5, [[0, 1], [1, 1]]) }), [1, 0, 0, 0, 1, 0, 0]); assert.deepStrictEqual([r.x, r.y], [15, 15]); assert.ok(!o.includes(k));
	// its own stack stands on the one side it has: a place without a stack is none for it
	const g = stack(5, 6, 'cat'), r2 = relic(5, 5), roof = { ...put('mine', 4, 6, 'bank', ['A']), template: { animation: 'wide', mask: ['A'], visitableFrom: ALL } }; ART.wide = [[0, 0], [1, -1]]; o = [r2, g, roof, chest(15, 15)]; const got = run(o, { walls: cage(5, 5, [[0, 1], [-1, 1]]) });
	// (it stayed hidden whole and was counted until December 31st; nothing a hero picks up may be invisible now, S957: it comes off, its stack still having the mine beside it)
	assert.deepStrictEqual([got[5], got[6], o.includes(r2)], [1, 0, false]);
});

// S829: two boxes behind a tower, each shutting the other in; every trade was refused and both stayed hidden
test('a dear one that shuts another in trades all the same: scenery takes its tile', () => {
	// the relic at (4,5) is reached past the stack's ring at (5,4) or over the hidden relic's tile (5,5)
	const r = relic(5, 5), other = relic(4, 5), k = chest(15, 15), w = cage(5, 5, [[-1, 0], [0, -1], [1, 0], [0, 1], [1, 1], [0, -2]]).filter(([x, y]) => !(x === 6 && y === 7));
	const make = () => [r, other, house(5, 6), stack(5, 3), k]; let o = [...make(), hill(20, 20, 'thin')]; assert.deepStrictEqual(run(o, { walls: w }), [1, 0, 0, 0, 1, 0, 0]);
	assert.deepStrictEqual([r.x, r.y, other.x, other.y], [15, 15, 4, 5]); assert.ok(!o.includes(k)); assert.deepStrictEqual(o.filter(q => q.x === 5 && q.y === 5).map(q => q.template.animation), ['thin'], 'the other one stays shut in');
	// with no piece of scenery of this ground on the map it comes off all the same: nine tenths covered is never left (S956)
	r.x = 5; r.y = 5; o = make(); assert.deepStrictEqual(run(o, { walls: w }), [1, 0, 0, 0, 0, 1, 0]); assert.ok(!o.includes(r));
});

test('a chest that shuts a relic in is not moved off: scenery takes its tile', () => {
	// the relic at (5,5) can be reached over the chest's tile (5,6) alone; the chest lies under the house's picture
	const r = relic(5, 5), o = [r, chest(5, 6), house(5, 7), hill(20, 20, 'thin')], w = cage(5, 5, [[0, 1], [0, 2], [1, 2], [-1, 2]]); const got = run(o, { walls: [...w, [4, 7], [6, 7]] });
	const open = o.some(q => q.x === 5 && q.y === 6); assert.ok(open, 'something still stands on the tile'); assert.strictEqual(got[2], 0);
});

test('a relic no stack watches changes places with a chest in the ring of a stack strong enough; not with one beside a weak stack', () => {
	const make = () => [relic(5, 5), chest(12, 12), stack(12, 13), chest(18, 18), stack(18, 19)], walls = [...cage(12, 12, [[0, 1]]), ...cage(18, 18, [[0, 1]])], shut = new Set(walls.map(String)), go = (o, W1) => showLoot(o, { W, H, NL: 1, C, pics, roots: ['x'], ground: (l, c) => !shut.has(`${c % W},${(c / W) | 0}`), road: () => false, code: () => 'gr', zone: () => 0, need: () => 100, worth: m => (m.x === 12 ? W1 : 200) });
	let o = make(), r = go(o, 300); assert.deepStrictEqual([r.bare, r.watched, o[0].x, o[0].y, o[1].x, o[1].y], [1, 1, 12, 12, 5, 5]); o = make(); r = go(o, 50); assert.deepStrictEqual([o[0].x, o[0].y], [18, 18], 'past the weak one'); o = make().slice(0, 1); assert.strictEqual(go(o, 1).watched, 0);
});

// S829: the scenery that was to stand in a cheap piece's tile was refused, for it hid the very piece it replaced
test('scenery that fills the tile of a piece that goes may stand over that piece', () => {
	// the relic at (5,5) is reached over the chest's tile alone, and the tile beyond is the house's
	const r = relic(5, 5), c = chest(5, 6), o = [r, c, put('creatureBank', 5, 7, 'awning', ['A']), hill(20, 20, 'thin')], w = [...cage(5, 5, [[0, 1], [0, 2], [1, 2], [-1, 2]]), [4, 7], [6, 7]]; const got = run(o, { walls: w });
	assert.deepStrictEqual(got, [1, 0, 0, 0, 0, 1, 0]); assert.ok(o.includes(r) && o.some(q => q.type === 'mountain' && q.x === 5 && q.y === 6), 'and the relic stays shut in');
});

// S829: a random pile stood behind the towers of a player's castle, which the map file writes as a town three rows high
test('a chest behind a castle as it is drawn comes forward where the template asks for it', () => {
	const make = () => [chest(5, 5), put('randomTown', 6, 9, 'thin', ['BAB'])], go = townCover => { const o = make(), r = showLoot(o, { W, H, NL: 1, C, pics, roots: ['x'], ground: () => true, road: () => false, code: () => 'gr', zone: () => 0, townCover }); return [r.seen, r.moved, o[0].x, o[0].y]; };
	assert.deepStrictEqual(go(null), [0, 0, 5, 5]); const tall = (x, y) => { const m = new Map(); for (let a = -2; a <= 0; a++) for (let b = -5; b <= 0; b++) m.set(`${x + a},${y + b}`, FULL); return m; };
	const [seen, moved, x, y] = go(tall); assert.deepStrictEqual([seen, moved], [1, 1]); assert.ok(!(x >= 4 && x <= 6 && y >= 4 && y <= 9), `${x},${y}`);
});
