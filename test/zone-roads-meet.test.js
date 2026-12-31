/**
 * zone-roads-meet.test.js - the roads that lead out of a zone meet inside it (S277; the player, 2026-11-16: "path out routing completely failed, and that player has an extremely unfair disadvantage"). Coldshadow 200 two
 * levels, seed 2, zones 5 and 6: a hero passed the corners beside a few pieces of scenery in cave zone 19, a road could not, and two starts had no road to the hub. zoneroads.js alone, on small grids drawn below;
 * no map is generated. Letters: # cave rock, . floor, = road, s scenery, M a stack, C a chest, a and b the floor of the zones left and right, G a gate.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { joinZoneNetworks } = require('../src/biome/zoneroads');

const one = (type, x, y, extra = {}) => ({ type, x, y, l: 0, instanceName: `${type}_${x}_${y}`, template: { mask: ['B'] }, ...extra });
const seen = (type, x, y, extra = {}) => one(type, x, y, { template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, ...extra });
const ALL = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const d = {
	blockingCells: (t, x, y) => (t.mask[0] === 'B' || t.mask[0] === 'A' ? [[x, y]] : []), visitableCells: (t, x, y) => (t.mask[0] === 'A' ? [[x, y]] : []), allowedDirs: () => ALL, isDecor: o => o.type === 'rocks', blocked: null,
	clearScenery: (pl, l, W, H, blocked, { gone }) => { pl.objects = pl.objects.filter(o => !gone.has(o)); }
};

// zone 0 is a, zone 1 the middle, zone 2 b
function plan(rows, more = []) {
	const H = rows.length, W = rows[0].length, zone = new Int32Array(W * H).fill(1), openMask = new Uint8Array(W * H), roadCells = new Set(), objects = [...more];
	rows.forEach((r, y) => [...r].forEach((k, x) => {
		const c = y * W + x; if (k !== '#') openMask[c] = 1;
		if (x < 3) zone[c] = 0; else if (x >= W - 3) zone[c] = 2;
		if (k === '=') roadCells.add(c); if (k === 's') objects.push(one('rocks', x, y)); if (k === 'M') objects.push(seen('monster', x, y)); if (k === 'C') objects.push(seen('treasureChest', x, y)); if (k === 'G') objects.push(seen('subterraneanGate', x, y));
	}));
	return { W, H, pl: { zone, roadCells, objects, openMask, p: {} } };
}
const run = (rows, more) => { const { W, H, pl } = plan(rows, more), out = joinZoneNetworks([pl], W, H, 0, d); return { out, pl, W, left: pl.objects.filter(o => o.type === 'rocks').length }; };
const oneNet = (pl, W) => { const R = pl.roadCells, q = [[...R][0]], got = new Set(q); for (let h = 0; h < q.length; h++) for (const n of [q[h] - 1, q[h] + 1, q[h] - W, q[h] + W]) if (R.has(n) && !got.has(n)) { got.add(n); q.push(n); } return got.size === R.size; };

// the corner: a hero steps from (8,2) to (9,3), a road cannot
const CORNER = [
	'##################',
	'##################',
	'..======.s####....',
	'########s.========',
	'##################'
];

test('seed 2\'s corner: scenery on both sides of a diagonal step, a road on each side; one piece goes and the roads meet', () => {
	const { out, pl, W, left } = run(CORNER);
	assert.strictEqual(out.joined, 1, JSON.stringify(out));
	assert.strictEqual(out.cleared, 1);
	assert.strictEqual(left, 1, 'the other piece stays');
	assert.ok(oneNet(pl, W), 'one road, four ways');
});

test('cave rock stays: a corner between rock only is named and left', () => {
	const { out, left } = run(CORNER.map(r => r.replace(/s/g, '#')));
	assert.strictEqual(out.joined, 0); assert.strictEqual(out.tiles, 0); assert.strictEqual(left, 0);
	assert.match(out.left.join(), /zone 1: no way for a road/);
});

test('no hero walks between them: nothing is cleared', () => {
	const { out, left } = run(['##################', '...====s######....', '##################', '....######s====...', '##################']);
	assert.strictEqual(out.joined, 0); assert.strictEqual(out.cleared, 0); assert.strictEqual(left, 2);
});

test('a piece on the line between two zones stays, though a road would need it', () => {
	// floor above the upper piece and below the lower one; as the zone's own ground a piece goes, as another zone's both stay
	const rows = CORNER.map((r, y) => (y === 1 ? r.slice(0, 9) + '.' + r.slice(10) : y === 4 ? r.slice(0, 8) + '.' + r.slice(9) : r));
	const go = other => { const { W, H, pl } = plan(rows); if (other) { pl.zone[1 * W + 9] = 0; pl.zone[4 * W + 8] = 0; } return joinZoneNetworks([pl], W, H, 0, d); };
	assert.strictEqual(go(false).cleared, 1);
	const out = go(true);
	assert.strictEqual(out.cleared, 0, JSON.stringify(out)); assert.strictEqual(out.joined, 0); assert.match(out.left.join(), /zone 1: no way for a road/);
});

test('a piece that closes the way in to a guarded chest stays; the road takes the other one', () => {
	// the chest at (9,2) can be entered from the tile of the piece at (8,3) alone, outside the stack's ring
	const { out, pl, W } = run([
		'##################',
		'#########M########',
		'#########C########',
		'..=====.s####.....',
		'#######s.=========',
		'##################'
	]);
	assert.strictEqual(out.joined, 1, JSON.stringify(out));
	assert.deepStrictEqual(pl.objects.filter(o => o.type === 'rocks').map(o => [o.x, o.y]), [[8, 3]]);
	assert.ok(oneNet(pl, W));
});

test('networks that meet by way of a pair of gates are left alone', () => {
	const { W, H, pl } = plan(CORNER, [seen('subterraneanGate', 4, 3)]), up = plan(CORNER.map(r => r.replace(/s/g, '#')));
	pl.openMask[3 * W + 4] = 1; up.pl.objects.push({ ...seen('subterraneanGate', 4, 3), l: 1 });
	up.pl.roadCells = new Set([...Array(12)].map((_, i) => 3 * W + 4 + i)); up.pl.objects.push({ ...seen('monolithTwoWay', 14, 3, { subtype: 'a' }), l: 1 }); pl.objects.push(seen('monolithTwoWay', 14, 2, { subtype: 'a' }));
	const out = joinZoneNetworks([pl, up.pl], W, H, 0, d);
	assert.strictEqual(out.joined, 0, JSON.stringify(out)); assert.strictEqual(out.cleared, 0);
});
test('the road between two networks goes round the tiles under a portal\'s picture, and over them only where there is no other way (S754P, S449)', () => {
	const rows = ['##################', '..====.....=======', '#####......#######', '#####......#######', '##################'], go = off => { const { W, H, pl } = plan(rows), out = joinZoneNetworks([pl], W, H, 0, { ...d, off: new Set(off.map(([x, y]) => y * W + x)) }); return { out, pl, W }; };
	const free = go([[8, 1], [8, 2]]); assert.strictEqual(free.out.joined, 1); assert.ok(oneNet(free.pl, free.W)); assert.ok(!free.pl.roadCells.has(1 * free.W + 8) && !free.pl.roadCells.has(2 * free.W + 8));
	const none = go([[8, 1], [8, 2], [8, 3]]); assert.strictEqual(none.out.joined, 1); assert.ok(none.pl.roadCells.has(1 * none.W + 8));
});
