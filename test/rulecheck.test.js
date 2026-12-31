/**
 * rulecheck.test.js - the one check of the map rules on the written map (S781, December 26th, 2026: "Why do we not have a universal flagging algorithm that triggers whenever a map building rule is broken"). Each rule is
 * asked on a small map written as a file and read back, broken in one place and kept in another. The first case is the window the player ringed that day ("one that terminates on the road dead-end style"): map 649725916, the
 * sawmill's road from (18,90), its last tiles on the river's.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { checkMap, linesOf, RULES } = require('../src/rulecheck'), { serializeVmap } = require('../src/exporter/vmapWriter'), { testTmp } = require('./_vcmi');

const ALL = ['+++', '+-+', '+++'], ONE = { animation: 'none', mask: ['A'], visitableFrom: ALL }, ROAD = 'pc1-', RIVER = 'ri1-';
/** A map of 36 by 36 snow tiles: what stands at a tile ('x,y' -> layers), the objects; checked by some rules or all but the pictures. */
function check({ tiles = {}, objects = [], only, side = null, ground = 'sn50_' }) {
	const rows = Array.from({ length: 36 }, (_, y) => Array.from({ length: 36 }, (_, x) => { const t = tiles[`${x},${y}`]; return t && t.startsWith("sn") ? t : ground + (t || ""); }));
	const file = path.join(testTmp(), `rulecheck_${process.pid}_${Math.random().toString(36).slice(2)}.vmap`), put = objects.map((o, k) => ({ subtype: 'object', l: 0, template: ONE, options: {}, ...o, instanceName: `o${k}` }));
	fs.writeFileSync(file, serializeVmap({ header: { players: {} }, tilesByLevel: { surface: rows }, objects: put })); if (side) fs.writeFileSync(file + '.zones.json', JSON.stringify(side));
	try { return checkMap(file, { art: false, only: only || null }); } finally { for (const f of [file, file + '.zones.json']) fs.rmSync(f, { force: true }); }
}
const line = (y, x0, x1, layer, more = {}) => { const t = { ...more }; for (let x = x0; x <= x1; x++) t[`${x},${y}`] = (t[`${x},${y}`] || '') + layer; return t; }, down = (x, y0, y1, layer, more = {}) => { const t = { ...more }; for (let y = y0; y <= y1; y++) t[`${x},${y}`] = (t[`${x},${y}`] || '') + layer; return t; };
const places = (res, r) => res.places.filter(p => p.r === r).map(p => `${p.x},${p.y}`);
const house = (x, y) => ({ type: 'windmill', x, y });

test('the ringed place of the report:the road on the river\'s tiles, and the river\'s end on the road', () => {
	const W = [['sn71_', 'sn55_', 'sn51_', 'sn52_', 'sn52_', 'sn53_', 'sn55_ri9_', 'sn56_', 'sn56_', 'sn50_pc14_'], ['sn67_', 'sn49_pc14_', 'sn64_', 'sn52_', 'sn53_', 'sn60_', 'sn49_pc1_ri9_', 'sn54_pc12_', 'sn53_pc13_', 'sn52_pc8|'],
		['sn51_', 'sn54_pc1|', 'sn50_pc12_', 'sn55_pc1-', 'sn50_', 'sn52_', 'sn52_pc10_ri9_', 'sn53_', 'sn55_', 'sn55_'], ['sn51_', 'sn50_', 'sn53_', 'sn52_pc1|', 'sn51_pc12_ri11_', 'sn51_pc12_ri12_', 'sn64_pc0+ri1+', 'sn55_', 'sn53_', 'sn58_']];
	const tiles = {}; W.forEach((row, j) => row.forEach((c, i) => { tiles[`${15 + i},${8 + j}`] = c; })); const res = check({ tiles });
	assert.deepStrictEqual(places(res, 'R19'), ['21,9']); assert.match(res.places.find(p => p.r === 'R19').what, /^5 tiles of river under the road/);
	assert.ok(places(res, 'R22').includes('19,11'), 'the ringed tile: 19,91 on his map'); assert.ok(linesOf(res).some(l => /^BROKEN R22 \(S780\)/.test(l)));
});

