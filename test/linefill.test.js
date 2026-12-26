/**
 * linefill.test.js - the export's last passes keep a guarded line between two lands (S754; the Reviewer's L1 and L2, 2026-12-25): scenery taken off over cave rock is made good where it closed a step into the next land
 * (biome/linefill.js), and a stack guards from the tile it stands on, not from its picture's anchor (content.js stackTile). No map is made here.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { reopened } = require('../src/biome/linefill'), { stackTile } = require('../src/biome/content');
const W = 12, H = 8, at = (x, y) => y * W + x, zone = Int32Array.from({ length: W * H }, (_, c) => (c % W < 6 ? 0 : 1));

test('of the tiles a piece stood on those that open a step into the next land are closed, the others stay open', () => {
	const tiles = [at(4, 3), at(5, 3), at(5, 4), at(6, 4)], list = reopened({ W, H, tiles, walks: () => true, zone });
	assert.ok(!list.includes(at(4, 3)), 'inside its land'); assert.ok(list.includes(at(5, 3)) && list.includes(at(5, 4)));
	const shut = new Set(list); for (const c of tiles) if (!shut.has(c)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const n = c + b * W + a; assert.ok(shut.has(n) || zone[n] === zone[c], `${c % W},${(c / W) | 0}`); }
});
test('where the next land is shut there anyway nothing is laid', () => assert.deepStrictEqual(reopened({ W, H, tiles: [at(5, 3)], walks: c => c % W < 6, zone }), []));
test('a stack with a wide picture guards from the tile it stands on', () => {
	assert.deepStrictEqual(stackTile({ x: 5, y: 4, template: { mask: ['A'] } }), [5, 4]); assert.deepStrictEqual(stackTile({ x: 5, y: 4, template: { mask: ['VVV', 'VAV'] } }), [4, 4]); assert.deepStrictEqual(stackTile({ x: 5, y: 4 }), [5, 4]);
});
test('what the last passes take off is asked for: scenery over rock or sea, a building near another of its kind, scenery a road took the place of (generate.js)', () => {
	const g = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), last = g.lastIndexOf('\n\tcloseLines();'), same = g.indexOf('for (const o of off) takenOff.push(o);'), scen = g.indexOf('for (const o of gone) takenOff.push(o);'), fn = g.slice(g.indexOf('const closeLines = '), g.indexOf('.guardBreaches({'));
	assert.ok(same > 0 && scen > same && last > scen, `${same} ${scen} ${last}`); assert.ok(fn.includes('of takenOff)') && fn.includes('of pl.freed || []') && fn.includes('.reopened({') && fn.includes('.standing(objects, plans, gathered)'));
});
// a wall of scenery on the line between two lands, a tile thick, a road on each side that meets the other's at a corner only, and ground behind it: the corner pass takes one piece of the wall off for the road
const { closeDiagonalSteps } = require('../src/biome/gateroad'), { noting } = require('../src/biome/linefill');
const wallMap = () => {
	const objects = []; for (let y = 0; y < H; y++) if (y !== 3) objects.push({ type: 'rock', x: 5, y, l: 0, template: { mask: ['B'] } }); objects.push({ type: 'mine', x: 6, y: 3, l: 0, template: { mask: ['B'] } });
	const pl = { zone, objects, roadCells: new Set([at(3, 3), at(4, 3), at(5, 3), at(6, 4), at(7, 4)]), p: {} }, blocked = new Uint8Array(W * H); for (const o of objects) blocked[at(o.x, o.y)] = 1; return { pl, blocked };
};
const cellsOf = (t, x, y) => [[x, y]], isDecor = o => o.type === 'rock', takeOff = (pl, l, w, h, b, { gone }) => { pl.objects = pl.objects.filter(o => !gone.has(o)); for (const o of gone) b[at(o.x, o.y)] = 0; return gone.size; };
/** The steps from land 0 into land 1 that a hero can take, roads or none. */
const over = pl => { const hard = new Set(pl.objects.map(o => at(o.x, o.y))), out = []; for (let y = 0; y < H; y++) for (let b = -1; b <= 1; b++) if (y + b >= 0 && y + b < H && !hard.has(at(5, y)) && !hard.has(at(6, y + b))) out.push(`5,${y}>6,${y + b}`); return out; };
const closeAgain = (pl, list) => { const hard = new Set(pl.objects.map(o => at(o.x, o.y))), tiles = list.map(o => at(o.x, o.y)).filter(c => !pl.roadCells.has(c)); for (const c of reopened({ W, H, tiles, walks: c2 => !hard.has(c2), zone })) pl.objects.push({ type: 'rock', x: c % W, y: (c / W) | 0, l: 0, template: { mask: ['B'] } }); };

test('a corner step on a line between two lands: the piece cleared for the road is noted, and with the road gone the line is closed again', () => {
	const { pl, blocked } = wallMap(), list = [], start = over(pl).length;
	closeDiagonalSteps(pl, W, H, 0, blocked, 1, cellsOf, { finalClear: true, allowBlock: true, isDecor, clearScenery: noting(list, takeOff) });
	assert.strictEqual(list.length, 1, 'one piece of the wall went'); assert.ok(over(pl).length > start, 'a way over the line');
	pl.roadCells.delete(at(list[0].x, list[0].y)); closeAgain(pl, list); assert.strictEqual(over(pl).length, start, over(pl).join(' '));
});
test('and with a second piece cleared later on the same map, for a step in a long road, the first is not forgotten', () => {
	const { pl, blocked } = wallMap(), list = [], start = over(pl).length, clear = noting(list, takeOff);
	closeDiagonalSteps(pl, W, H, 0, blocked, 1, cellsOf, { finalClear: true, allowBlock: true, isDecor, clearScenery: clear }); const first = list[0], second = pl.objects.find(o => o.type === 'rock' && Math.abs(o.y - first.y) > 1);
	clear(pl, 0, W, H, blocked, { gone: new Set([second]) }); assert.deepStrictEqual(list, [first, second]);
	pl.roadCells.clear(); closeAgain(pl, list); assert.strictEqual(over(pl).length, start, over(pl).join(' '));
});
test('every road pass of the export takes scenery off through the function that notes it (generate.js), and none throws away what an earlier one freed', () => {
	const g = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), at0 = g.indexOf('const clearNoted = '); assert.ok(at0 > 0); assert.match(g.slice(at0, at0 + 120), /noting\(takenOff, /);
	const lines = g.slice(g.indexOf('\n', at0)).split('\n').filter(l => !/^\s*\/\//.test(l)); assert.deepStrictEqual(lines.filter(l => /\.clearScenery\b/.test(l)).map(l => l.trim().slice(0, 140)), []);
	assert.deepStrictEqual(lines.filter(l => /pl\.freed = (?!\[\.\.\.\(pl\.freed \|\| \[\]\))/.test(l)).map(l => l.trim().slice(0, 140)), []);
});
test('no pass of the export takes a stack\'s place from its anchor', () => {
	const read = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), g = read('main/generate.js'), late = g.slice(g.indexOf('rollPlaceholders(objects, picked')), bad = [];
	for (const [f, s] of [['generate.js', late], ['startroads.js', read('biome/startroads.js')], ['gateroad.js', read('biome/gateroad.js')]]) for (const l of s.split('\n')) if (/\(\^?\(?(monster\|randomMonster|randomMonster\|monster)/.test(l) && /\bo\.y \* Wl? \+ o\.x\b|o\.x \+ dx|near\(o\.x, o\.y\)/.test(l) && !/^\s*\/\//.test(l)) bad.push(f + ': ' + l.trim().slice(0, 120));
	assert.deepStrictEqual(bad, []);
});
