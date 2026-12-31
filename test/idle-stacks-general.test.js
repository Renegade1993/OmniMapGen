/**
 * idle-stacks-general.test.js - the two mends of S811 that every template takes: a stack that guards nothing goes but never one that keeps two starts apart
 * (idlestacks.js), and a road that runs past below a town stays where the walls' rule used to move it off (townwalls.js). No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { idleStacks } = require('../src/biome/idlestacks');
const { offWalls } = require('../src/biome/townwalls');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');

const W = 20, H = 12, stack = (x, y) => ({ type: 'randomMonsterLevel3', l: 0, x, y, template: OBJECT_TEMPLATES.randomMonster });
const rock = (x, y) => ({ type: 'rock', subtype: 'object', l: 0, x, y, template: { animation: 'r', mask: ['B'] } });

test('a stack in the open goes; one that keeps two starts apart stays', () => {
	// a wall of rock down the middle with one gap at (10,5), and a stack in the gap; the two starts stand on either side
	const wall = Array.from({ length: H }, (_, y) => y).filter(y => y !== 5).map(y => rock(10, y));
	const gap = stack(10, 5), loose = stack(3, 9);
	const run = starts => idleStacks({ W, H, objects: [...wall, gap, loose], ground: () => true, zone: () => 0, may: () => true, starts });
	assert.deepStrictEqual(run([[[2, 2]], [[17, 2]]]), [loose], 'the one in the gap keeps them apart');
	assert.strictEqual(run([]).length, 2, 'the premise: with no start to keep apart both guard nothing');
});

test('as many stacks as VCMI leaves closing nothing stay, those nearest a road, a mine or a pile', () => {
	const open = Array.from({ length: 8 }, (_, k) => stack(2 + 2 * k, 2 + (k % 2)));
	const gone = idleStacks({ W, H, objects: open, ground: () => true, zone: () => 0, may: () => true, keep: 0.25, near: [[2, 2], [4, 3]] });   // a road under the first two stacks
	assert.strictEqual(gone.length, 6, 'a quarter of eight stay');
	assert.ok(!gone.includes(open[0]) && !gone.includes(open[1]), `the two nearest stay: ${gone.map(m => m.x)}`);
});

test('in a start\'s land only a stack with nothing on its nine tiles goes, and none that would open a pile to a start', () => {
	const one = (type, x, y) => ({ type, subtype: 'object', l: 0, x, y, template: { animation: 'r', mask: ['A'] } });
	// a wall down the middle with one gap; the start stands left, a pile right of the wall
	const wall = Array.from({ length: H }, (_, y) => y).filter(y => y !== 5).map(y => rock(10, y));
	const inGap = stack(10, 5), atPile = stack(3, 9), atDoor = stack(7, 9), loose = stack(3, 2);
	const objects = [...wall, inGap, atPile, atDoor, loose, one('resource', 4, 9), one('creatureGeneratorCommon', 8, 9), one('resource', 15, 5)];
	const run = bare => idleStacks({ W, H, objects, ground: () => true, zone: () => 0, may: () => true, starts: [[[1, 1]]], bare });
	assert.deepStrictEqual(run(true), [loose], 'the pile, the door and the way to the far pile keep theirs');
	assert.ok(run(false).includes(inGap), 'the premise: without it the gap\'s stack goes, for it guards no thing\'s own way');
});

test('with guards on dwellings off, only the stacks that held a dwelling\'s door alone go', () => {
	const one = (type, x, y) => ({ type, subtype: 'object', l: 0, x, y, template: { animation: 'r', mask: ['A'] } });
	const atDwelling = stack(3, 3), atBoth = stack(8, 8), atMine = stack(14, 3), loose = stack(16, 9);
	const objects = [atDwelling, atBoth, atMine, loose, one('creatureGeneratorCommon', 4, 3), one('creatureGeneratorCommon', 9, 8), one('resource', 7, 8), one('mine', 15, 3)];
	const gone = idleStacks({ W, H, objects, ground: () => true, zone: () => 0, may: () => true, unguard: /^creatureGenerator/ });
	assert.deepStrictEqual(gone, [atDwelling], 'the one that also holds a pile stays, the mine keeps its own, a stack in the open is not its business');
});

test('a road past below a town is left on the front row for a template, and moved off it elsewhere', () => {
	const gate = [10, 6], row = y => new Set(Array.from({ length: W }, (_, x) => y * W + x));
	const run = front => { const roads = row(7); roads.add(6 * W + 10); offWalls({ roads, W, H, gates: [gate], open: () => true, zone: new Uint8Array(W * H), front }); return [7, 8, 9].map(x => roads.has(7 * W + x)); };
	assert.deepStrictEqual(run(true), [true, true, true], 'the through road stays');
	assert.ok(run(false).includes(false), 'the premise: the walls\' rule moves it');
});
