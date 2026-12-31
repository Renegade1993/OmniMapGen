'use strict';
// S957: the rules a late pass can leave broken, mended on the finished objects (biome/lastrules.js).
const { test } = require('node:test');
const assert = require('node:assert');
const { lastRules } = require('../src/biome/lastrules');

const W = 20, H = 20;
const one = (type, x, y, extra = {}) => ({ type, subtype: type, x, y, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, ...extra });
const run = (objects, extra = {}) => lastRules({ W, H, objects, li: 0, ground: () => true, road: () => false, wet: () => false, zone: () => 0, start: () => false,
	level: o => Number((/Level(\d)/.exec(o.type) || [])[1] || 0), scenery: o => o.type === 'rocks', lower: o => { o.type = 'randomMonsterLevel4'; }, ...extra });

test('a windmill over the left edge moves in; rubble wholly in the water goes; a great prison in a start\'s land loses its levels', () => {
	const mill = { type: 'windmill', subtype: 'windmill', x: 1, y: 8, l: 0, template: { mask: ['VVA'] } };
	const rubble = { type: 'rocks', subtype: 'object', x: 10, y: 10, l: 0, template: { mask: ['B'], animation: 'AVLr1' } };
	const prison = one('prison', 15, 15, { options: { experience: 500000 } });
	const objects = [mill, rubble, prison];
	const out = run(objects, { wet: c => c === 10 * W + 10, start: () => true });
	assert.deepStrictEqual([mill.x, mill.y], [2, 8]);
	assert.ok(!objects.includes(rubble));
	assert.strictEqual(prison.options.experience, 40000);
	assert.deepStrictEqual([out.edge, out.water, out.prison], [1, 1, 1]);
});

// the Reviewer, finding 20: the pass runs after the roads are drawn
test('a building over the edge with a road at its door is left where it is, moved or not', () => {
	const mill = { type: 'sawmill', subtype: 'sawmill', x: 1, y: 8, l: 0, template: { mask: ['VVA'] } };
	const stuck = { type: 'windmill', subtype: 'windmill', x: 1, y: 14, l: 0, template: { mask: ['VVA'] } };
	const objects = [mill, stuck];
	const out = run(objects, { road: c => c === 9 * W || c === 15 * W + 1 });
	assert.deepStrictEqual([mill.x, mill.y, stuck.x, out.edge], [1, 8, 1, 0]);
	assert.ok(objects.includes(stuck));
});

test('a dear piece a flyer comes to with no fight gets a stack off the roads; one walled in does not', () => {
	const like = one('randomMonsterLevel2', 2, 2), art = one('randomArtifactMajor', 10, 10), walled = one('randomArtifactMajor', 16, 4);
	const wall = [];
	for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (a || b) wall.push({ type: 'mountain', subtype: 'object', x: 16 + a, y: 4 + b, l: 0, template: { mask: ['B'] } });
	const objects = [like, art, walled, ...wall];
	const out = run(objects, { road: c => ((c / W) | 0) === 13 });
	assert.strictEqual(out.guard, 1);
	const made = objects[objects.length - 1];
	assert.match(made.type, /^randomMonsterLevel4$/);
	assert.ok(Math.max(Math.abs(made.x - 10), Math.abs(made.y - 10)) === 1, 'beside the artifact');
});

test('a start\'s way to its sawmill passes no stack of level 5: the one on it comes down', () => {
	const town = one('town', 2, 2, { options: { owner: 'red' } }), mill = one('mine', 8, 2, { subtype: 'sawmill' }), strong = one('randomMonsterLevel6', 5, 2);
	const wall = [];
	for (let x = 0; x < W; x++) for (const y of [0, 5]) wall.push({ type: 'mountain', subtype: 'object', x, y, l: 0, template: { mask: ['B'] } });
	const objects = [town, mill, strong, ...wall];
	for (let y = 1; y <= 4; y++) if (y !== 2) objects.push({ type: 'mountain', subtype: 'object', x: 5, y, l: 0, template: { mask: ['B'] } });
	const out = run(objects);
	assert.strictEqual(out.start, 1);
	assert.strictEqual(strong.type, 'randomMonsterLevel4');
});
