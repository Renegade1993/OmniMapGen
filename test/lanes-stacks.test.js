/**
 * lanes-stacks.test.js (S883, S881)
 *
 * A map that follows an original with long lanes has them (biome/mapplan.js, layout lanes): walled lanes side by side, joined at their ends alone, a road along each, the countries between them alike. And the stacks of a planned map are as strong and as well placed as
 * on its original (biome/stacksown.js): the strongest at the way out of a start's land, a stack before what lies free there, the sawmill and the ore pit left free. No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { drawPlan, layPlan, laneRoads, laneAt, LANES } = require('../src/biome/mapplan');
const { drawCharacter } = require('../src/biome/bodies');
const { ownStacks } = require('../src/biome/stacksown');
const { xorshift } = require('../src/wfc/solver');

const seeds = []; for (let s = 1; seeds.length < 3 && s < 4000; s++) if (LANES[drawCharacter(s).of]) seeds.push(s);
const flood = (S, ok, from) => { const seen = new Set([from]), q = [from]; for (let h = 0; h < q.length; h++) for (const u of [q[h] % S ? q[h] - 1 : -1, q[h] % S < S - 1 ? q[h] + 1 : -1, q[h] - S, q[h] + S]) if (u >= 0 && u < S * S && ok(u) && !seen.has(u)) { seen.add(u); q.push(u); } return seen; };

test('a map after an original with lanes has them: every country beside a lane, all alike in size, every start in its own', () => {
	assert.ok(seeds.length === 3);
	for (const [seed, S, P] of [[0, 72, 2], [0, 72, 3], [0, 72, 4], [0, 72, 5], [0, 72, 6], [1, 72, 4], [2, 72, 6], [1, 108, 6]].map(v => [seeds[v[0]], v[1], v[2]])) {
		const p = drawPlan({ W: S, H: S, players: P, seed }), l = layPlan(p, S, S, p.starts.map(([x, y]) => ({ x, y }))), size = l.roles.map(() => 0), beside = l.roles.map(() => 0); assert.strictEqual(p.layout, 'lanes', `seed ${seed}, ${S}, ${P} players: ${p.layout}`);
		for (let c = 0; c < S * S; c++) { size[l.zone[c]]++; for (const u of [c % S < S - 1 ? c + 1 : -1, c + S < S * S ? c + S : -1]) if (u >= 0 && l.zone[u] !== l.zone[c]) { if (l.zone[u] === p.n) beside[l.zone[c]]++; if (l.zone[c] === p.n) beside[l.zone[u]]++; } }
		for (const q of p.lakes || []) size[q.land] -= q.tiles.length;   // dry land: the countries with a lake are larger by it (S893)
		const homes = size.slice(0, p.n); assert.ok(Math.min(...homes) >= 0.8 * Math.max(...homes), `seed ${seed}, ${S}, ${P} players: countries of ${homes.join(' ')} tiles`); for (let z = 0; z < p.n; z++) assert.ok(beside[z] >= 10, `seed ${seed}: country ${z} lies at no lane`);
		p.starts.forEach(([x, y], i) => assert.strictEqual(l.zone[y * S + x], i, `seed ${seed}, ${S}, ${P} players: start ${i} at ${x},${y} is not in its own country`)); assert.ok(size[p.n] < 0.45 * S * S, `seed ${seed}: the lanes take ${size[p.n]} tiles`);
	}
	assert.notStrictEqual(drawPlan({ W: 72, H: 72, players: 7, seed: seeds[0] }).layout, 'lanes', 'seven countries do not go between lanes alike');
	let s = 1; while (LANES[drawCharacter(s).of]) s++; assert.notStrictEqual(drawPlan({ W: 72, H: 72, players: 4, seed: s }).layout, 'lanes');
});

test('the road runs along every lane and is one net', () => {
	for (const [seed, S, P] of [[0, 72, 3], [0, 72, 4], [1, 72, 6]].map(v => [seeds[v[0]], v[1], v[2]])) {
		const p = drawPlan({ W: S, H: S, players: P, seed }), l = layPlan(p, S, S, p.starts.map(([x, y]) => ({ x, y }))), r = laneRoads(p, S, S, l.zone, () => true), at = laneAt(p, S, S), long = Array(p.lanes.k).fill(0); for (const c of r) { assert.strictEqual(l.zone[c], p.n); const [j] = at(c); if (j >= 0 && j < p.lanes.k) long[j]++; }
		assert.strictEqual(flood(S, c => r.has(c), [...r][0]).size, r.size, `seed ${seed}, ${S}, ${P} players: the road is in pieces`); for (const [j, n] of long.entries()) assert.ok(n >= 0.4 * S, `seed ${seed}, ${S}, ${P} players: ${n} tiles of road in lane ${j}`);
	}
});

// a drawn map, 40 by 24: a wall from top to bottom with one gap, the start on the left with its sawmill and ore pit, a crystal cavern and two chests; on the right a pile and two stacks that guard nothing
const W = 40, H = 24, tree = (x, y) => ({ type: 'oakTrees', subtype: 'object', x, y, template: { mask: ['B'] } }), thing = (type, subtype, x, y, mask = ['VA'], visitableFrom = ['+++', '+-+', '+++']) => ({ type, subtype, x, y, template: { mask, visitableFrom } }), stack = (x, y, l = 1) => thing(`randomMonsterLevel${l}`, 'object', x, y);
const mine = (kind, x, y) => ({ type: 'mine', subtype: kind, x, y, template: { mask: ['VBB', 'BAB'], visitableFrom: ['---', '+-+', '+++'] } }), town = { type: 'town', subtype: 'castle', x: 6, y: 10, template: { mask: ['BBBBB', 'BBABB'], visitableFrom: ['---', '+-+', '+++'] } };
const draw = () => [town, ...[...Array(H).keys()].filter(y => y !== 12).map(y => tree(20, y)), mine('sawmill', 5, 18), mine('orePit', 12, 18), mine('crystalCavern', 16, 5), thing('treasureChest', 'treasureChest', 12, 8), thing('treasureChest', 'treasureChest', 17, 20), thing('randomResource', 'randomResource', 30, 5), stack(20, 12), stack(30, 18), stack(35, 9)];
const run = (objects, o = {}) => ownStacks({ W, H, objects, gates: [[4, 10]], dry: () => true, levels: [40, 30, 0, 30, 0, 0, 0], gate: 4, free: 0, most: 6, rng: xorshift(77), setLevel: (s, l) => { s.type = `randomMonsterLevel${l}`; }, ...o });
const levelAt = (objects, x, y) => { const s = objects.find(o => /Monster/.test(o.type) && o.x === x && o.y === y); return s ? +s.type.slice(-1) : 0; };

test('the way out of a start gets the strongest stack, what lay free gets one before it, sawmill and ore pit stay free', () => {
	const objects = draw(), r = run(objects); assert.deepStrictEqual(r.takes.map(v => v[0]), [6000]); assert.ok(r.takes[0][1] <= 1500, `the start still takes ${r.takes[0][1]}`); assert.ok(r.moved >= 2, `${r.moved} moved`);
	assert.ok(levelAt(objects, 20, 12) >= 4, `level ${levelAt(objects, 20, 12)} in the only way out`); assert.ok(r.gates.every(l => l >= 4));
	const ring = new Set(objects.filter(o => /Monster/.test(o.type)).flatMap(o => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => `${o.x + a},${o.y + b}`)))); for (const [x, y] of [[4, 18], [11, 18]]) assert.ok(!ring.has(`${x},${y}`), `the mine at ${x},${y} is under a stack's eye`);
	for (const o of draw()) if (!/Monster/.test(o.type)) assert.ok(objects.some(q => q.type === o.type && q.x === o.x && q.y === o.y), `${o.type} at ${o.x},${o.y} moved`);
});

test('the player\'s sliders: levels asked on top, and stacks that stay where they are', () => {
	const a = draw(), r = run(a, { places: false, shift: 2 }); assert.strictEqual(r.moved + r.added, 0); assert.deepStrictEqual(a.filter(o => /Monster/.test(o.type)).map(o => [o.x, o.y]), [[20, 12], [30, 18], [35, 9]]); assert.ok(levelAt(a, 20, 12) >= 6 && r.now[0] === 0, `levels ${r.now.join(' ')}`);
});
