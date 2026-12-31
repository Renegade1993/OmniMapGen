/**
 * start-take-moves.test.js - the starts' takes are evened by moving loot, and what is added is little and lies apart (plan.js evenStartTakes; S754C, 2026-12-24: up to 120 chests and piles a run paved a start in rows). Drawn
 * ground, no map: two starts side by side, a rich one with chests in a block and a poor one with a few piles of wood.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { evenStartTakes, changeTakes, evenFull } = require('../src/biome/plan'), { footprintBlock, blockingCells } = require('../src/biome/content'), { xorshift } = require('../src/wfc/solver'), { OBJECT_TEMPLATES } = require('../src/stitch/zones');
const W = 72, H = 72, ONE = { animation: 'AVTchst0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] };

function ground({ chests, woods }) {
	const objects = [], blocked = new Uint8Array(W * H), zone = new Int32Array(W * H); for (let c = 0; c < W * H; c++) zone[c] = c % W < 36 ? 0 : 1;
	const put = (type, subtype, x, y, template, options = {}) => { const o = { instanceName: `${type}_${objects.length}`, type, subtype, x, y, l: 0, template, options }; objects.push(o); footprintBlock(template, x, y, 0, W, H, blocked); return o; };
	for (let y = 0; y < H; y++) put('rock', 'object', 36, y, { animation: 'rock', mask: ['B'] });     // a wall between the two
	put('town', 'castle', 18, 36, OBJECT_TEMPLATES.randomTown, { owner: 'red' }); put('town', 'castle', 54, 36, OBJECT_TEMPLATES.randomTown, { owner: 'blue' });
	for (let k = 0; k < chests; k++) put('treasureChest', 'object', 4 + k % 8, 50 + ((k / 8) | 0), ONE);
	for (let k = 0; k < woods; k++) put('resource', 'wood', 42 + (k % 8) * 3, 50 + ((k / 8) | 0) * 3, ONE);
	return { plan: { objects, zone, p: {}, playerStarts: [] }, blocked };
}
const loot = p => p.objects.filter(o => /^(resource|randomResource|treasureChest)$/.test(o.type)), side = (p, b) => loot(p).filter(o => (o.x > 36) === b);
const worth = list => list.reduce((s, o) => s + (o.type === 'treasureChest' ? 1500 : o.type === 'randomResource' ? 750 : 300), 0);

test('chests go over to the poor start, none is lost, few are added and nothing new touches a pickup', () => {
	const { plan, blocked } = ground({ chests: 32, woods: 10 }), before = new Set(loot(plan).map(o => `${o.x},${o.y}`)), n = loot(plan).length;
	const line = evenStartTakes([plan], W, H, blocked, xorshift(7)); assert.match(line, /brought from a richer start/);
	assert.ok(loot(plan).length >= n && loot(plan).length <= n + 12, `${n} before, ${loot(plan).length} after`);
	const a = worth(side(plan, false)), b = worth(side(plan, true)); assert.ok(Math.min(a, b) / Math.max(a, b) >= 0.8, `${a} against ${b}`);
	for (const o of loot(plan).filter(q => !before.has(`${q.x},${q.y}`))) { assert.ok(!loot(plan).some(q => q !== o && Math.max(Math.abs(q.x - o.x), Math.abs(q.y - o.y)) <= 1), `${o.x},${o.y} lies beside a pickup`); assert.ok(blocked[o.y * W + o.x]); }
	assert.strictEqual(new Set(loot(plan).map(o => `${o.x},${o.y}`)).size, loot(plan).length, 'no two on one tile');
});

test('a second run adds nothing past the twelve of both runs together', () => {
	const { plan, blocked } = ground({ chests: 3, woods: 0 }); plan.objects.push({ type: 'mine', subtype: 'goldMine', x: 10, y: 30, l: 0, template: { animation: 'm', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, options: {} }, ...Array.from({ length: 9 }, (_, k) => ({ type: 'mine', subtype: 'goldMine', x: 6 + k * 3, y: 26, l: 0, template: { animation: 'm', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, options: {} })));
	for (let run = 0; run < 3; run++) evenStartTakes([plan], W, H, blocked, xorshift(9 + run)); assert.ok(loot(plan).length <= 3 + 12, `${loot(plan).length}`); assert.ok(loot(plan).length > 3);
});

test('a chest and a pile of wood change places, and three piles of wood stay', () => {
	const mk = (type, subtype, x) => ({ type, subtype, x, y: 5, l: 0, template: ONE }), A = Array.from({ length: 20 }, (_, k) => mk('treasureChest', 'object', k)), B = Array.from({ length: 6 }, (_, k) => mk('resource', 'wood', 40 + k)), v = o => (o.type === 'treasureChest' ? 1500 : 300);
	const takes = [{ l: 0, value: 30000, free: A.slice() }, { l: 0, value: 1800, free: B.slice() }], pairs = changeTakes([{ objects: [...A, ...B] }], takes, v, o => blockingCells(o.template, o.x, o.y).length === 1, 0.85);
	assert.strictEqual(pairs, 3); assert.strictEqual(takes[1].free.filter(o => o.subtype === 'wood').length, 3); assert.strictEqual(takes[1].value, 1800 + 3 * 1200); assert.strictEqual(takes[0].free.length, 20);
});

test('where no pile helps any more a free minor artifact goes over, never a major (S754T)', () => {
	const mk = (type, subtype, x) => ({ type, subtype, x, y: 5, l: 0, template: ONE }), v = o => ({ resource: 300, randomArtifactMinor: 10000, randomArtifactMajor: 20000 })[o.type], one = o => blockingCells(o.template, o.x, o.y).length === 1;
	const go = kind => { const A = [mk(kind, 'object', 1), mk(kind, 'object', 2)], B = Array.from({ length: 6 }, (_, k) => mk('resource', 'gold', 40 + k)), takes = [{ l: 0, value: 9000 + A.length * v(A[0]), free: A.slice() }, { l: 0, value: 14700, free: B.slice() }]; changeTakes([{ objects: [...A, ...B] }], takes, v, one, 0.85); return takes; };
	const now = go('randomArtifactMinor'), [a, b] = now.map(e => e.value); assert.deepStrictEqual([a, b], [19300, 24400]); assert.strictEqual(now[1].free.filter(o => o.type === 'randomArtifactMinor').length, 1); assert.strictEqual(now[0].free.length + now[1].free.length, 8);
	assert.deepStrictEqual(go('randomArtifactMajor').map(e => e.value), [49000, 14700]);
});

test('a start with no tile clear of its pickups takes pieces beside one that lies alone: pairs, no rows (S754T)', () => {
	const { plan, blocked } = ground({ chests: 24, woods: 0 }), add = (type, subtype, x, y, template) => { const o = { instanceName: `${type}_${x}_${y}`, type, subtype, x, y, l: 0, template, options: {} }; plan.objects.push(o); footprintBlock(template, x, y, 0, W, H, blocked); };
	const inBox = (x, y) => x >= 44 && x <= 61 && y >= 37 && y <= 51;
	for (let y = 0; y < H; y++) for (let x = 37; x < W; x++) if (!inBox(x, y)) add('rock', 'object', x, y, { animation: 'rock', mask: ['B'] });
	for (let y = 38; y <= 50; y += 3) for (let x = 45; x <= 60; x += 3) add('resource', 'wood', x, y, ONE);
	const was = side(plan, true).length, beside = o => loot(plan).filter(q => q !== o && Math.max(Math.abs(q.x - o.x), Math.abs(q.y - o.y)) <= 1).length; evenStartTakes([plan], W, H, blocked, xorshift(7));
	const mine = side(plan, true); assert.ok(mine.length > was, `${was} pieces before, ${mine.length} after`); assert.ok(mine.some(o => beside(o) === 1), 'the premise: a pair was needed'); assert.ok(mine.every(o => beside(o) <= 1), 'never a row');
});

test('a wagon a hero comes into from some sides only stays where it was laid', () => {
	const WAGON = { animation: 'wagon', mask: ['VA'], visitableFrom: ['---', '+++', '+++'] }, { plan, blocked } = ground({ chests: 0, woods: 10 }), wagons = [];
	for (let k = 0; k < 36; k++) { const o = { instanceName: `w${k}`, type: 'treasureChest', subtype: 'lostWagon', x: 6 + 2 * (k % 12), y: 44 + 3 * ((k / 12) | 0), l: 0, template: WAGON, options: {} }; plan.objects.push(o); footprintBlock(WAGON, o.x, o.y, 0, W, H, blocked); wagons.push([o, o.x, o.y]); }
	for (let run = 0; run < 2; run++) evenStartTakes([plan], W, H, blocked, xorshift(5 + run)); for (const [o, x, y] of wagons) assert.deepStrictEqual([o.x, o.y], [x, y]);
});

test('how full a start may be follows the map\'s side', () => assert.deepStrictEqual([36, 72, 108, 144, 252].map(evenFull), [20, 37, 55, 64, 64]));

test('pieces that lie too thick near a town go farther out: none is lost, none touches another', () => {
	const { plan, blocked } = ground({ chests: 0, woods: 20 });
	for (let k = 0; k < 60; k++) { const o = { instanceName: `c${k}`, type: 'treasureChest', subtype: 'object', x: 8 + k % 12, y: 41 + ((k / 12) | 0), l: 0, template: ONE, options: {} }; plan.objects.push(o); footprintBlock(ONE, o.x, o.y, 0, W, H, blocked); }
	const n = loot(plan).length, close = () => side(plan, false).filter(o => Math.max(Math.abs(o.x - 16), Math.abs(o.y - 37)) <= 25).length, was = close(), line = evenStartTakes([plan], W, H, blocked, xorshift(3));
	assert.match(line, /laid farther out/); assert.ok(close() < was && close() <= 43 + 3, `${was} near before, ${close()} after`); assert.ok(loot(plan).length >= n); assert.strictEqual(new Set(loot(plan).map(o => `${o.x},${o.y}`)).size, loot(plan).length);
	assert.ok(side(plan, false).filter(o => Math.max(Math.abs(o.x - 16), Math.abs(o.y - 37)) <= 13).length >= 15, 'the ground before the gate keeps its share');
});

test('a chest brought from the cave to a start above is on the list to write', () => {
	const s = require('fs').readFileSync(require('path').join(__dirname, '../src/main/generate.js'), 'utf8');
	assert.match(s, /const still = new Set\(views\.flatMap\(v => v\.objects\)\);/); assert.match(s, /objects\.filter\(o => !gone\.has\(o\) \|\| still\.has\(o\)\)/);
});

test('the guards on the last road steps are posted before the takes are evened the second time', () => {
	const s = require('fs').readFileSync(require('path').join(__dirname, '../src/main/generate.js'), 'utf8'), g = s.indexOf('guardBreaches({'), t = s.indexOf('evenStartTakes(views');
	assert.ok(g > 0 && t > g); assert.strictEqual(s.split('guardBreaches({').length, 2);
});

test('a wagon a hero comes into from some sides only stays where it was laid', () => {
	const WAGON = { animation: 'wagon', mask: ['VA'], visitableFrom: ['---', '+++', '+++'] }, { plan, blocked } = ground({ chests: 0, woods: 10 }), wagons = [];
	for (let k = 0; k < 36; k++) { const o = { instanceName: `w${k}`, type: 'treasureChest', subtype: 'lostWagon', x: 6 + 2 * (k % 12), y: 44 + 3 * ((k / 12) | 0), l: 0, template: WAGON, options: {} }; plan.objects.push(o); footprintBlock(WAGON, o.x, o.y, 0, W, H, blocked); wagons.push([o, o.x, o.y]); }
	for (let run = 0; run < 2; run++) evenStartTakes([plan], W, H, blocked, xorshift(5 + run)); for (const [o, x, y] of wagons) assert.deepStrictEqual([o.x, o.y], [x, y]);
});


// the late evening asks what stands: the scenery a road pass cleared is still on the list to be written, and a wall that is gone would hide a start's own loot from it (S754T, 2026-12-25)
test('loot behind a wall the road has cleared counts for its start (linefill.js standing)', () => {
	const { standing } = require('../src/biome/linefill'), run = all => {
		const { plan } = ground({ chests: 16, woods: 0 });
		for (let k = 0; k < 16; k++) plan.objects.push({ instanceName: `r${k}`, type: 'treasureChest', subtype: 'object', x: 44 + k % 8, y: 50 + ((k / 8) | 0), l: 0, template: ONE, options: {} });
		for (let y = 48; y <= 53; y++) for (let x = 42; x <= 53; x++) if (y === 48 || y === 53 || x === 42 || x === 53) plan.objects.push({ instanceName: `w${x}_${y}`, type: 'rock', subtype: 'object', x, y, l: 0, template: { animation: 'rock', mask: ['B'] }, options: {} });
		const objects = plan.objects.slice(), gathered = new Set(objects), door = plan.objects.find(o => o.type === 'rock' && o.x === 47 && o.y === 48); plan.objects = plan.objects.filter(o => o !== door);
		const view = { ...plan, objects: all ? objects.slice() : standing(objects, [plan], gathered) }, blocked = new Uint8Array(W * H), n = loot(view).length; for (const o of view.objects) footprintBlock(o.template, o.x, o.y, 0, W, H, blocked);
		assert.strictEqual(view.objects.includes(door), all); const line = evenStartTakes([view], W, H, blocked, xorshift(7)); return { line, more: loot(view).length - n, gone: loot(view).filter(o => o.x > 36).length - 16 };
	};
	const now = run(false), old = run(true); assert.ok(old.more > 0 || old.gone > 0, `the old list sees a wall there and evens a start that lacks nothing: ${JSON.stringify(old)}`); assert.deepStrictEqual([now.more, now.gone], [0, 0], now.line || '');
});
test('the export hands the late evening what stands, not its own list (generate.js)', () => {
	const s = require('fs').readFileSync(require('path').join(__dirname, '../src/main/generate.js'), 'utf8'), t = s.indexOf('evenStartTakes(views'), v = s.lastIndexOf('views = plans.map(', t); assert.ok(v > 0 && t > v);
	assert.match(s.slice(v - 120, v + 120), /standing\(objects, plans, gathered\)/);
});
