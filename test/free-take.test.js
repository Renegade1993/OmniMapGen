/** free-take.test.js - what a start takes without a fight is counted and priced in one place (biome/freetake.js; S829, S881). On drawn ground, no map is made. */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { freeTake, valueOf } = require('../src/biome/freetake');
const W = 60, H = 20, dry = c => (c / W | 0) > 0 && (c / W | 0) < H - 1, thing = (type, x, y, subtype = '') => ({ type, subtype, l: 0, x, y, template: { animation: type, mask: ['VA'], visitableFrom: ['+++', '+-+', '+++'] } });
const mine = (x, y, subtype) => ({ type: 'mine', subtype, l: 0, x, y, template: { animation: 'm', mask: ['VBB', 'BAB'], visitableFrom: ['---', '---', '+++'] } }), wall = x => Array.from({ length: H }, (_, y) => ({ type: 'rock', subtype: 'object', l: 0, x, y, template: { animation: 'r', mask: ['B'] } }));

test('free pieces by kind, by price and by steps; what a stack holds is no part of it, the own sawmill has no share in the sum', () => {
	const gate = [5, 8], objects = [thing('treasureChest', 9, 9), thing('resource', 24, 9, 'gold'), thing('randomResource', 38, 9), mine(12, 5, 'sawmill'), mine(21, 5, 'core:goldMine'), ...wall(44), thing('treasureChest', 50, 9), thing('treasureChest', 30, 15), thing('monster', 31, 15), thing('randomArtifactMajor', 7, 12)];
	const [r] = freeTake({ W, H, objects, gates: [gate], dry }); assert.strictEqual(r.value, 1500 + 750 + 750 + 5000); assert.deepStrictEqual(r.kinds.chest, { free: 1, held: 0, value: 1500 }); assert.strictEqual(r.kinds['own mine'].free, 1); assert.strictEqual(r.kinds.dear.free, 1); assert.strictEqual(r.stacks, 0);
	assert.deepStrictEqual([12, 20, 30].map(k => r.steps[k].value), [1500, 1500 + 750 + 5000, 1500 + 750 + 5000]); assert.ok(r.steps[12].walk < r.steps[20].walk && r.steps[30].walk < r.walk);
	// a wider look counts the chest beside the stack as held
	assert.strictEqual(freeTake({ W, H, objects, gates: [gate], dry, reach: 30 })[0].kinds.chest.held, 1);
	assert.deepStrictEqual([valueOf({ type: 'mine', subtype: 'some.mod:oil' }), valueOf({ type: 'resource', subtype: 'some.mod:oil' }), valueOf({ type: 'pandoraBox' })], [2500, 500, 0]);
});

test('a mine whose door lies in a stack\'s ring is held, though the tile before the door is not (S881)', () => {
	const at = more => freeTake({ W, H, objects: [mine(12, 5, 'core:goldMine'), ...more], gates: [[5, 8]], dry })[0];
	assert.deepStrictEqual([at([]).value, at([]).kinds['gold mine'].free], [5000, 1]); const r = at([thing('monster', 12, 4)]); assert.deepStrictEqual([r.value, r.kinds['gold mine'].free, r.kinds['gold mine'].held], [0, 0, 1]);
});