test('R1, R2, R3: where a road ends', () => {
	const r = o => check({ ...o, only: ['R1', 'R2', 'R3'] });
	assert.deepStrictEqual(places(r({ tiles: line(10, 5, 14, ROAD), objects: [house(5, 9), house(14, 9)] }), 'R1'), [], 'a door at each end');
	assert.deepStrictEqual(places(r({ tiles: line(10, 5, 14, ROAD), objects: [house(5, 9)] }), 'R1'), ['14,10']);
	assert.strictEqual(places(r({ tiles: line(10, 17, 26, ROAD, line(10, 5, 14, ROAD)), objects: [house(5, 9), house(26, 9)] }), 'R2').length, 2, 'two tiles between two roads');
	const step = { ...line(10, 5, 10, ROAD), ...line(11, 11, 16, ROAD) }; assert.deepStrictEqual(places(r({ tiles: step }), 'R3'), ['10,10']); assert.deepStrictEqual(places(r({ tiles: { ...step, '11,10': ROAD } }), 'R3'), []);
});

test('R17: a prison on the road', () => {
	const at = y => places(check({ tiles: line(10, 5, 14, ROAD), objects: [{ type: 'prison', x: 9, y }], only: ['R17'] }), 'R17'); assert.deepStrictEqual(at(10), ['9,10']); assert.deepStrictEqual(at(9), []);
});

test('R19, R20, R22: a river crosses a road; it does not run under it, beside it or end at it', () => {
	const r = tiles => { const x = check({ tiles, only: ['R19', 'R20', 'R22'] }); return ['R19', 'R20', 'R22'].map(k => places(x, k).length); }, road = line(15, 5, 25, ROAD);
	assert.deepStrictEqual(r(down(12, 0, 35, RIVER, road)), [0, 0, 0], 'a crossing');
	assert.deepStrictEqual(r(down(12, 0, 15, RIVER, line(15, 12, 16, RIVER, down(16, 16, 35, RIVER, road)))), [1, 0, 0], 'under it for some tiles');
	assert.deepStrictEqual(r({ ...road, ...down(12, 0, 14, RIVER), ...line(14, 13, 16, RIVER), ...down(16, 13, 13, RIVER) }).slice(0, 2), [0, 1], 'beside it');
	assert.deepStrictEqual(r(down(12, 0, 14, RIVER, road)), [0, 0, 1], 'up to it and no farther'); assert.deepStrictEqual(r(down(12, 0, 12, RIVER, road)), [0, 0, 0], 'it ends two tiles off: that is R21\'s');
	const off = n => check({ tiles: { ...road, ...down(8, 0, 13, RIVER), ...line(13, 9, 8 + n, RIVER), ...down(8 + n, 0, 12, RIVER) }, only: ['R20'] }).places.map(p => p.what); assert.deepStrictEqual(off(4), ['5 tiles of river beside the road, at two tiles']); assert.deepStrictEqual(off(3), []);
	const wheel = check({ tiles: { ...road, ...line(14, 12, 15, RIVER) }, objects: [{ type: 'waterWheel', x: 12, y: 13 }], only: ['R20'] }); assert.match(wheel.places[0].what, /at a wheel$/, 'named at a wheel too (D4)');
});

test('R21: where a river may end', () => {
	const r = objects => places(check({ tiles: down(12, 0, 20, RIVER), objects, only: ['R21'] }), 'R21'), hill = type => ({ type, x: 12, y: 21, template: { animation: 'none', mask: ['B'] } });
	assert.deepStrictEqual(r([]), ['12,20']); assert.deepStrictEqual(r([hill('mountain')]), []); assert.deepStrictEqual(r([hill('lake')]), []); assert.deepStrictEqual(r([hill('pineTrees')]), ['12,20']);
});

