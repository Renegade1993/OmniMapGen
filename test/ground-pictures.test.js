'use strict';
/**
 * ground-pictures.test.js (S779, R68, R130): once nothing moves any more, every mine, building and pickup of a planned map gets the picture of the ground it stands on (terrainArt.js wearGround).
 */
const test = require('node:test'), assert = require('node:assert'), { wearGround } = require('../src/biome/terrainArt'), { mineTemplate } = require('../src/biome/economy'), { xorshift } = require('../src/wfc/solver');
const of = (type, subtype, animation, mask, ground) => ({ type, subtype, x: 9, y: 9, ground, template: { animation, mask } }), run = (objects, more = {}) => wearGround({ objects, groundAt: o => o.ground, mineArt: (k, g) => mineTemplate(k, g, false, true), rng: xorshift(5), ...more });

test('a campfire and a well take the picture of their ground, and one that fits stays', () => {
	const fire = of('campfire', 'campfire', 'adcfra', ['A'], 'sn'), well = of('magicWell', 'magicWell', 'avxwlsn0', ['VV', 'VA'], 'gr'), good = of('campfire', 'campfire', 'adcfra', ['A'], 'gr'), r = run([fire, well, good]);
	assert.strictEqual(r.put, 2); assert.match(fire.template.animation, /avxcfsn0/i); assert.match(well.template.animation, /avxwelg0/i); assert.strictEqual(good.template.animation, 'adcfra');
});
test('a mine with the same tiles changes its picture; with others only where there is room for it', () => {
	const pit = { ...of('mine', 'orePit', '', [], 'sn') }, gold = { ...of('mine', 'goldMine', '', [], 'sw') }; Object.assign(pit.template, mineTemplate('orePit', 'gr', false, true)); Object.assign(gold.template, mineTemplate('goldMine', 'gr', false, true));
	const r = run([pit, gold]); assert.match(pit.template.animation, /AVMorsn0/i); assert.match(gold.template.animation, /AVMgogr0/i); assert.deepStrictEqual(r.left, [gold]);
	const asked = []; const q = run([gold], { reshape: (o, t) => { asked.push(t.animation); return true; } }); assert.strictEqual(q.put, 1); assert.match(gold.template.animation, /AVMgosw0/i); assert.strictEqual(asked.length, 1);
});
test('a mod\'s picture is taken only where the map carries that mod already', () => {
	const hut = () => of('witchHut', 'witchHut', 'avswtch0', ['VVV', 'VVV', 'VAV'], 'sn'), alone = hut(), r = run([alone]); assert.strictEqual(alone.template.animation, 'avswtch0'); assert.strictEqual(r.put, 0);
	const beside = hut(); run([beside, of('sign', 'object', 'hota/sign/x', ['A'], 'sn')]); assert.match(beside.template.animation, /^hota[/]witchhut/i);
});
test('no picture that a hero can no longer come to: one with the same tiles may be entered from fewer sides', () => {
	const well = of('magicWell', 'magicWell', 'avxwlsn0', ['VV', 'VA'], 'gr'), asked = [], r = run([well], { enters: (o, t) => { asked.push(t.animation); return false; } });
	assert.ok(asked.length > 0); assert.strictEqual(r.put, 0); assert.strictEqual(well.template.animation, 'avxwlsn0'); assert.deepStrictEqual(r.left, [well]);
});
