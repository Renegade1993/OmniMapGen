// The stack that alone holds a step between two lands shut (stepguard.js, S728): on an open field nothing else parts them.
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { stepsHeld, holdsFrom } = require('../src/biome/stepguard'), { OCCUPIED } = require('../src/biome/content');
const W = 16, H = 12, tpl = { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, mon = (x, y) => ({ type: 'randomMonsterLevel4', l: 0, x, y, template: tpl });
// two lands, the line between columns 7 and 8; rock on it but for the gap of rows 5 and 6
const build = (monsters, openings = []) => { const zone = new Int16Array(W * H), blocked = new Uint8Array(W * H); for (let c = 0; c < W * H; c++) { zone[c] = c % W > 7 ? 1 : 0; const y = (c / W) | 0; if ((c % W === 7 || c % W === 8) && y !== 5 && y !== 6) blocked[c] |= OCCUPIED; } for (const m of monsters) blocked[m.y * W + m.x] |= OCCUPIED; return [{ zone, objects: monsters, openings }, 0, W, H, blocked]; };

test('the stack in the gap holds it, on the line or one tile off it; it may go only where it still does', () => {
	for (const x of [8, 9]) { const g = mon(x, 5), held = stepsHeld(...build([g]), g); assert.ok(held.length >= 2, `${held.length} steps from (${x},5)`); assert.ok(holdsFrom(held, 8, 6, W) && holdsFrom(held, 7, 5, W)); assert.ok(!holdsFrom(held, 10, 6, W) && !holdsFrom(held, 8, 8, W)); }
});
test('nothing is held where another stack holds it too, where the link is open by the plan, or away from the line', () => {
	const g = mon(8, 5); assert.strictEqual(stepsHeld(...build([g, mon(7, 6)]), g).length, 0);
	assert.strictEqual(stepsHeld(...build([g], [{ a: 1, b: 0, guarded: false }]), g).length, 0); assert.ok(stepsHeld(...build([g], [{ a: 1, b: 0, guarded: true }]), g).length > 0); assert.ok(stepsHeld(...build([g], [{ a: 1, b: 0, guarded: false, kind: 'portal' }]), g).length > 0);
	const far = mon(12, 5); assert.strictEqual(stepsHeld(...build([far]), far).length, 0);
});
test('what a stack watches: the pile in its ring and the door it stands before, not what lies farther', () => {
	const { watchedBy } = require('../src/biome/stepguard'), g = mon(5, 5), pile = { type: 'resource', l: 0, x: 6, y: 6, template: tpl }, away = { type: 'resource', l: 0, x: 8, y: 5, template: tpl }, mine = { type: 'mine', l: 0, x: 4, y: 3, template: { mask: ['A'], visitableFrom: ['---', '+-+', '+++'] } }, wood = { type: 'pineTrees', l: 0, x: 4, y: 5, template: { mask: ['B'] } };
	const w = watchedBy({ objects: [g, pile, away, mine, wood] }, 0, g); assert.strictEqual(w.length, 2); assert.deepStrictEqual(w[0].map(([x, y]) => [x, y]), [[6, 6]]); assert.ok(w[1].every(([x, y]) => y === 4 && x >= 3 && x <= 5));
});
