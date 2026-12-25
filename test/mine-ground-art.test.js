// S059 (K 2026-11-02: "incorrect resource generation in my biome ... needs a systemic fix"): a mine on a mod's ground takes an art the
// game's data names for that ground, the most specific first, and the map's header can name its mod. Core ground and a map without mods
// keep the old art.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const economy = require('../src/biome/economy');

const mine = (subtype, templates) => ({ type: 'mine', subtype, templates });
const tpl = (scope, animation, allowedTerrains) => ({ scope, allowedTerrains, raw: { animation, mask: ['VVV', 'BAB'], visitableFrom: ['---', '+++', '+++'] } });
const assetIndex = {
	terrains: new Map([
		['sa', { name: 'core:sand', moveCost: 100 }],
		['qq', { name: 'some-mod:quartz', moveCost: 100 }],
		['qr', { name: 'some-mod:quartzRock', moveCost: -1 }],
	]),
	objects: new Map([
		['core:mine.sawmill', mine('sawmill', [
			tpl('core', 'AVMswds0', ['sand']),
			tpl('some-mod', 'some/sawmill-any', ['quartz', 'sand']),
			tpl('some-mod', 'some/sawmill-quartz', ['some-mod:quartz']),
		])],
		['other-mod:mine.sawmill', mine('sawmill', [tpl('other-mod', 'other/sawmill', ['quartz'])])],
	]),
};
const set = () => { if (economy.setModMineArt) economy.setModMineArt(assetIndex, 7); };
const clear = () => { if (economy.setModMineArt) economy.setModMineArt(null); };

test('a mine on a mod ground takes the most specific art the data names for that ground', () => {
	set();
	try {
		assert.strictEqual(economy.mineTemplate('sawmill', 'qq').animation, 'some/sawmill-quartz');
		assert.strictEqual(economy.mineArtMod('some/sawmill-quartz'), 'some-mod');
		assert.ok(economy.mineFitsGround('sawmill', 'qq', 'some/sawmill-quartz.def'));
	} finally { clear(); }
});

test('core ground, a ground the data names no art for, and a map without mods keep the old art', () => {
	const sand = economy.mineTemplate('sawmill', 'sa').animation;
	const other = economy.mineTemplate('orePit', 'qq').animation;
	set();
	try {
		assert.strictEqual(economy.mineTemplate('sawmill', 'sa').animation, sand);
		assert.strictEqual(economy.mineTemplate('orePit', 'qq').animation, other);
	} finally { clear(); }
	assert.strictEqual(economy.mineTemplate('sawmill', 'qq').animation, economy.mineTemplate('sawmill', 'zz').animation);
});
