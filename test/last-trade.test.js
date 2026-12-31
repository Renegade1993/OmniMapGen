/**
 * last-trade.test.js - the trade of open dear pieces runs once more after the last passes that take something off (S110, S654; the lead, 2026-12-22): wholepiles.js tradeOpen with `last`, called by generate.js. A shrine or a
 * rock that was a pile's wall is gone by then (Classic 144, four players, seed 4: a major at (49,32) and the shrine at (48,32)). The stacks are creatures there, so their strength is read, never supposed. No map: drawn grounds.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { tradeOpen } = require('../src/biome/wholepiles'), C = require('../src/biome/content'), { displacePickups } = require('../src/biome/plan'), { footprintBlock } = C;
const W = 30, H = 30, at = (x, y) => y * W + x, ALL = ['+++', '+-+', '+++'], ROCK = { animation: 'rock', mask: ['B'] }, CHEST = { animation: 'AVTchst0', mask: ['A'], visitableFrom: ALL }, MON = { animation: 'AVWmrnd0', mask: ['A'], visitableFrom: ALL };
const KNOWN = { imp: { aiValue: 50, advMin: 20 }, giant: { aiValue: 3000, advMin: 1 }, dragon: { aiValue: 5003, advMin: 4 } }, worth = m => C.stackWorth(KNOWN[m.subtype], m.options && m.options.amount);

/** A major at (14,15) with a side open to the west and no stack near; a chest at (25,7) in the ring of a stack at (24,8), walled past that ring. */
const run = ({ dear = 'randomArtifactMajor', stack = ['giant', 10], opts = {}, more, chestAt = [25, 7], tall = false } = {}) => {
	const objects = [], put = (type, x, y, template, subtype = 'object', options) => { const o = { type, subtype, x, y, l: 0, template, options }; objects.push(o); return o; };
	const [dx, dy] = [chestAt[0] - 25, chestAt[1] - 7], piece = put(dear, 14, 15, tall ? { ...CHEST, mask: ['VV', 'VA'] } : CHEST, dear === 'artifact' ? 'centaurAxe' : 'object');
	for (const [x, y] of [[13, 14], [14, 14], [15, 14], [15, 15], [15, 16], [13, 16], [14, 16]]) put('rock', x, y, ROCK);
	put('monster', 24 + dx, 8 + dy, MON, stack[0], { amount: stack[1] }); const chest = put('treasureChest', 25 + dx, 7 + dy, CHEST);
	for (const [x, y] of [[24, 6], [25, 6], [26, 6], [26, 7], [26, 8]]) if (y + dy >= 0) put('rock', x + dx, y + dy, ROCK);
	const plan = { objects, zone: new Int32Array(W * H), p: {} }; if (more) more({ objects, plan, piece, chest, put });
	const r = tradeOpen(plan, W, H, 0, { last: true, worth, ...opts }); return { r, moved: piece.x !== 14 || piece.y !== 15, chest: [chest.x, chest.y], piece: [piece.x, piece.y] };
};

test('at the end an open dear piece with no stack near trades too; the first run leaves it to the flyer guard', () => {
	const now = run(); assert.deepStrictEqual([now.moved, now.piece, now.chest, now.r.open, now.r.traded, now.r.left], [true, [25, 7], [14, 15], 1, 1, 0]);
	assert.strictEqual(run({ opts: { last: false } }).moved, false);
	process.env.VMAPGEN_LAST_TRADE = '0'; try { assert.strictEqual(run().moved, false); } finally { delete process.env.VMAPGEN_LAST_TRADE; }
});

test('the partner\'s stack has to be worth the piece: a weak one, or one whose strength nobody knows, takes no trade and the piece is counted as left', () => {
	for (const stack of [['imp', 20], ['giant', 2], ['nobodyKnows', 500]]) { const x = run({ stack }); assert.deepStrictEqual([x.moved, x.r.open, x.r.left], [false, 1, 1], stack.join(' ')); }
	assert.strictEqual(run({ stack: ['giant', 3] }).moved, true, '9,000 before a major: the sizing rule posts 6,600 at the least');
	assert.strictEqual(run({ dear: 'randomArtifactRelic', stack: ['giant', 11] }).moved, false, '33,000 before a relic: the sizing rule posts 39,000 at the least'); assert.strictEqual(run({ dear: 'randomArtifactRelic', stack: ['giant', 14] }).moved, true);
	assert.strictEqual(run({ opts: { worth: null } }).moved, false, 'with no way to tell the strength, no trade');
});

test('a stack with no count written has the least the game rolls for its creature', () => {
	assert.strictEqual(C.stackWorth(KNOWN.dragon, undefined), 20012); assert.strictEqual(C.stackWorth(KNOWN.dragon, 2), 10006); assert.strictEqual(C.stackWorth(undefined, 9), 0); assert.strictEqual(C.stackWorth({ aiValue: 90 }, undefined), 0);
	assert.strictEqual(run({ stack: ['dragon', undefined] }).moved, true); assert.strictEqual(run({ stack: ['imp', undefined] }).moved, false);
});

test('what is left open is named', () => {
	assert.deepStrictEqual(run({ stack: ['imp', 1] }).r.names, ['randomArtifactMajor (14,15)']); assert.deepStrictEqual(run().r.names, []);
	const jail = experience => run({ dear: 'prison', more: g => { g.piece.options = { experience }; } }).r; assert.deepStrictEqual(jail(90000).names, ['prison (14,15)']); assert.strictEqual(jail(5000).open, 0, 'a small prison is no dear piece');
});

