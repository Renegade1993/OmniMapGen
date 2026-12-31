const test = require('node:test');
const assert = require('node:assert');
const { woodLimits } = require('../src/biome/woodlimits');

const W = 12, box = (x0, y0, w, h) => { const out = []; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) out.push(y * W + x); return out; };

test('a tree picture that would close a box of 4 by 3 past the most is refused', () => {
	const L = woodLimits({ W, H: 12, hedge: 0, lump: 100 });
	L.add('AVLtree1.def', box(1, 1, 4, 2));
	assert.strictEqual(L.over('avltr000.def', box(1, 3, 3, 1)), false);
	assert.strictEqual(L.over('avltr000.def', box(1, 3, 4, 1)), true);
	assert.strictEqual(L.over('AVLrock1.def', box(1, 3, 4, 1)), false);
	assert.strictEqual(L.read().hedged, 0);
});

test('a mountain picture that would grow a lump past the most is refused; one over tiles already there is not', () => {
	const L = woodLimits({ W, H: 12, hedge: 0, lump: 6 });
	L.add('AVLmtdr1.def', box(0, 0, 3, 2));
	assert.strictEqual(L.over('AVLmtdr2.def', box(3, 2, 1, 1)), true);
	assert.strictEqual(L.over('AVLmtdr2.def', box(6, 6, 3, 2)), false);
	assert.strictEqual(L.over('AVLmtdr2.def', box(0, 0, 2, 2)), false);
	assert.strictEqual(L.read().largest, 6);
});
