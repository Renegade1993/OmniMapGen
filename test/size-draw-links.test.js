/**
 * size-draw-links.test.js - the varied land sizes (S650) cost a template none of its land links: where the whole draw leaves a link without a shared border the layout takes half the draw, then none
 * (chooseTemplateLayout, plan.js; 2026-12-24: 2SM4d 72x72 lost 27 of 120 links on eight seeds, none before S650). Where nothing is lost the sizes stay as varied as they were.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { chooseTemplateLayout, betterDraw } = require('../src/biome/plan');

const zones = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, type: i < 2 ? 'playerStart' : 'treasure', owner: i < 2 ? i + 1 : null, size: 12 }));
// a ring of eight round one in the middle: 16 links, every land in the middle's reach
const conns = []; for (let i = 0; i < 8; i++) { conns.push({ a: i, b: (i + 1) % 8, type: 'guarded' }); conns.push({ a: i, b: 8, type: 'guarded' }); }
const lay = (seed, p) => chooseTemplateLayout({ tplZones: zones, tplConns: conns, W: 60, H: 60, playerStarts: [], seed, p, tries: 2, balance: false });

test('never more links lost than the whole draw alone, some saved, and the variety kept where it costs nothing', () => {
	let whole = 0, ruled = 0, full = 0, less = 0;
	for (let seed = 1; seed <= 24; seed++) {
		const a = lay(seed, { sizeDraw: 1 }), b = lay(seed, {});
		assert.ok(b.missing <= a.missing, `seed ${seed}: ${b.missing} against ${a.missing}`);
		whole += a.missing; ruled += b.missing;
		if (!a.missing) { assert.deepStrictEqual(b.drawn, a.drawn); full++; } else if (b.missing < a.missing) less++;
	}
	assert.ok(ruled < whole && less > 0, `${ruled} against ${whole} links lost, ${less} layouts changed, ${full} with nothing to mend`);
});

// S754, the lead 2026-12-25: Coldshadow 200x200, six players; what each draw's best layout had, from the trace logs of 09a394f7
const L = (lost, startStarved, chainMissing, missing) => ({ lost, startStarved, chainMissing, missing }), keep = (draws, chainOn) => draws.reduce((k, r, i) => (i && betterDraw(r, draws[k], chainOn) ? i : k), 0);
test('where the starts\' ways come first a draw with every way whole is kept over one that breaks a way, and its links count after that', () => {
	assert.strictEqual(keep([L(0, 0, 2, 5), L(0, 0, 1, 4), L(0, 0, 0, 4)], true), 2, 'seed 4');
	assert.strictEqual(keep([L(0, 0, 1, 2), L(0, 0, 1, 4), L(0, 0, 0, 2)], true), 2, 'seed 5');
	assert.strictEqual(keep([L(0, 0, 0, 2), L(0, 0, 0, 4), L(0, 0, 0, 4)], true), 0, 'seed 829015609: the most varied one stays');
	assert.strictEqual(keep([L(0, 0, 0, 3), L(0, 1, 0, 1)], true), 0, 'a start under half its size is not taken for two links'); assert.strictEqual(keep([L(0, 0, 0, 3), L(1, 0, 0, 0)], true), 0, 'nor a land lost');
	assert.strictEqual(keep([L(0, 0, 0, 3), L(0, 0, 0, 3)], true), 0, 'a tie keeps the variety');
});
test('without that rule the choice is the one it was: fewer links missing, no more lands lost', () => {
	assert.strictEqual(keep([L(0, 0, 1, 2), L(0, 0, 0, 2)], false), 0); assert.strictEqual(keep([L(1, 0, 0, 2), L(0, 0, 0, 1)], false), 1); assert.strictEqual(keep([L(0, 0, 0, 2), L(1, 0, 0, 1)], false), 0);
});
