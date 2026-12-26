/**
 * one-passage.test.js - zones a template links more than once (S277, 2026-12-22). 8XM12 links sixteen pairs of zones twice, one link with a road and one without; ours makes one passage of them and took the road of the
 * link named last, so settled roads were lost. No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { onePassageAPair } = require('../src/rmg/template');

const link = (a, b, road, more = {}) => ({ a, b, road, type: 'guarded', guard: 3000, aRef: { l: 0, i: a - 1 }, bRef: { l: 0, i: b - 1 }, ...more });

test('the one passage of two zones carries a road when one of its links does, whichever is named last', () => {
	const c = [link(1, 2, true), link(2, 1, false), link(3, 4, false), link(3, 4, true), link(5, 6, false), link(5, 6, false), link(7, 8, true)];
	onePassageAPair(c);
	assert.deepStrictEqual(c.map(x => x.road), [true, true, true, true, false, false, true]);
});

test('links that get a passage of their own, or none, keep their word', () => {
	const below = { bRef: { l: 1, i: 1 } };
	const c = [link(1, 2, true), link(1, 2, false, { type: 'wide' }), link(1, 2, false, { type: 'forcePortal' }), link(1, 2, false, { type: 'fictive' }), link(3, 4, true, below), link(3, 4, false, below), link(5, 6, true, { type: 'forcePortal' }), link(5, 6, false)];
	onePassageAPair(c);
	assert.deepStrictEqual(c.map(x => x.road), [true, false, false, false, true, false, true, false]);
});

test('a template with single links only comes back as it was', () => {
	const c = [link(1, 2, true), link(2, 3, false), link(3, 1, false)], before = JSON.stringify(c);
	onePassageAPair(c);
	assert.strictEqual(JSON.stringify(c), before);
});
