/**
 * mods-used.test.js - a map file names every mod whose content lies on the map (S393, 2026-12-22: a hut's artifact of a mod and HotA's cannon yard were not named). modsUsed.js on a small index.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { ownersOf, unnamed } = require('../src/main/modsUsed');
const index = {
	objects: new Map([['core:mill.windmill', { type: 'mill', subtype: 'windmill', templates: [{ scope: 'core', raw: { animation: 'AVXwmill.def' } }, { scope: 'sands', raw: { animation: 'sands/mill.def' } }] }],
		['yard:shop.cannonYard', { type: 'shop', subtype: 'cannonYard', templates: [{ scope: 'yard', raw: { animation: 'AVXshop.def' } }] }],
		['a:hut.hut', { type: 'hut', subtype: 'hut', templates: [] }], ['b:hut.hut', { type: 'hut', subtype: 'hut', templates: [] }]]),
	creatures: new Map([['core:imp', {}], ['beasts:drake', {}]]), factions: new Map([['core:castle', {}], ['cove:cove', {}]]),
};
const o = (type, subtype, animation, options) => ({ type, subtype, x: 1, y: 2, l: 0, template: { animation }, ...(options ? { options } : {}) });
const mods = (named, ...objects) => unnamed(ownersOf(index, new Map([['avxshop', new Set()]])), new Set(named), objects).flatMap(r => r.mods);

test('content of a mod the file leaves out is found: object, creature, town, artifact, asked artifact, picture', () => {
	assert.deepStrictEqual(mods([], o('shop', 'cannonYard', 'AVXshop')), ['yard']);
	assert.deepStrictEqual(mods([], o('monster', 'drake', 'x')), ['beasts']); assert.deepStrictEqual(mods([], o('town', 'cove', 'x')), ['cove']);
	assert.deepStrictEqual(mods([], o('artifact', 'rings:ring', 'x')), ['rings']); assert.deepStrictEqual(mods([], o('mill', 'windmill', 'sands/mill')), ['sands']);
	assert.deepStrictEqual(mods(['a'], o('hut', 'hut', 'x', { quest: { limiter: { artifacts: ['rings:ring', 'core:clover'] } } })), ['rings']);
});
test('what is named, is the game\'s own or has one named owner among several is left alone', () => {
	assert.deepStrictEqual(mods(['yard', 'beasts', 'cove', 'rings', 'sands'], o('shop', 'cannonYard', 'AVXshop'), o('monster', 'drake', 'x'), o('town', 'cove', 'x'), o('artifact', 'rings:ring', 'x'), o('mill', 'windmill', 'sands/mill')), []);
	assert.deepStrictEqual(mods([], o('mill', 'windmill', 'AVXwmill'), o('monster', 'imp', 'x'), o('town', 'castle', 'x'), o('artifact', 'clover', 'x'), o('randomTown', 'object', 'x')), []);
	assert.deepStrictEqual(mods(['b'], o('hut', 'hut', 'x')), []);
});
