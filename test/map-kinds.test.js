/**
 * map-kinds.test.js (S752, 2026-12-25)
 *
 * A planned map has some kinds of building and of small scenery and lacks others, as one original does (src/biome/mapkinds.js, kinds.json): over many seeds each kind is there on the originals' share of the maps, all together come to
 * their number, and what the map lacks is turned into what it has. No map is made.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { buildingKinds, meanOf, sceneryFactor } = require('../src/biome/mapkinds');
const { towardShares } = require('../src/biome/niches');
const { makersSets, taste } = require('../src/biome/artpass');
const TABLE = require('../src/biome/kinds.json');
const rngOf = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

test('a map has the kinds of building of the one original it follows, as many of each, and all maps together about what the originals have', () => {
	const OWN = require('../src/biome/ownkinds.json'), { drawCharacter } = require('../src/biome/bodies'), rows = require('../src/biome/characters.json').rows.length, sums = [], n = 1500; assert.strictEqual(OWN.buildings.length, rows); assert.strictEqual(OWN.scenery.length, rows);
	for (let s = 1; s <= n; s++) { const k = buildingKinds(640810000 + s), own = OWN.buildings[drawCharacter(640810000 + s).row]; sums.push(Object.values(k).reduce((a, b) => a + b, 0)); for (const t in k) assert.strictEqual(k[t], own[t] || 0); assert.deepStrictEqual(Object.keys(k), Object.keys(TABLE.buildings)); }
	const mean = sums.reduce((a, b) => a + b, 0) / n, all = meanOf(Object.keys(TABLE.buildings)); assert.ok(Math.abs(mean / all - 1) < 0.25, `${mean.toFixed(1)} to 1,000 tiles, the table's ${all.toFixed(1)}`);
	sums.sort((a, b) => a - b); assert.ok(sums[(0.9 * n) | 0] > 1.25 * sums[(0.1 * n) | 0], 'the maps differ'); assert.deepStrictEqual(buildingKinds(7), buildingKinds(7), 'a seed has its kinds, the same every time');
});

test('what the map lacks becomes what it has, a mod\'s building stays', () => {
	const kinds = { magicWell: 1.5, windmill: 1.2, tavern: 0, idolOfFortune: 0 }, list = ['tavern', 'tavern', 'idolOfFortune', 'magicWell', 'windmill', 'some-mod:thing'].map((type, i) => ({ type, key: type, i }));
	towardShares(list, rngOf(5), () => true, () => {}, 72 * 72, kinds); const left = list.filter(b => kinds[b.type] === 0).length; assert.ok(left <= 0, list.map(b => b.type).join(', ')); assert.strictEqual(list.filter(b => b.type === 'some-mod:thing').length, 1);
});

test('small scenery the map does not have is in none of its sets, and every kind keeps at least one', () => {
	let without = 0; for (let draw = 1; draw <= 60; draw++) for (const g of ['gr', 'dt', 'sn', 'lv']) {
		const by = makersSets(g, { draw: draw * 7919, pictures: 38 }), all = makersSets(g); assert.deepStrictEqual(Object.keys(by).sort(), Object.keys(all).sort(), `${g}, ${draw}: a kind of scenery is gone`);
		for (const [k, sets] of Object.entries(by)) { const lacks = sets.filter(l => sceneryFactor(draw * 7919, g, l[0].type) === 0); if (lacks.length) assert.strictEqual(lacks.length, sets.length, `${g}, ${draw}, ${k}: only where the whole kind is of types the map lacks`); }
		if (g === 'gr' && !by.dead.concat(by.plant).some(l => l[0].type.startsWith('mandrake'))) without++;
	}
	assert.ok(without >= 12 && without <= 36, `${without} of 60 maps have no mandrake on grass, the originals 38 in 100`);
	assert.strictEqual(sceneryFactor(3, 'gr', 'mountain'), 1, 'what every original has is on every map'); assert.strictEqual(sceneryFactor(3, 'xx', 'stump'), 1, 'a mod\'s ground');
});
