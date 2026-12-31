/**
 * gold-mine-road.test.js
 *
 * S610 (the player, 2026-11-28, his playtest map seed 149843160, with a picture of a gold mine on grass and a road passing it two tiles off: "roads do not
 * properly lead to gold mines"). The mines' road pass (plan.js, teleportRoads with types mine and a chance of 0.2, the engine's rate) left a gold mine
 * with a road within four tiles and no spur to its door in 4 of the 12 gold mines of that map. teleportRoads takes opts.near = { subtype, within }:
 * every object of that subtype with a road tile within that many tiles of a tile it is visited from is joined, whatever the chance.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { teleportRoads } = require('../src/biome/gateroad');

const W = 14, H = 14, OCC = 1;
const at = (x, y) => y * W + x;
const visit = (tpl, x, y) => [[x, y]];
const fp = (tpl, x, y) => [[x, y]];
const level = (objects, road) => ({ plan: { objects, roadCells: new Set(road.map(([x, y]) => at(x, y))), openMask: null, p: {} }, blocked: new Uint8Array(W * H) });
const mine = (subtype, x, y) => ({ type: 'mine', subtype, l: 0, x, y, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } });
const ROAD = Array.from({ length: 10 }, (_, i) => [2 + i, 2]);
const opts = extra => ({ types: /^(mine|abandonedMine)$/, reach: 30, chance: 0, overGuards: false, rng: () => 0.99, ...extra });

test('a gold mine with a road four tiles off is joined to it', () => {
	const m = level([mine('goldMine', 6, 6)], ROAD);
	const r = teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit, fp, opts({ near: { subtype: 'goldMine', within: 4 } }));
	assert.strictEqual(r.joined, 1);
	assert.ok(m.plan.roadCells.has(at(6, 6)), 'the road reaches the mine\'s door');
});

test('without the option the chance decides: a roll that fails leaves the gold mine as it was', () => {
	const m = level([mine('goldMine', 6, 6)], ROAD);
	const r = teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit, fp, opts({}));
	assert.strictEqual(r.joined, 0);
	assert.ok(!m.plan.roadCells.has(at(6, 6)));
});

test('a gold mine more than four tiles from every road is left to the chance, and another kind of mine is not taken', () => {
	const far = level([mine('goldMine', 6, 9)], ROAD), saw = level([mine('sawmill', 6, 5)], ROAD);
	assert.strictEqual(teleportRoads(far.plan, W, H, 0, far.blocked, OCC, visit, fp, opts({ near: { subtype: 'goldMine', within: 4 } })).joined, 0);
	assert.strictEqual(teleportRoads(saw.plan, W, H, 0, saw.blocked, OCC, visit, fp, opts({ near: { subtype: 'goldMine', within: 4 } })).joined, 0);
});

// S654 (2026-12-21): on a template map plan.js passes opts.only, the engine's rule (roads run to the mines of a zone with fewer than two road nodes), in place of the chance; the gold mine rule stands beside it
test('opts.only decides in place of the chance, and a gold mine a road passes is joined all the same', () => {
	const roll = { rng: () => 0, chance: 0.2 }, near = { near: { subtype: 'goldMine', within: 4 } };
	const run = (objects, extra) => { const m = level(objects, ROAD); teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit, fp, opts({ ...roll, ...extra })); return m.plan.roadCells; };
	assert.ok(run([mine('sawmill', 6, 5)], {}).has(at(6, 5)), 'control: the roll takes the sawmill');
	assert.ok(!run([mine('sawmill', 6, 5)], { only: () => false }).has(at(6, 5)), 'a zone with two road nodes or more: no road to its sawmill');
	assert.ok(run([mine('sawmill', 6, 5)], { only: () => true, rng: () => 0.99 }).has(at(6, 5)), 'a zone with fewer: every mine');
	assert.ok(run([mine('goldMine', 6, 6)], { only: () => false, ...near }).has(at(6, 6)), 'S610 stands');
});
