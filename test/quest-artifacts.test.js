/**
 * quest-artifacts.test.js - the artifact a seer's hut asks for lies on the map, a hero on foot can fetch it, and it has the class of the random artifact it replaced
 * (S393, 2026-12-22: 0 of 98 huts of ours could be served, the engine's 64 of 64; QuestArtifactPlacer.cpp).
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { placeQuestArtifacts, questPool } = require('../src/biome/questArtifacts');

const W = 30, H = 12, ANY = ['+++', '+-+', '+++'];
const one = (type, x, y, extra = {}) => ({ instanceName: `${type}_${x}_${y}_0`, type, subtype: 'object', l: 0, x, y, template: { animation: 'x', mask: ['A'], visitableFrom: ANY }, ...extra });
const hut = (x, y, reward = { heroExperience: 10000 }) => one('seerHut', x, y, { options: { quest: { limiter: { artifacts: ['core:pendantOfLife'] } }, rewardable: { info: [{ reward }] } } });
const town = (x, y) => one('randomTown', x, y, { options: { owner: 'red' } });
const POOL = () => ({ treasure: ['core:cloverOfFortune', 'core:cardsOfProphecy', 'core:ladybirdOfLuck'], minor: ['core:necklaceOfSwiftness', 'core:boneRing'] });
// three zones of ten columns; wall: columns of rock
const run = (objects, { wall = [], pool = POOL(), seed = 5 } = {}) => {
	let s = seed; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
	const zone = Array.from({ length: W * H }, (_, c) => Math.floor((c % W) / 10));
	return placeQuestArtifacts({ objects, W, H, NL: 1, zones: [zone], solid: (l, c) => wall.includes(c % W), pool, rng });
};
const asks = o => o.options.quest.limiter.artifacts, named = (objects, id) => objects.find(o => o.type === 'artifact' && `core:${o.subtype}` === id);

test('every hut asks for an artifact that lies on the map, and no two huts for the same one', () => {
	for (let seed = 1; seed <= 20; seed++) {
		const huts = [hut(3, 3), hut(3, 8), hut(25, 5)], o = [town(1, 1), ...huts, one('randomArtifactTreasure', 14, 3), one('randomArtifactTreasure', 14, 8), one('randomArtifactMinor', 17, 5), one('randomArtifactRelic', 16, 10)];
		const r = run(o, { seed });
		assert.strictEqual(r.replaced, 3); assert.strictEqual(new Set(huts.map(h => asks(h)[0])).size, 3); assert.deepStrictEqual([...r.asked].sort(), huts.map(h => asks(h)[0]).sort());
		for (const h of huts) assert.ok(named(o, asks(h)[0]), `${asks(h)[0]} lies nowhere`);
		assert.strictEqual(o[o.length - 1].type, 'randomArtifactRelic', 'a relic is never given for a hut');
	}
});

test('the asked artifact has the class of the random one it replaced, and stands on its tile', () => {
	const h = hut(3, 3), a = one('randomArtifactMinor', 15, 6), p = POOL();
	run([town(1, 1), h, a]);
	assert.strictEqual(a.type, 'artifact'); assert.deepStrictEqual([a.x, a.y], [15, 6]); assert.ok(p.minor.includes(asks(h)[0]), asks(h)[0]);
	const both = [town(1, 1), hut(3, 3), one('randomArtifactMinor', 15, 6), one('randomArtifactTreasure', 15, 9)];
	run(both); assert.strictEqual(both[3].type, 'artifact', 'a treasure artifact is taken before a minor one'); assert.strictEqual(both[2].type, 'randomArtifactMinor');
});

test('one or two zones off comes before the hut\'s own zone', () => {
	for (let seed = 1; seed <= 10; seed++) {
		const o = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 5, 6), one('randomArtifactTreasure', 15, 6)];
		run(o, { seed }); assert.strictEqual(o[3].type, 'artifact'); assert.strictEqual(o[2].type, 'randomArtifactTreasure');
	}
	const own = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 5, 6)];
	run(own); assert.strictEqual(own[2].type, 'artifact');
});

test('a hut asks for a guarded artifact, whatever its class and zone, and for resources when the guarded ones are asked for already; a side closed by loot is no guard (S110)', () => {
	const stack = (x, y) => one('randomMonsterLevel4', x, y);
	for (let seed = 1; seed <= 10; seed++) {
		const o = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 14, 3), one('randomArtifactTreasure', 0, 11), one('treasureChest', 0, 10), one('treasureChest', 1, 10), one('treasureChest', 1, 11), one('randomArtifactMinor', 25, 8), stack(25, 9), hut(3, 8)];
		const r = run(o, { seed }); assert.deepStrictEqual([r.replaced, r.resources], [1, 1]); assert.strictEqual(o[7].type, 'artifact'); assert.strictEqual(o[2].type, 'randomArtifactTreasure'); assert.strictEqual(o[3].type, 'randomArtifactTreasure');
	}
	const free = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 14, 3)];
	run(free); assert.strictEqual(free[2].type, 'artifact', 'on a map with no guarded one the hut still asks for an artifact');
});

test('an artifact no hero walks to is never asked for: behind rock, or behind a quest guard', () => {
	const rock = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 25, 6), one('randomArtifactMinor', 15, 6)];
	run(rock, { wall: [20] }); assert.strictEqual(rock[2].type, 'randomArtifactTreasure'); assert.strictEqual(rock[3].type, 'artifact');
	for (const type of ['questGuard', 'borderGuard']) {
		const line = Array.from({ length: H }, (_, y) => one(type, 20, y)), o = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 25, 6), ...line];
		const r = run(o); assert.strictEqual(o[2].type, 'randomArtifactTreasure', type); assert.strictEqual(r.resources, 1);
	}
	const fought = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 25, 6), ...Array.from({ length: H }, (_, y) => one('randomMonster', 20, y))];
	run(fought); assert.strictEqual(fought[2].type, 'artifact', 'a guard is fought, not a wall');
});

test('a monolith pair joins the land on both sides of rock', () => {
	const o = [town(1, 1), hut(3, 3), one('randomArtifactTreasure', 25, 6), one('monolithTwoWay', 8, 8, { subtype: 'monolith1' }), one('monolithTwoWay', 27, 8, { subtype: 'monolith1' })];
	run(o, { wall: [20] }); assert.strictEqual(o[2].type, 'artifact');
});

test('with no artifact to be had the hut asks for resources, and a named artifact already there is asked for as it is', () => {
	const h = hut(3, 3, { resources: { gold: 5000 } }), r = run([town(1, 1), h]);
	assert.deepStrictEqual(asks(h), []); assert.strictEqual(r.resources, 1); assert.deepStrictEqual(Object.values(h.options.quest.limiter.resources), [10]);
	const g = hut(3, 3), there = one('artifact', 15, 6, { subtype: 'cloverOfFortune' }), q = run([town(1, 1), g, there]);
	assert.deepStrictEqual(asks(g), ['core:cloverOfFortune']); assert.strictEqual(q.there, 1); assert.strictEqual(q.replaced, 0);
});

test('a hut may ask for what the engine lets it: worn by a hero, no combined artifact and no part of one, not banned, with art of its own', () => {
	const A = new Map([['core:a', { h3Index: 1 }], ['core:part', { h3Index: 2 }], ['core:whole', { h3Index: 3, components: ['core:part'] }], ['core:notWorn', { h3Index: 4 }], ['core:banned', { h3Index: 5 }], ['core:noArt', { h3Index: 6 }],
		['mod:b', { cls: 'minor', worn: true, mapArt: 'b.def' }]]);
	const T = new Map([1, 2, 3, 4, 5, 6].map(i => [i, { cls: 'treasure', worn: i !== 4 }])), arts = new Map([1, 2, 3, 4, 5].map(i => [i, {}]));
	assert.deepStrictEqual(questPool(A, T, arts, { useMods: true, banned: ['banned'] }), { treasure: ['core:a'], minor: ['mod:b'] });
	assert.deepStrictEqual(questPool(A, T, arts, { banned: ['banned'] }), { treasure: ['core:a'], minor: [] });
});