test('what the sizing rule asks for a dear piece: the least guard it would post', () => {
	assert.strictEqual(C.dearNeed({ type: 'randomArtifactMajor' }, {}), 6600); assert.strictEqual(C.dearNeed({ type: 'artifact' }, {}), 10200); assert.strictEqual(C.dearNeed({ type: 'randomArtifactRelic' }, {}), 39000);
	assert.ok(C.dearNeed({ type: 'randomArtifactRelic' }, { monsterStrength: 1 }) > 39000, 'stronger monsters, a stronger guard'); assert.strictEqual(C.dearNeed({ type: 'treasureChest' }, {}), Infinity);
});

test('a tile under a picture, a tile too near the edge for the piece\'s picture, and an artifact a hut asks for are left alone', () => {
	assert.strictEqual(run({ more: g => { g.plan.hiddenPickups = new Set([g.chest]); } }).moved, false, 'the chest lies under a picture');
	assert.strictEqual(run({ chestAt: [25, 0] }).moved, true, 'a one-tile picture fits the top row'); assert.strictEqual(run({ chestAt: [25, 0], tall: true }).moved, false, 'a two-tile picture does not');
	const hut = g => g.put('seerHut', 5, 5, CHEST, 'object', { quest: { limiter: { artifacts: ['core:centaurAxe'] } } });
	assert.strictEqual(run({ dear: 'artifact' }).moved, true); const asked = run({ dear: 'artifact', more: hut }); assert.deepStrictEqual([asked.moved, asked.r.open], [false, 0]);
});

test('the pickups the displacing pass leaves under a picture are named for it', () => {
	const objects = [], blocked = new Uint8Array(W * H), put = (type, x, y, t) => { const o = { type, subtype: 'object', x, y, l: 0, template: t }; objects.push(o); footprintBlock(t, x, y, 0, W, H, blocked); return o; };
	put('randomMonsterLevel3', 10, 10, MON); const chest = put('treasureChest', 9, 10, CHEST); for (let y = 7; y <= 13; y++) for (let x = 7; x <= 13; x++) if (!blocked[at(x, y)]) put('rock', x, y, ROCK);
	const plan = { objects, zone: new Int32Array(W * H), p: {} }, r = displacePickups([plan], W, H, blocked); assert.strictEqual(r.left, 1); assert.ok(plan.hiddenPickups.has(chest));
});

test('generate.js runs it after the passes that take something off, and before the huts choose what they ask for', () => {
	const s = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), i = s.indexOf('tradeOpen('), after = t => { const k = s.indexOf(t); assert.ok(k > 0, t); return i > k; };
	assert.ok(i > 0, 'called'); for (const t of ['whose picture crossed the top or left edge', 'the same building within its gap of another taken off', 'taken off at the end: ']) assert.ok(after(t), t);
	assert.ok(!after('placeQuestArtifacts({'));
});

test('a Pandora\'s box trades where the stack is worth the reward, one of creatures or spells where it is worth the median guard of a box', () => {
	const box = (reward, stack) => run({ dear: 'pandoraBox', stack, more: g => { g.piece.options = { rewardable: { info: [{ reward }] } }; } }).moved;
	assert.strictEqual(box({ heroExperience: 15000 }, ['giant', 10]), true, '30,000 before 18,000'); assert.strictEqual(box({ heroExperience: 30000 }, ['giant', 10]), false, '30,000 before 36,000');
	assert.strictEqual(box({ creatures: [{ type: 'giant', amount: 4 }] }, ['giant', 6]), false, '18,000 before 21,000'); assert.strictEqual(box({ creatures: [{ type: 'giant', amount: 4 }] }, ['giant', 7]), true);
});

test('generate.js runs it on every layout, a template\'s too, and knows the worth of a stack kept as a level', () => {
	const s = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), i = s.indexOf("wholepiles').tradeOpen("), part = s.slice(s.lastIndexOf('plans.forEach', i), i);
	assert.ok(!/freeLayout/.test(part)); assert.ok(/levelStrengths\(\)/.test(s.slice(i - 1500, i)));
});

test('on a template a land of the same kind lends the place, a start\'s land never', () => {
	const two = (a, b) => run({ more: g => { for (let c = 0; c < W * H; c++) g.plan.zone[c] = c % W < 20 ? 0 : 1; g.plan.zoneMeta = [{ spec: { type: a } }, { spec: { type: b } }]; } }).moved;
	assert.strictEqual(two('treasure', 'treasure'), true); assert.strictEqual(two('treasure', 'junction'), false); assert.strictEqual(two('playerStart', 'playerStart'), false); assert.strictEqual(two('treasure', 'playerStart'), false);
	assert.strictEqual(run({ more: g => { for (let c = 0; c < W * H; c++) g.plan.zone[c] = c % W < 20 ? 0 : 1; } }).moved, false, 'a free layout keeps to the land');
});

// S829: a campfire came to lie in a snow field, where it has no picture (R130)
test('a campfire is no partner where the dear piece lies on snow', () => {
	const fire = g => { g.chest.type = 'campfire'; }; assert.strictEqual(run({ more: fire }).moved, true);
	assert.strictEqual(run({ more: g => { fire(g); g.plan.noFire = c => c === at(14, 15); } }).moved, false); assert.strictEqual(run({ more: g => { g.plan.noFire = () => true; } }).moved, true, 'a chest may lie there');
});
