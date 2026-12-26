/**
 * open-trade.test.js - on Classic a dear piece left open past its stack trades places with a guarded cheap one (S110, S654; the lead, 2026-12-22; wholepiles.js tradeOpen). The run at the end is last-trade.test.js. No map:
 * small drawn grounds.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const wholepiles = require('../src/biome/wholepiles');
const { footprintBlock } = require('../src/biome/content');

const W = 30, H = 30, at = (x, y) => y * W + x, ALL = ['+++', '+-+', '+++'];
const ROCK = { animation: 'rock', mask: ['B'] }, CHEST = { animation: 'AVTchst0', mask: ['A'], visitableFrom: ALL }, MON = { animation: 'AVWmrnd0', mask: ['A'], visitableFrom: ALL };
const ground = () => {
	const blocked = new Uint8Array(W * H), objects = [], put = (type, x, y, template) => { const o = { type, x, y, l: 0, template, subtype: 'object' }; objects.push(o); footprintBlock(template, x, y, 0, W, H, blocked); return o; };
	return { blocked, objects, put, rocks: list => { for (const [x, y] of list) put('rock', x, y, ROCK); }, plan: { objects, zone: new Int32Array(W * H), biomeTerrain: ['gr'], roadCells: new Set(), p: {} } };
};
const without = (name, fn) => { process.env[name] = '0'; try { return fn(); } finally { delete process.env[name]; } };

/** A stack at (12,15), its ring's tile (13,15) the way in to a dear piece at (14,15), rock round it but for (15,16), the tile a road pass opened; and a chest in the ring of a stack at (24,8), walled past that ring. */
const open = ({ dear = 'randomArtifactMajor', guard = true, wall = [[24, 6], [25, 6], [26, 6], [26, 7], [26, 8]], more, known = ['giant', 5] } = {}) => {
	const g = ground(); if (guard) g.put('randomMonsterLevel5', 12, 15, MON); g.plan.objectPools = { guards: [{ id: 'giant', aiValue: 3000, advMin: 1 }, { id: 'imp', aiValue: 50, advMin: 20 }] }; const piece = g.put(dear, 14, 15, CHEST); g.rocks([[13, 14], [14, 14], [15, 14], [15, 15], [13, 16], [14, 16]]);
	const stack = g.put('randomMonsterLevel5', 24, 8, MON); if (known) { stack.guardCreature = known[0]; stack.options = { amount: known[1] }; } const chest = g.put('treasureChest', 25, 7, CHEST); g.rocks(wall); if (more) more(g);
	const before = g.blocked.slice(), n = g.objects.length, r = wholepiles.tradeOpen(g.plan, W, H, 0);
	assert.deepStrictEqual(g.blocked, before, 'the same tiles stay taken'); assert.strictEqual(g.objects.length, n, 'no loot comes or goes');
	return { r, piece: [piece.x, piece.y], chest: [chest.x, chest.y] };
};
const HOME = [14, 15], AWAY = [25, 7], left = type => ({ open: 1, traded: 0, left: 1, names: [`${type} (14,15)`] }), LEFT = left('randomArtifactMajor');

test('a dear piece open past its stack trades places with a guarded cheap one', () => {
	const now = open(); assert.deepStrictEqual([now.piece, now.chest, now.r], [AWAY, HOME, { open: 1, traded: 1, left: 0, names: [] }]);
	const off = without('VMAPGEN_OPEN_TRADE', open); assert.deepStrictEqual([off.piece, off.r.open], [HOME, 0]);
	const over = open({ more: g => { g.put('treasureChest', 15, 16, CHEST); } }); assert.deepStrictEqual([over.piece, over.r.traded], [AWAY, 1], 'reached over a chest nothing guards');
});

test('it stays where no closed place is to be had, or where it is not open', () => {
	assert.deepStrictEqual(open({ wall: [[24, 6], [25, 6], [26, 6], [26, 7]] }).r, LEFT, 'the chest has a side past the ring');
	assert.deepStrictEqual(open({ more: g => { for (const [x, y] of [[24, 7], [25, 8]]) g.put('rock', x, y, ROCK); } }).r, LEFT, 'the chest is walled in: nobody would reach the piece there');
	assert.deepStrictEqual(open({ more: g => { g.plan.zone[at(25, 7)] = 1; } }).r, LEFT, 'another area\'s chest');
	assert.deepStrictEqual(open({ dear: 'pandoraBox' }).r, left('pandoraBox'), 'a box stays: its guard is sized for it');
	assert.strictEqual(open({ more: g => g.put('rock', 15, 16, ROCK) }).r.open, 0, 'not open');
	assert.strictEqual(open({ guard: false }).r.open, 0, 'no stack is near: guardhigh.js posts one');
});

test('no trade under a stack weaker than the least guard the sizing rule posts, or one whose creature is not chosen yet: the last run judges that one (generate.js)', () => {
	assert.strictEqual(open({ known: ['imp', 36] }).r.traded, 0, '1,800 before a major is no guard'); assert.strictEqual(open({ known: null }).r.traded, 0, 'a stack the game still has to roll'); assert.strictEqual(open({ known: ['imp', undefined] }).r.traded, 0);
	assert.strictEqual(open({ known: ['giant', 3] }).r.traded, 1); assert.strictEqual(open({ dear: 'randomArtifactRelic', known: ['giant', 10] }).r.traded, 0); assert.strictEqual(open({ dear: 'randomArtifactRelic', known: ['giant', 13] }).r.traded, 1);
});
