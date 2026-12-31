// The last word on pictures (S671, rulecheck R130; biome/terrainArt.js groundArt): a mod's ground takes the mod's own picture for it, a pickup moved onto another of the game's grounds takes one made
// for it, and no picture changes what is blocked or covers another thing. No map is made here.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { groundArt } = require('../src/biome/terrainArt');

const at = (type, x, y, animation, mask = ['A']) => ({ type, subtype: type, l: 0, x, y, template: { animation, editorAnimation: '', mask } });
const own = (o, g) => (o.type === 'wagon' && g === 'dl' ? [{ animation: 'deadland/wagon', mask: ['VV', 'BA'], visitableFrom: undefined }] : []);

test('a mod ground takes the mod\'s picture, a snow campfire moved onto sand takes another', () => {
	const wagon = at('wagon', 5, 5, 'avtwagn0', ['VV', 'BA']), fire = at('campfire', 9, 9, 'avxcfsn0'), kept = at('campfire', 2, 2, 'avxcfsn0');
	const ground = o => (o === wagon ? 'dl' : o === fire ? 'sa' : 'sn');
	assert.strictEqual(groundArt([wagon, fire, kept], ground, own, () => 0.5), 2);
	assert.strictEqual(wagon.template.animation, 'deadland/wagon');
	assert.notStrictEqual(fire.template.animation, 'avxcfsn0');
	assert.strictEqual(kept.template.animation, 'avxcfsn0', 'on its own ground a picture stays');
});

test('a picture with other blocked cells, or one that would cover another thing, is not taken', () => {
	const wide = () => [{ animation: 'deadland/big', mask: ['VVV', 'BBA'] }];
	const wagon = at('wagon', 5, 5, 'avtwagn0', ['VV', 'BA']);
	assert.strictEqual(groundArt([wagon], () => 'dl', wide, () => 0.5), 0);
	const drawnOver = () => [{ animation: 'deadland/tall', mask: ['VV', 'VV', 'BA'] }];
	const pile = at('resource', 5, 3, 'avtwood0');
	assert.strictEqual(groundArt([wagon, pile], o => (o === wagon ? 'dl' : 'gr'), drawnOver, () => 0.5), 0, 'the pile two rows up would be covered');
	assert.strictEqual(groundArt([wagon], () => 'dl', drawnOver, () => 0.5), 1, 'with nothing there it is taken');
});
