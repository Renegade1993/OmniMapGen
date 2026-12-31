/** near-loot.test.js - a start's loose treasure comes as near its castle as on the template's own maps (biome/nearloot.js; S881). On drawn ground, no map is made. */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { nearLoot } = require('../src/biome/nearloot'), { freeTake } = require('../src/biome/freetake'), { heapAt } = require('../src/biome/lootnooks');
const W = 70, H = 30, inside = c => { const x = c % W, y = (c / W) | 0; return x > 0 && y > 0 && x < W - 1 && y < H - 1; }, ground = c => (inside(c) ? 'dt' : null);
const draw = s => () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const thing = (type, x, y) => ({ type, subtype: type, l: 0, x, y, template: { animation: type, mask: ['VA'], visitableFrom: ['+++', '+-+', '+++'] } }), rock = (x, y) => ({ type: 'rock', subtype: 'object', l: 0, x, y, template: { animation: 'r', mask: ['B'] } });
const gate = [6, 14], woods = () => { const l = []; for (let x = 4; x < W - 3; x += 6) for (let y = 4; y < H - 3; y += 6) l.push(rock(x, y), rock(x + 1, y), rock(x, y + 1)); return l; };
const build = () => { const l = woods(); for (let i = 0; i < 24; i++) l.push(thing('treasureChest', 44 + (i % 8) * 3, 7 + 8 * ((i / 8) | 0))); l.push(thing('monster', 60, 26), thing('treasureChest', 61, 26)); return l; };
const take = o => freeTake({ W, H, objects: o, gates: [gate], dry: inside })[0], go = (o, more = {}) => nearLoot({ W, H, objects: o, gates: [gate], ground, road: c => ((c / W) | 0) === 14, aims: { 12: [3000, 150], 20: [9000, 400], 30: [18000, 700] }, rng: draw(4), ...more });

test('chests strewn far off come within reach of the castle, as many as asked; the sum stays, what a stack holds stays, no road and no row', () => {
	const o = build(), was = take(o), held = o[o.length - 1], r = go(o), now = take(o); assert.strictEqual(was.steps[30].value, 0); assert.strictEqual(now.value, was.value); assert.strictEqual(now.kinds.chest.free, was.kinds.chest.free);
	assert.ok(now.steps[12].value >= 1500 && now.steps[20].value >= 7500 && now.steps[30].value >= 16500 && now.steps[30].value <= 19500, JSON.stringify(now.steps)); assert.ok(r.moved >= 11 && r.moved <= 14); assert.deepStrictEqual([held.x, held.y], [61, 26]);
	const on = new Set(o.filter(q => q.type === 'treasureChest').map(q => q.y * W + q.x)); assert.strictEqual(on.size, 25, 'two on one tile'); assert.ok([...on].every(c => ((c / W) | 0) !== 14), 'on the road'); for (const c of on) { const h = heapAt(c, n => n !== c && on.has(n), W, H); assert.ok(h.heap <= 5 && h.row <= 4, JSON.stringify(h)); }
});

test('a castle with little open ground gets its share, and nothing lies behind the castle or is moved where enough lies near', () => {
	const o = build(); for (let y = 1; y < H - 1; y++) if (y < 11 || y > 17) for (let x = 1; x < 36; x++) o.push(rock(x, y)); const tight = take(o), r = go(o), now = take(o); assert.ok(tight.steps[30].walk < 350); assert.ok(now.steps[30].value <= 1.1 * 18000 / 700 * tight.steps[30].walk + 1500, JSON.stringify([now.steps, r]));
	const behind = new Set(); for (let y = 9; y < 14; y++) for (let x = 1; x < 30; x++) behind.add(y * W + x); const p = build(); go(p, { shut: c => behind.has(c) }); assert.ok(p.filter(q => q.type === 'treasureChest').every(q => !behind.has(q.y * W + q.x)));
	const rich = woods(); for (let i = 0; i < 14; i++) rich.push(thing('treasureChest', 8 + (i % 7) * 3, i < 7 ? 12 : 17)); rich.push(thing('treasureChest', 60, 8)); assert.strictEqual(go(rich).moved, 0);
});
