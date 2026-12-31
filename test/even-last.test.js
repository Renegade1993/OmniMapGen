/** even-last.test.js - the starts of a free layout find about as much without a fight on the finished map (biome/evenlast.js; S906, S681). On drawn ground, no map is made. */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { evenLast, EVEN } = require('../src/biome/evenlast'), { freeTake } = require('../src/biome/freetake');
const W = 80, H = 24, dry = c => (c / W | 0) > 0 && (c / W | 0) < H - 1 && c % W !== 40, thing = (type, x, y, subtype = type) => ({ type, subtype, l: 0, x, y, template: { animation: type, mask: ['VA'], visitableFrom: ['+++', '+-+', '+++'] } });
const gates = [[6, 10], [72, 10]], write = (o, kind, edge) => { [o.type, o.subtype] = kind === 'chest' ? ['treasureChest', 'treasureChest'] : kind === 'pile' ? (edge ? ['resource', 'gold'] : ['randomResource', 'randomResource']) : ['resource', kind]; };
const line = (type, x, n, y, subtype) => Array.from({ length: n }, (_, i) => thing(type, x + 2 * i, y, subtype)), take = objects => freeTake({ W, H, objects, gates, dry }).map(t => [t.value, t.steps[30].value]);
const run = objects => evenLast({ W, H, levels: [{ objects, gates, dry }], write });

test('a start of piles beside one of chests: both come near the middle, and nothing moves, comes or goes', () => {
	const objects = [...line('randomResource', 4, 14, 16), ...line('treasureChest', 46, 14, 16), thing('treasureChest', 70, 20), thing('monster', 70, 21)], was = objects.map(o => [o.x, o.y]), sum = take(objects).reduce((s, t) => s + t[0], 0);
	const r = run(objects), now = take(objects); assert.ok(r.before[0] < 0.55); for (const m of [0, 1]) assert.ok(Math.min(...now.map(t => t[m])) >= EVEN * Math.max(...now.map(t => t[m])), JSON.stringify(now));
	assert.deepStrictEqual(objects.map(o => [o.x, o.y]), was); assert.deepStrictEqual(r.starts.map(s => [s[1], s[3]]), now); assert.ok(Math.abs(now.reduce((s, t) => s + t[0], 0) / sum - 1) < 0.12);
	assert.strictEqual(objects[28].type, 'treasureChest', 'what a stack holds stays as it is');
});

test('even starts keep every piece; a kind the map has not got is not written; a mod\'s own pile stays; one start alone is left', () => {
	const even = [...line('randomResource', 4, 6, 16), ...line('randomResource', 50, 6, 16)]; assert.deepStrictEqual([run(even).up, run(even).down], [0, 0]);
	const bare = [...line('randomResource', 4, 4, 16), ...line('randomResource', 46, 14, 16)]; run(bare); assert.ok(bare.every(o => o.type === 'randomResource'), 'no chest and no wood on this map');
	const mod = [...line('resource', 4, 6, 16, 'some.mod:oil'), ...line('treasureChest', 46, 12, 16), thing('randomResource', 10, 19)]; run(mod); assert.ok(mod.slice(0, 6).every(o => o.subtype === 'some.mod:oil'));
	assert.strictEqual(evenLast({ W, H, levels: [{ objects: even, gates: [gates[0]], dry }], write }), null);
});

test('starts on two levels are counted together', () => {
	const up = line('randomResource', 4, 12, 16), down = line('treasureChest', 4, 12, 16), levels = [{ objects: up, gates: [gates[0]], dry }, { objects: down, gates: [gates[0]], dry }], r = evenLast({ W, H, levels, write }); assert.ok(r.before[0] < 0.55 && r.after[0] >= EVEN && r.after[1] >= EVEN);
});

test('the plan\'s last loot step prices as the count does: a start with two open artifacts gets loose pieces like the other one', () => {
	const { moreFree } = require('../src/biome/stacksown'), wall = Array.from({ length: H }, (_, y) => ({ type: 'rock', subtype: 'object', l: 0, x: 30, y, template: { animation: 'r', mask: ['B'] } }));
	const far = line('randomResource', 32, 4, 4).concat(line('treasureChest', 32, 4, 18)), closed = Array.from({ length: H }, (_, y) => ({ type: 'rock', subtype: 'object', l: 0, x: 42, y, template: { animation: 'r', mask: ['B'] } }));
	const objects = [...wall, ...closed, ...far, thing('randomArtifactTreasure', 14, 16), thing('randomArtifactTreasure', 18, 16), ...line('treasureChest', 60, 5, 16)], was = take(objects); assert.deepStrictEqual(was.map(t => t[0]), [0, 7500]);
	const r = moreFree({ W, H, objects, gates, dry: c => dry(c) || c % W === 40, free: 8000, rng: () => 0.5, move: (o, a, b) => { o.x += a; o.y += b; } }); assert.strictEqual(r.takes[0][0], 0); assert.ok(r.moved >= 3 && take(objects)[0][0] >= 4500, JSON.stringify([r, take(objects)]));
});
