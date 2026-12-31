/**
 * mineway.test.js (S752)
 *
 * A start's way to its own sawmill or ore pit: through three trees before past a stack that has to stay, past a stack that may go before through a thick wood, never out of the country, null where nothing may go.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { wayTo } = require('../src/biome/mineway');

// . open, # scenery that may be cut, X never, M a stack (its ring is what lies round it), S start, m the mine's door, ~ another land
function read(rows, stay) {
	const W = rows[0].length, H = rows.length, at = c => rows[(c / W) | 0][c % W], all = [...Array(W * H).keys()], stacks = all.filter(c => at(c) === 'M'), near = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))) <= 1;
	return { W, H, from: all.filter(c => at(c) === 'S'), to: all.filter(c => at(c) === 'm'), inside: c => at(c) !== '~', open: c => /[.SMm]/.test(at(c)), scenery: c => at(c) === '#', eyes: c => { const l = stacks.filter(s => near(s, c)); return l.length && stay ? null : l; } };
}
const say = (w, W) => w && { cut: w.cut.map(c => `${c % W},${(c / W) | 0}`), stacks: w.stacks.size };

test('through the trees where the stack has to stay', () => {
	const g = read(['XXXXXXXXX', 'XS..#..mX', 'X.XXXXX.X', 'X...M...X', 'XXXXXXXXX'], true);
	assert.deepStrictEqual(say(wayTo(g), g.W), { cut: ['4,1'], stacks: 0 });
});

test('past the stack where it may go and the wood is thick', () => {
	const g = read(['XXXXXXXXXXXXXXX', 'XS############X', 'X.XXXXXXXXXXX#X', 'X.XXXXXXXXXXX#X', 'X......M.....mX', 'XXXXXXXXXXXXXXX'], false), w = wayTo(g);
	assert.strictEqual(w.stacks.size, 1); assert.strictEqual(w.cut.length, 0);
});

test('a way that needs nothing cuts nothing, and none leaves the country', () => {
	const g = read(['XXXXXX', 'XS..mX', 'XXXXXX'], true); assert.deepStrictEqual(say(wayTo(g), g.W), { cut: [], stacks: 0 });
	const h = read(['XXXXXX', 'XSX~mX', 'X~~~~X', 'XXXXXX'], false); assert.strictEqual(wayTo(h), null);
});

test('nothing may go: null', () => {
	const g = read(['XXXXXX', 'XSXXmX', 'XXXXXX'], false); assert.strictEqual(wayTo(g), null);
	const h = read(['XXXXXXX', 'XS.M.mX', 'XXXXXXX'], true); assert.strictEqual(wayTo(h), null);
});
