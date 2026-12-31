/**
 * classic-buildings.test.js - the hand of building kinds Classic deals once a map (S052, the player: "let's do a full scan for any buildings not placed on my map that should have been (vanilla and mods)"): out of the engine's own
 * pool, by its own fields, small on an old-school map, within ground, worth and limits (classicBuildings.js); and the base game's own kinds no list had (special.js): which land may have which.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { dealHand, zoneDraw, eligible, SHARE, HAND } = require('../src/biome/classicBuildings'), S = require('../src/biome/special');
const rngOf = s => () => (s = (s * 16807) % 2147483647) / 2147483647, T = [{ animation: 'a', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'], allowedTerrains: null }];
const kind = (key, extra = {}) => ({ key, type: key.split(':').pop(), subtype: 'object', core: key.startsWith('core:'), handler: 'configurable', removable: false, value: 1500, probability: 50, zoneLimit: undefined, mapLimit: undefined, water: 'never', terrains: null, tpls: key.startsWith('core:') ? null : T, ...extra });
const mods = Array.from({ length: 40 }, (_, i) => kind(`m:hall${i}`)), deal = (pool, feel, seed = 7, grounds = ['grass']) => dealHand({ pool, grounds: new Set(grounds), feel, rng: rngOf(seed) });

test('what is the base game\'s, a bank, a dwelling, a mine, a pickup, of the water, without a weight or without a picture is never dealt', () => {
	const out = [kind('core:mill'), kind('m:bank', { type: 'creatureBank' }), kind('m:den', { handler: 'dwelling' }), kind('m:bigGoldMine'), kind('m:vase', { removable: true }), kind('m:flake', { probability: 400, value: 1000 }), kind('m:reef', { water: 'only' }), kind('m:none', { probability: 0 }), kind('m:blank', { tpls: [] })];
	assert.deepStrictEqual(eligible([...out, kind('m:hall')]).map(e => e.key), ['m:hall']);
});
test('the hand and the share grow with the feel; the oldest feel and a game with no mods keep the old lists', () => {
	const h = [0.1, 0.5, 1].map(f => deal(mods, f)); assert.ok(h[0].hand.length < h[1].hand.length && h[1].hand.length < h[2].hand.length); assert.strictEqual(h[2].hand.length, HAND[1]); assert.ok(Math.abs(h[2].share - SHARE) < 1e-9);
	for (const d of [deal(mods, 0), deal([kind('core:mill')], 1)]) { assert.strictEqual(d.share, 0); const z = zoneDraw(d, { ground: 'grass', maxValue: Infinity, rich: true, rng: rngOf(3) }); for (let i = 0; i < 200; i++) assert.strictEqual(z.swap(), null); }
});
test('ground, worth and limits hold, the commoner kind comes more often, a dear one stands behind a guard', () => {
	const pool = [kind('m:snowy', { terrains: ['snow'] }), kind('m:palace', { value: 32000 }), kind('m:dear', { value: 12000, probability: 100 }), kind('m:one', { zoneLimit: 1 }), kind('m:two', { mapLimit: 2 }), kind('m:often', { probability: 180 })];
	const d = deal(pool, 1, 7, ['grass', 'snow']), n = {}; assert.strictEqual(d.hand.length, 6); d.share = 1;
	for (let zone = 0; zone < 40; zone++) { const z = zoneDraw(d, { ground: 'grass', maxValue: 15000, rich: false, rng: rngOf(100 + zone) }), here = {}; for (let i = 0; i < 25; i++) { const o = z.swap(); if (!o) continue; n[o.type] = (n[o.type] || 0) + 1; here[o.type] = (here[o.type] || 0) + 1; if (o.type === 'dear') assert.ok(o.guardAsk); } assert.ok((here.one || 0) <= 1); }
	assert.ok(!n.snowy && !n.palace); assert.strictEqual(n.two, 2); assert.ok(n.often > n.dear);
	assert.strictEqual(zoneDraw({ ...deal([kind('m:palace', { value: 32000 })], 1), share: 1 }, { ground: 'grass', maxValue: Infinity, rich: true, rng: rngOf(5) }).swap().type, 'palace');
});

// the base game's kinds: 400 maps of eight lands of 1,000 tiles, two of them starts
const NEW = ['swanPond', 'coverOfDarkness', 'eyeOfTheMagi', 'hutOfTheMagi', 'abandonedMine', 'magicSpring', 'pillarOfFire', 'lighthouse'];
const maps = (terrains, { sea = false, underground = false, lever = 1, n = 400 } = {}) => Array.from({ length: n }, (_, m) => {
	const r = rngOf(9000 + m * 77), rare = rate => Math.floor(rate) + (r() < rate - Math.floor(rate) ? 1 : 0), magi = ['hutOfTheMagi', 'eyeOfTheMagi'], first = ['abandonedMine'], out = [];
	for (let z = 0; z < 8; z++) for (const o of S.draw({ rare: () => 0, rng: r, lever, underground, terrain: terrains[z % terrains.length], seed: 500 + m, guardP: () => 0, own: { rng: r, rare }, start: z < 2, sea, magi, first })) out.push({ ...o, z, terrain: terrains[z % terrains.length] });
	return out;
});
const kindOf = o => (o.type === 'mine' && o.subtype === 'abandoned' ? 'abandonedMine' : o.type);
test('the eye and the hut of the magi stand on the same maps, one of each at least, and no start has an abandoned mine', () => {
	let some = 0;
	for (const m of maps(['grass', 'dirt', 'swamp', 'rough'])) { const n = t => m.filter(o => kindOf(o) === t).length; assert.strictEqual(n('eyeOfTheMagi') > 0, n('hutOfTheMagi') > 0); if (n('eyeOfTheMagi')) some++; assert.ok(!m.some(o => kindOf(o) === 'abandonedMine' && o.z < 2)); }
	assert.ok(some > 80 && some < 160, `the magi on ${some} of 400 maps`);
});
test('each kind keeps to its ground, its level and its water, and comes as often as on the original maps', () => {
	const at = maps(['grass', 'dirt', 'swamp', 'rough'], { sea: true }), all = at.flat(), below = maps(['subterra'], { underground: true }).flat(), dry = maps(['grass', 'snow']).flat();
	for (const o of [...all, ...dry]) { if (o.type === 'swanPond') assert.match(o.terrain, /^(grass|dirt|swamp)$/); if (o.type === 'magicSpring') assert.strictEqual(o.terrain, 'rough'); assert.notStrictEqual(o.type, 'pillarOfFire'); if (o.type === 'mine') assert.strictEqual(o.terrain, 'dirt'); if (o.type === 'abandonedMine') assert.notStrictEqual(o.terrain, 'dirt'); }
	assert.ok(below.some(o => o.type === 'pillarOfFire') && all.some(o => o.type === 'lighthouse') && !dry.some(o => o.type === 'lighthouse') && !below.some(o => o.type === 'lighthouse'));
	// to 1,000 tiles of the ground a kind may stand on: the rate of RATES within a third (400 maps, drawn by whole maps)
	const land = { swanPond: 6, magicSpring: 2, abandonedMine: 6 };
	for (const t of NEW) { if (t === 'pillarOfFire') continue; const per = all.filter(o => kindOf(o) === t).length / 400 / (land[t] || 8), want = S.RATES[t][0]; assert.ok(per > want * 0.67 && per < want * 1.45, `${t}: ${per.toFixed(3)} to 1,000 tiles, wanted ${want}`); }
});
test('the player\'s slider rules: none at 0, more at 2', () => {
	assert.strictEqual(maps(['grass'], { lever: 0 }).flat().length, 0); assert.ok(maps(['grass'], { lever: 2 }).flat().length > 1.6 * maps(['grass']).flat().length);
});
