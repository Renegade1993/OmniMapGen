'use strict';
// S956: no start is shut in by a fight, whichever pass stood the stack there (biome/startfree.js).
const { test } = require('node:test');
const assert = require('node:assert');
const { freeStarts } = require('../src/biome/startfree');

const W = 72, H = 72;
const one = (type, x, y, extra = {}) => ({ type, subtype: type, x, y, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, ...extra });
const town = (x, y, owner) => one('town', x, y, { options: owner ? { owner } : {} });
// a corridor three tiles high from x = 0 to 71; everything else is rock
const corridor = c => { const y = (c / W) | 0; return y >= 9 && y <= 11; };
const run = objects => freeStarts({ W, H, objects, li: 0, ground: corridor, zone: () => 0, level: o => Number((/Level(\d)/.exec(o.type) || [])[1] || 0) });

test('a stack shutting a start in goes; one far down the way stays', () => {
	const near = one('randomMonsterLevel3', 10, 10), far = one('randomMonsterLevel5', 68, 10);
	const objects = [town(1, 10, 'red'), near, far];
	const out = run(objects);
	assert.deepStrictEqual([out.gone, out.shut, objects.includes(near), objects.includes(far)], [1, 0, false, true]);
});

test('a start reaches its own zone\'s other town: both stacks in the way go', () => {
	const a = one('randomMonsterLevel3', 62, 10), b = one('randomMonsterLevel4', 66, 10);
	const objects = [town(1, 10, 'red'), a, b, town(70, 10)];
	const out = run(objects);
	assert.deepStrictEqual([out.gone, out.shut, objects.filter(o => /Monster/.test(o.type)).length], [2, 0, 0]);
});

// the Reviewer, finding 26
test('the only way out is also a relic\'s only guard: the stack moves and still guards it', () => {
	const stack = one('randomMonsterLevel5', 10, 10), relic = one('randomArtifactRelic', 11, 10);
	const objects = [town(1, 10, 'red'), stack, relic];
	const out = run(objects);
	assert.deepStrictEqual([out.moved, out.gone, out.shut], [1, 0, 0]);
	assert.ok(objects.includes(relic) && Math.abs(stack.x - relic.x) <= 1 && Math.abs(stack.y - relic.y) <= 1);
});

test('a town walled in on every side with a stack inside keeps its stack', () => {
	const stack = one('randomMonsterLevel3', 6, 10);
	const objects = [town(3, 10, 'red'), stack, one('rocks', 9, 9), one('rocks', 9, 10), one('rocks', 9, 11)];
	const out = run(objects);
	assert.deepStrictEqual([out.gone, out.shut, objects.includes(stack)], [0, 1, true]);
});

test('walls shut it: nothing is taken', () => {
	const stack = one('randomMonsterLevel3', 40, 10);
	const objects = [town(1, 10, 'red'), one('rocks', 8, 9), one('rocks', 8, 10), one('rocks', 8, 11), stack];
	const out = run(objects);
	assert.deepStrictEqual([out.gone, out.shut, objects.includes(stack)], [0, 1, true]);
});

// the player, S781: no start walks to another start's town without a fight; on a planned map (apart) the stack between two of them stays (S972)
test('on a planned map the stack between two players\' castles stays, though both are short of ground; elsewhere it goes', () => {
	const make = () => { const between = one('randomMonsterLevel3', 8, 10); return { between, objects: [town(1, 10, 'red'), between, town(16, 10, 'blue'), one('rocks', 20, 9), one('rocks', 20, 10), one('rocks', 20, 11)] }; }, go = apart => { const { between, objects } = make(); freeStarts({ W, H, objects, li: 0, ground: corridor, zone: c => (c % W < 9 ? 0 : 1), level: () => 3, apart }); return objects.includes(between); };
	assert.strictEqual(go(true), true); assert.strictEqual(go(false), false);
});