test('R40, R41: every open dear pile is named; the map breaks the rule above the share of VCMI\'s own maps of its template alone', () => {
	const dear = (x, y) => ({ type: 'randomArtifactMajor', x, y }), stack = (x, y) => ({ type: 'randomMonsterLevel5', x, y }), rocks = [[9, 9], [10, 9], [11, 9], [9, 11], [10, 11], [11, 11]].map(([x, y]) => ({ type: 'rock', x, y, template: { animation: 'none', mask: ['B'] } })), side = t => ({ template: t, levels: [{ zone: new Array(36 * 36).fill(0) }] });
	const run = (objects, t) => check({ objects, side: side(t), only: ['R40', 'R41'] });
	const open = run([dear(10, 10), stack(9, 10), ...rocks], 'Classic'); assert.deepStrictEqual(places(open, 'R40'), ['10,10'], 'the side the stack leaves open'); assert.deepStrictEqual(places(open, 'R41'), []); assert.strictEqual(open.rules.R40.broken, true, '1 of 1 is above the originals\' share');
	assert.deepStrictEqual(places(run([dear(10, 10), stack(9, 10), { type: 'rock', x: 11, y: 10, template: { animation: 'none', mask: ['B'] } }, ...rocks], 'Classic'), 'R40'), []); assert.deepStrictEqual(places(run([dear(10, 10)], 'Classic'), 'R41'), ['10,10']);
	assert.deepStrictEqual(run([dear(10, 10), stack(9, 10), ...rocks], 'A template nobody measured').unjudged.map(u => u.r), ['R40'], 'a share nobody measured is not judged, never kept'); assert.strictEqual(run([dear(10, 10)], 'A template nobody measured').rules.R41.broken, true, 'red from 18 percent on every template');
});

test('what the Reviewer found the first ten to miss or to name wrongly (roster\\REVIEW-1226-roads-rivers.md, C1 to C8)', () => {
	const B = (type, x, y, mask = ['B']) => ({ type, x, y, template: { animation: 'none', mask } }), stack = (x, y) => ({ type: 'monster', subtype: 'pikeman', x, y }), P = (r, o) => places(check({ ...o, only: [r] }), r);
	assert.deepStrictEqual(P('R1', { tiles: line(10, 5, 14, ROAD), objects: [house(5, 9), stack(15, 11)] }), ['14,10'], 'C1: an end in open ground inside a stack\'s ring');
	assert.deepStrictEqual(P('R1', { tiles: line(10, 5, 12, ROAD), objects: [house(5, 9), house(14, 10)] }), ['12,10'], 'C3: one free tile before the door'); assert.deepStrictEqual(P('R1', { tiles: line(10, 5, 13, ROAD), objects: [house(5, 9), house(14, 10)] }), []);
	assert.deepStrictEqual(P('R19', { tiles: line(10, 5, 25, ROAD, { ...down(8, 5, 12, RIVER), ...line(12, 9, 12, RIVER), ...down(12, 8, 11, RIVER), ...line(8, 13, 16, RIVER), ...down(16, 9, 20, RIVER) }) }), ['8,10'], 'C4: over one road three times in 16 tiles');
	assert.deepStrictEqual(P('R22', { tiles: { ...line(15, 5, 25, ROAD), ...down(12, 0, 14, RIVER), ...line(14, 13, 13, RIVER) } }), ['13,14'], 'C5: the last step along the road');
	const river = down(12, 0, 20, RIVER); for (const type of ['swampFoliage', 'dirtHills', 'grassHills']) assert.deepStrictEqual(P('R21', { tiles: river, objects: [B(type, 12, 21)] }), ['12,20'], 'C6: ' + type);
	assert.deepStrictEqual(P('R1', { tiles: line(10, 5, 14, ROAD), objects: [house(5, 9), { type: 'obelisk', x: 14, y: 10 }, { type: 'mine', subtype: 'orePit', x: 16, y: 11 }] }), [], 'C7: on the obelisk\'s own tile, an ore pit near by');
	assert.deepStrictEqual(P('R22', { tiles: { ...line(15, 5, 25, ROAD), ...down(12, 0, 14, RIVER) }, objects: [{ type: 'waterWheel', x: 12, y: 14 }, B('lake', 13, 14)] }), [], 'C8: the river in the pool of its wheel');
});

test('a rule that cannot be judged says so, and each rule has a number, its lines and one place', () => {
	assert.deepStrictEqual(check({ only: ['R62'] }).unjudged.map(u => u.r), ['R62']); assert.strictEqual(new Set(RULES.map(r => r.r)).size, RULES.length); for (const r of RULES) assert.ok(/^R\d+$/.test(r.r) && r.s && r.say && typeof r.check === 'function', r.r);
	const s = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), write = s.indexOf('fs.writeFileSync(params.outFile, vmapBuf)'), rule = s.indexOf("require('../rulecheck')"); assert.ok(write > 0 && rule > write, 'asked after the map is written');
});
