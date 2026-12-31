/**
 * bodies.test.js (S752, 2026-12-25)
 *
 * A planned map draws the character of one original (src/biome/characters.json, src/biome/bodies.js): one row, all its numbers together, by the seed alone; and it uses as many pictures as that original (artpass.js taste). No map is made.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { drawCharacter, characterOf, OUT } = require('../src/biome/bodies');
const { makersSets } = require('../src/biome/artpass');
const TABLE = require('../src/biome/characters.json');

test('a seed has its character, a whole row of the table; the seeds draw nearly all of them', () => {
	const seen = new Set(); for (let seed = 1; seed <= 400; seed++) { const a = drawCharacter(seed); assert.deepStrictEqual(a, drawCharacter(seed)); assert.ok(TABLE.rows.some((r, n) => n === a.row && TABLE.keys.every((k, j) => r[j] === null || r[j] === a[k])), 'numbers of one original'); seen.add([a.scenery, a.loot, a.small].join()); }
	const land = TABLE.water.filter(v => v < 10).length - OUT.size; assert.ok(seen.size > 0.9 * land, `${seen.size} of the ${land} without a sea`);   // an original with a sea is followed by no map (S779)
});

test('one maker has favorites: where the original has few pictures, few make up most of the pieces', () => {
	const most = own => { const l = makersSets('gr', own).tree.flat().map(p => p.n).sort((a, b) => b - a), sum = l.reduce((a, b) => a + b, 0); return l.slice(0, 5).reduce((a, b) => a + b, 0) / sum; }, mean = pictures => { let s = 0; for (let k = 1; k <= 30; k++) s += most({ draw: Math.imul(k, 2654435761) >>> 0, pictures }); return s / 30; };
	const few = mean(22), many = mean(48), all = most(null); assert.ok(few > many + 0.15, `the first five are ${few.toFixed(2)} of the pieces with few pictures, ${many.toFixed(2)} with many`); assert.ok(many < all + 0.12);
	const a = { draw: 77, pictures: 30 }; assert.deepStrictEqual(makersSets('dt', a).tree.flat().map(p => p.n), makersSets('dt', a).tree.flat().map(p => p.n));
});

test('the pictures of a map come from the families its original has on that ground, as often (S893)', () => {
	const own = drawCharacter(649725917); assert.equal(own.of, 'When_Dragons_Clash'); const l = makersSets('gr', own).mountain, all = l.reduce((a, s) => a + s.w, 0), brown = l.filter(s => /^avlmtgr/i.test(s[0].animation)).reduce((a, s) => a + s.w, 0);
	assert.ok(brown > 0.8 * all, `${(100 * brown / all).toFixed(0)} percent of the mountains on grass are of the original's kind (its 90 of 100)`); assert.ok(makersSets('gr', own).tree.length >= 2);
	// Shadow Valleys has 4 trees on its lava and hundreds of other pieces: ours had 24, autumn and green ones round a castle
	const lava = makersSets('lv', characterOf(TABLE.names.indexOf('Shadow_Valleys'))).tree; assert.ok(lava.length && lava.every(s => /^avldead/i.test(s[0].animation)), lava.map(s => s[0].animation).join(' '));
});
