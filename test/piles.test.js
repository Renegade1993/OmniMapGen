/**
 * piles.test.js - the engine's treasure piles as src/rmg/piles.js builds
 * them, rule by rule from VCMI's TreasurePlacer.cpp: the pool a zone draws
 * from (addAllPossibleObjects, ObjectDistributor for map limits), and
 * prepareTreasurePile (a desired value in the band, objects worth a quarter of
 * what is left up to all of it, at most one object not visited from the top,
 * each object's zone limit spent as piles take it).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const piles = require('../src/rmg/piles');

let seed = 7;
const rng = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };

// a small index: a chest, a resource, a bank (large), a water-only object, a static one, a map-limited one
const tpl = (visit, terrains) => ({ raw: { animation: 'x', mask: ['VA'], visitableFrom: visit }, allowedTerrains: terrains });
const objects = new Map([
	['core:treasureChest.treasureChest', { type: 'treasureChest', rmg: { value: 1500, rarity: 1000 } }],
	['core:resource.gold', { type: 'resource', rmg: { value: 750, rarity: 300 } }],
	['core:creatureBank.cyclopsStockpile', { type: 'creatureBank', rmg: { value: 3000, rarity: 100 } }],
	['core:flotsam.flotsam', { type: 'flotsam', rmg: { value: 750, rarity: 100 } }],
	['mod:lake.lake', { type: 'lake', handler: 'static', rmg: { value: 100, rarity: 100 }, templates: [tpl(['+++', '+-+', '+++'])] }],
	['mod:shrine.shrine', { type: 'shrine', rmg: { value: 2000, rarity: 100, zoneLimit: 1 }, templates: [tpl(['---', '+-+', '+++'])] }],
	['mod:relic.relic', { type: 'relic', rmg: { value: 900, rarity: 50, mapLimit: 2 }, templates: [tpl(['+++', '+-+', '+++'])] }],
	['core:prison.prison', { type: 'prison', rmg: { value: 5000, rarity: 30 } }],
]);

test('the common pool: rmg objects only, static ones and their own pools out, large and water marked', () => {
	const common = piles.commonPool(objects, true);
	const keys = common.map(e => e.key);
	assert.ok(!keys.includes('mod:lake.lake'), 'static objects are never treasure');
	assert.ok(!keys.includes('core:prison.prison'), 'prisons come from their own pool');
	const by = k => common.find(e => e.key === k);
	assert.strictEqual(by('core:treasureChest.treasureChest').large, false, 'H3 chests are visited from the top (class 5)');
	assert.strictEqual(by('core:creatureBank.cyclopsStockpile').large, true, 'a bank is visited from below');
	assert.strictEqual(by('core:flotsam.flotsam').water, 'only');
	assert.strictEqual(by('mod:shrine.shrine').large, true, 'a mod object follows its own templates');
	assert.ok(!piles.commonPool(objects, false).some(e => e.key.startsWith('mod:')), 'a map without mods takes core only');
});

test('a zone\'s pool: dearer than its richest band out, land zones without water objects, limits carried', () => {
	const common = piles.commonPool(objects, true);
	const pool = piles.zonePool(common, { maxValue: 2500, totalZones: 1, mapZones: 1 }, rng);
	const keys = pool.map(e => e.key);
	assert.ok(!keys.includes('core:creatureBank.cyclopsStockpile'), 'worth more than the zone\'s richest band');
	assert.ok(!keys.includes('core:flotsam.flotsam'), 'water-only on land');
	assert.strictEqual(pool.find(e => e.key === 'mod:shrine.shrine').left, 1, 'zone limit');
	assert.strictEqual(pool.find(e => e.key === 'mod:relic.relic').left, 2, 'a map limit over one zone: all of it');
	for (let i = 1; i < pool.length; i++) assert.ok(pool[i - 1].value <= pool[i].value, 'sorted by value, as the engine sorts');
	assert.ok(pool.some(e => e.key === 'spellScroll' && e.value === 500), 'scrolls from randomMap.json');
	assert.ok(!piles.zonePool(common, { maxValue: 2500, water: true }, rng).some(e => e.key === 'spellScroll'), 'no scrolls in water zones');
});

test('a pile: never more than the value drawn, over the band\'s minimum when the pool allows, one large object at most', () => {
	const common = piles.commonPool(objects, true);
	for (let i = 0; i < 400; i++) {
		const pool = piles.zonePool(common, { maxValue: 6000, totalZones: 1 }, rng);
		const band = { min: 3000, max: 6000 };
		const p = piles.preparePile(pool, band, rng);
		assert.ok(p.desired >= 3000 && p.desired <= 6000);
		assert.strictEqual(p.value, p.objects.reduce((a, o) => a + o.value, 0));
		assert.ok(p.value <= p.desired, `pile ${p.value} over its desired ${p.desired}`);
		assert.ok(p.objects.filter(o => o.large).length <= 1, 'one object not visited from the top a pile');
	}
});

test('zone limits are spent across the zone\'s piles', () => {
	// a water zone without prisons: nothing else in its pool (a land zone's
	// scrolls and seer huts would fill the piles after the object runs out)
	// worth 900: every pile of the band (desired 900-1000) can take it
	const only = [{ key: 'one', type: 'x', value: 900, probability: 1, zoneLimit: 3, large: false, water: 'only' }];
	const pool = piles.zonePool(only, { maxValue: 1000, water: true, prisons: 0 }, rng);
	assert.deepStrictEqual(pool.map(e => e.key), ['one']);
	const made = piles.zonePiles(pool, [{ min: 900, max: 1000, density: 400 }], 10, rng);
	assert.strictEqual(made[0].count, 10);
	assert.strictEqual(made[0].piles.length, 3, 'three piles, then the object is spent and the rest come up empty');
});

test('creature box counts round as the game\'s own Pandora\'s boxes', () => {
	assert.strictEqual(piles.creatureCount({ aiValue: 1000, level: 1 }), 5, '5000 / 1000');
	assert.strictEqual(piles.creatureCount({ aiValue: 700, level: 1 }), 8, '7 rounds up to an even 8');
	assert.strictEqual(piles.creatureCount({ aiValue: 250, level: 1 }), 20, '20 stays');
	assert.strictEqual(piles.creatureCount({ aiValue: 80, level: 1 }), 60, '62 rounds to 60');
	assert.strictEqual(piles.creatureCount({ aiValue: 0, level: 1 }), 0);
	assert.strictEqual(piles.creatureCount({ aiValue: 50000, level: 7 }), 0, 'less than one: no box');
});

test('a zone\'s pool holds only objects with a template for its ground, as the engine\'s does', () => {
	// TreasurePlacer::addCommonObjects takes an object only if one of its
	// templates can stand on the zone's terrain; the core campfire's H3 rows
	// name a few terrains each, so a mod terrain with no campfire art of its
	// own gets no campfires
	const obj = (key, extra) => [key, { type: key.split(':')[1].split('.')[0], rmg: { value: 2000, rarity: 500 }, templates: [], ...extra }];
	const objects = new Map([
		obj('core:campfire.campfire', { classIndex: 12, subIndex: 0,
			templates: [{ raw: { animation: 'deadCamp' }, allowedTerrains: ['newtown:deadland'] }] }),
		obj('core:resource.wood', { classIndex: 79, subIndex: 0, templates: [{ raw: { animation: 'AVTwood0' } }] }),
		obj('core:treasureChest.treasureChest', { classIndex: 101, subIndex: 0 }),
	]);
	const rows = new Map([
		['12.0', [{ anyLand: false, terrains: ['dirt', 'grass'] }, { anyLand: false, terrains: ['snow'] }]],
		['79.0', [{ anyLand: false, terrains: ['dirt'] }]],
		['101.0', [{ anyLand: true, terrains: ['dirt', 'sand', 'grass', 'snow', 'swamp', 'rough', 'subterra', 'lava'] }]],
	]);
	const pool = piles.commonPool(objects, true, rows);
	const at = key => pool.find(e => e.key === key);
	assert.deepStrictEqual(at('core:campfire.campfire').terrains.sort(), ['deadland', 'dirt', 'grass', 'snow']);
	assert.strictEqual(at('core:resource.wood').terrains, null, 'a JSON template with no terrains is any land');
	assert.strictEqual(at('core:treasureChest.treasureChest').terrains, null, 'an H3 row allowing all eight land terrains is any land');
	const types = terrain => [...new Set(piles.zonePool(pool, { maxValue: 10000, terrain }, () => 0.5).map(e => e.type))]
		.filter(t => ['campfire', 'resource', 'treasureChest'].includes(t)).sort();
	assert.deepStrictEqual(types('grass'), ['campfire', 'resource', 'treasureChest']);
	assert.deepStrictEqual(types('highlands'), ['resource', 'treasureChest'], 'no campfire art for it: no campfire');
	assert.deepStrictEqual(types('deadland'), ['campfire', 'resource', 'treasureChest'], 'a mod\'s own campfire art');
});

test('an object with a limit a map is dealt among the zones it can stand in, the whole limit when they have room, never over a zone\'s limit (S052)', () => {
	const { shareLimits, zonePool } = require('../src/rmg/piles');
	const castle = { key: 'castle', type: 'creatureBank', subtype: 'castle', value: 8000, probability: 40, zoneLimit: 1, mapLimit: 4, terrains: ['grass', 'dirt'] }, tree = { key: 'tree', type: 'tree', value: 2000, probability: 50, mapLimit: 10, terrains: null };
	const zones = [{ terrain: 'grass', maxValue: 22000 }, { terrain: 'dirt', maxValue: 22000 }, { terrain: 'sand', maxValue: 55000 }, { terrain: 'grass', maxValue: 3000 }];
	let seed = 1; const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	for (let i = 0; i < 20; i++) {
		const d = shareLimits([castle, tree], zones, rng);
		assert.deepStrictEqual(d.map(m => m.get('castle') || 0), [1, 1, 0, 0], 'only the two zones with its ground and its worth, one each'); assert.strictEqual(d.reduce((a, m) => a + (m.get('tree') || 0), 0), 10);
	}
	const many = shareLimits([castle], Array.from({ length: 9 }, () => ({ terrain: 'grass', maxValue: 9000 })), rng); assert.strictEqual(many.reduce((a, m) => a + (m.get('castle') || 0), 0), 4);
	const pool = zonePool([castle], { maxValue: 22000, terrain: 'grass', totalZones: 14, limits: new Map([['castle', 1]]) }, rng); assert.strictEqual(pool.find(e => e.key === 'castle').left, 1);
	assert.ok(!zonePool([castle], { maxValue: 22000, terrain: 'grass', totalZones: 14, limits: new Map() }, rng).some(e => e.key === 'castle'), 'a zone dealt none has none');
});

test("a zone's own objects, as VCMI's templates write them (customObjects): banned kinds and names leave the pool, common ones stand in it with their own numbers", () => {
	const more = new Map([...objects, ['core:creatureBank.crypt2', { type: 'creatureBank', subtype: 'crypt2', handler: 'bank', rmg: { value: 1000, rarity: 100 } }], ['mod:den.den', { type: 'den', handler: 'configurable', ownGuards: true, rmg: { value: 1200, rarity: 100 }, templates: [tpl(['---', '+-+', '+++'])] }],
		['core:magicWell.magicWell', { type: 'magicWell', handler: 'configurable', rmg: { value: 250, rarity: 100 } }], ['core:cartographer.land', { type: 'cartographer', subtype: 'land', rmg: { value: 900, rarity: 20 } }], ['core:cartographer.cave', { type: 'cartographer', subtype: 'cave', rmg: { value: 900, rarity: 20 } }]]);
	const common = piles.commonPool(more, true), of = custom => piles.zonePool(common, { maxValue: 30000, totalZones: 1, mapZones: 1, custom, creatures: [{ id: 'x', aiValue: 100, level: 1 }], dwellings: [{ value: 900, prob: 10 }] }, rng), keys = p => new Set(p.map(e => e.key));
	const none = keys(of(null)), bank = keys(of({ bannedCategories: ['creatureBank'] }));
	assert.ok(none.has('core:creatureBank.crypt2') && none.has('mod:den.den'));
	assert.deepStrictEqual([...none].filter(k => !bank.has(k)).sort(), ['core:creatureBank.crypt2', 'mod:den.den'], 'a bank by its handler and a building with guards of its own, nothing else');
	const names = keys(of({ bannedObjects: { 'mod:shrine': true, cartographer: { cave: true, land: false } } }));
	assert.deepStrictEqual([...none].filter(k => !names.has(k)).sort(), ['core:cartographer.cave', 'mod:shrine.shrine']);
	assert.ok(!keys(of({ bannedObjects: ['core:magicWell'] })).has('core:magicWell.magicWell'), 'the list of the 1.6 format');
	const own = of({ bannedCategories: ['creatureBank', 'pandorasBox', 'spellScroll', 'dwelling', 'seerHut'], commonObjects: [{ type: 'magicWell', rmg: { value: 1500, rarity: 400, zoneLimit: 2 } }, { type: 'creatureBank', subtype: 'crypt2', rmg: { value: 2000, rarity: 5 } }] });
	assert.deepStrictEqual(own.filter(e => e.key === 'core:magicWell.magicWell').map(e => [e.value, e.probability, e.left]), [[1500, 400, 2]], 'its own numbers and no second entry');
	assert.deepStrictEqual(own.filter(e => e.key === 'core:creatureBank.crypt2').map(e => [e.value, e.probability, e.left]), [[2000, 5, Infinity]], 'a named object comes though its kind is banned');
	assert.ok(!own.some(e => /pandora|spellScroll|dwelling|seerHut/.test(e.key)));
	assert.deepStrictEqual([...keys(of({ bannedCategories: ['all'], commonObjects: [{ type: 'magicWell', rmg: { value: 1500, rarity: 400 } }] }))], ['core:magicWell.magicWell'], "'all' leaves only what the template names");
});

test("a template may name a dwelling with numbers of its own, and ban what has a pool of its own by its name (S829: Golems Aplenty's scenario has twelve small dwellings, no prison)", () => {
	const more = new Map([...objects, ['core:randomDwellingLvl.objectLvl1', { type: 'randomDwellingLvl', subtype: 'objectLvl1', handler: 'randomDwelling' }], ['core:creatureGeneratorCommon.nomadTent', { type: 'creatureGeneratorCommon', subtype: 'nomadTent', handler: 'dwelling', rmg: { value: 5000, rarity: 100 } }]]);
	const common = piles.commonPool(more, true), of = custom => piles.zonePool(common, { maxValue: 30000, totalZones: 1, mapZones: 1, custom, dwellings: [{ value: 900, prob: 10 }] }, rng), has = (p, k) => p.filter(e => e.key === k).map(e => [e.value, e.probability]);
	const plain = of(null); assert.deepStrictEqual([has(plain, 'core:randomDwellingLvl.objectLvl1'), has(plain, 'core:creatureGeneratorCommon.nomadTent')], [[], []], 'in no draw unless a template names them'); assert.ok(plain.some(e => e.type === 'prison') && plain.some(e => e.key === 'dwelling'));
	const own = of({ bannedCategories: ['dwelling'], bannedObjects: { prison: true }, commonObjects: [{ type: 'randomDwellingLvl', subtype: 'objectLvl1', rmg: { value: 700, rarity: 90 } }, { type: 'creatureGeneratorCommon', subtype: 'nomadTent', rmg: { value: 900, rarity: 30 } }] });
	assert.deepStrictEqual([has(own, 'core:randomDwellingLvl.objectLvl1'), has(own, 'core:creatureGeneratorCommon.nomadTent')], [[[700, 90]], [[900, 30]]]); assert.ok(!own.some(e => e.type === 'prison' || e.key === 'dwelling')); assert.ok(own.find(e => e.key === 'core:randomDwellingLvl.objectLvl1').large);
});
