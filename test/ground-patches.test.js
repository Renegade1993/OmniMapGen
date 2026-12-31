'use strict';
/**
 * Patches of another ground in the countries of a planned map (biome/groundpatches.js, S752): a ground that slows a hero lies in every player's country or in none, one that costs what grass costs may lie in one alone, and all of
 * them together are as many as the original they are read from has. No map is made here.
 */
const test = require('node:test'), assert = require('node:assert'), { layPatches } = require('../src/biome/groundpatches');
const CODE = { grass: 'gr', dirt: 'dt', sand: 'sa', snow: 'sn', swamp: 'sw', rough: 'rg', lava: 'lv' }, NAME = Object.fromEntries(Object.entries(CODE).map(([n, c]) => [c, n])), SLOW = /^(sand|snow|swamp|rough)$/;
const W = 90, H = 72, N = W * H, homes = [0, 1, 2].map(z => ({ z, at: [15 + 30 * z, 60] }));
const seeded = s => { let a = (s * 7919 + 17) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const lay = (row, seed, grounds = ['gr', 'dt', 'gr']) => { const out = Array.from({ length: N }, (_, c) => grounds[Math.min(2, ((c % W) / 30) | 0)]), laid = layPatches({ W, H, out, zone: c => Math.min(2, ((c % W) / 30) | 0), homes, center: [45, 36], towns: homes.map(h => h.at), codeOf: n => CODE[n] || null, nameOf: c => NAME[c] || null, rng: seeded(seed), rows: [row] }); return { out, laid }; };

test('a ground that slows a hero lies in every country, of the same size, or in none', () => {
	let seen = 0; for (let s = 1; s <= 80; s++) for (const [ground, tiles] of [['sand', 120], ['rough', 90], ['swamp', 70], ['snow', 160]]) {
		const { laid } = lay([[ground, tiles, 0], ['dirt', 60, 0], [ground, tiles, 1]], s), slow = laid.filter(p => SLOW.test(NAME[p.ground])), per = [0, 1, 2].map(z => slow.filter(p => p.z === z)); if (slow.length) seen++;
		assert.ok(per.every(l => l.length === per[0].length), `seed ${s}: ${ground} ${per.map(l => l.length).join('/')}`);
		const area = per.map(l => l.reduce((a, p) => a + p.tiles, 0)); assert.ok(Math.max(...area) <= 1.35 * Math.min(...area) + 12, `seed ${s}: ${area.join('/')} tiles of ${ground}`);
	}
	assert.ok(seen > 60, `only ${seen} of 320 had one`);
});

test('grass, earth and lava may lie in one country alone, and never as its own ground', () => {
	let alone = 0; for (let s = 1; s <= 60; s++) { const { laid } = lay([['dirt', 90, 0], ['lava', 60, 1], ['grass', 70, 0]], s); for (const p of laid) { assert.ok(!SLOW.test(NAME[p.ground]), `seed ${s}: ${NAME[p.ground]}`); assert.notStrictEqual(p.ground, ['gr', 'dt', 'gr'][p.z], `seed ${s}: its own ground in land ${p.z}`); } if (new Set(laid.map(p => p.z)).size < 3) alone++; }
	assert.ok(alone > 20, `${alone} of 60`);
});

test('all countries together have no more than the original they are read from, and sand on half of the maps', () => {
	// a patch that lies in every country is seen on more screens than one alone: with as many as the original's in sum there were 3.2 grounds in a screen, theirs 2.8 (groundbench.js), so fewer are laid than the row has
	for (const row of [[['rough', 120, 0]], [['rough', 120, 0], ['swamp', 80, 1]], [['rough', 100, 0], ['grass', 80, 0], ['dirt', 60, 1], ['lava', 50, 0]]]) {
		let sum = 0; for (let s = 1; s <= 200; s++) sum += lay(row, s).laid.length; const want = row.length * N / 5184, got = sum / 200; assert.ok(got > 0.35 * want && got < 1.1 * want, `${got.toFixed(2)} patches, the row has ${want.toFixed(2)} (${row.map(r => r[0]).join(', ')})`);
	}
	const with1 = [...Array(200).keys()].filter(s => lay([['sand', 120, 0], ['sand', 90, 1], ['sand', 100, 0]], s + 1).laid.some(p => p.ground === 'sa')).length, other = [...Array(200).keys()].filter(s => lay([['swamp', 120, 0], ['swamp', 90, 1], ['swamp', 100, 0]], s + 1).laid.some(p => p.ground === 'sw')).length;
	assert.ok(with1 < 0.7 * other && with1 > 0.3 * other, `sand on ${with1} maps of 200, swamp on ${other}`);
});

test('where a country lies on a ground that is slow itself every country gets the same', () => {
	for (let s = 1; s <= 40; s++) { const { laid } = lay([['grass', 90, 0], ['dirt', 70, 0]], s, ['sn', 'sn', 'sn']), per = [0, 1, 2].map(z => laid.filter(p => p.z === z).length); assert.ok(per.every(n => n === per[0]), `seed ${s}: ${per.join('/')}`); }
});

test('a town never stands in one', () => {
	for (let s = 1; s <= 60; s++) { const { out } = lay([['sand', 200, 0], ['dirt', 200, 0], ['swamp', 150, 1]], s); for (const h of homes) assert.strictEqual(out[h.at[1] * W + h.at[0]], ['gr', 'dt', 'gr'][h.z], `seed ${s}, land ${h.z}`); }
});

test('by the map\'s own original: a rest of slow ground too small for all countries is not cut into scraps', () => {
	// one swamp of 208 tiles in the original, two and a half percent of the land: 54 tiles a country here. In a land without a player it lies in one piece, without such a land it stays out (S484, S746; before, four of 40 on one map)
	const its = { land: { grass: 97.5, swamp: 2.5 }, pieces: [['swamp', 208, 1]] }, lay2 = (seed, others) => { const zone = c => (others.length && ((c / W) | 0) < 24 ? 3 : Math.min(2, ((c % W) / 30) | 0)), out = Array(N).fill('gr'); return layPatches({ W, H, out, zone, homes, others, center: [45, 36], towns: homes.map(h => h.at), codeOf: n => CODE[n] || null, nameOf: c => NAME[c] || null, rng: seeded(seed), its }); };
	let some = 0; for (let s = 1; s <= 20; s++) { assert.deepEqual(lay2(s, []), [], `seed ${s}`); const l = lay2(s, [3]); if (l.length) some++; assert.ok(l.length <= 2 && l.every(p => p.z === 3 && p.tiles >= 60), `seed ${s}: ${JSON.stringify(l)}`); } assert.ok(some >= 18, `${some} of 20`);
	// and one large enough for all lies in all of them
	const all = layPatches({ W, H, out: Array(N).fill('gr'), zone: c => Math.min(2, ((c % W) / 30) | 0), homes, others: [], center: [45, 36], towns: homes.map(h => h.at), codeOf: n => CODE[n] || null, nameOf: c => NAME[c] || null, rng: seeded(4), its: { land: { grass: 90, swamp: 10 }, pieces: [['swamp', 208, 1]] } }); assert.deepEqual([...new Set(all.map(p => p.z))].sort(), [0, 1, 2]);
});

test('a thin band of another ground goes to the ground beside it, a wide field, a beach and the ground of a town stay', () => {
	const { noStrips } = require('../src/biome/groundpatches'), nameOf = c => NAME[c] || null, put = (out, x0, y0, w, h, g) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) out[y * W + x] = g; }, num = (out, g) => out.filter(c => c === g).length;
	// the player's bands (December 26th, 2026): lava three tiles high through a sand land
	const a = Array(N).fill('sa'); put(a, 10, 20, 30, 3, 'lv'); put(a, 50, 40, 12, 9, 'lv'); assert.deepStrictEqual(noStrips({ W, H, out: a, nameOf }), [1, 90]); assert.strictEqual(num(a, 'lv'), 108);
	const b = Array(N).fill('gr'); put(b, 0, 60, W, 12, 'wt'); put(b, 0, 57, W, 3, 'sa'); assert.deepStrictEqual(noStrips({ W, H, out: b, nameOf }), [0, 0]); const c = Array(N).fill('sa'); put(c, 10, 20, 30, 3, 'gr'); assert.deepStrictEqual(noStrips({ W, H, out: c, nameOf, towns: [[20, 22]] }), [0, 0]);
	// what a strip leaves behind is no strip either
	const d = Array(N).fill('sa'); for (let k = 0; k < 6; k++) put(d, 5 + 8 * k, 10 + 3 * k, 14, 3, 'lv'); noStrips({ W, H, out: d, nameOf }); assert.deepStrictEqual(noStrips({ W, H, out: d, nameOf }), [0, 0]);
});
