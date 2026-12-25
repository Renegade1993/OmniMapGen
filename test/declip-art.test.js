// No pickup half hidden under another object's picture (declip.js declipPictures, judged by the pixels the game draws: pictures.js). The case
// is K's map seed 1244039256: a crystal (23,36) wholly under the crystal cavern (24,37), one row above and one tile left of its anchor. A
// mechanism test on a built plan, with the sprites of the suite's install.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { genEnv, spriteRoots, needSprites } = require('./_vcmi');
const { declipPictures } = require('../src/biome/declip');
const { blockingCells, footprintCells, FILL_TYPES } = require('../src/biome/content');
const pics = require('../src/biome/pictures');

const W = 14, H = 12;
const ROOTS = spriteRoots();
const CAVERN = { animation: 'AVMcrsn0', mask: ['VVVV', 'VVVV', 'VBAB'], visitableFrom: ['---', '+-+', '+++'] };
const CRYSTAL = { animation: 'AVTcrys0', mask: ['VA'], visitableFrom: ['+++', '+-+', '+++'] };
const entry = (type, x, y, template, name) => ({ instanceName: name || `${type}_${x}_${y}_0`, l: 0, x, y, type, subtype: 'object', template });
const blockedOf = plan => {
	const b = new Uint8Array(W * H);
	for (const o of plan.objects) for (const [x, y] of blockingCells(o.template, o.x, o.y)) b[y * W + x] |= 1;
	return b;
};
// the counts these tests are about; the pass returns more of them since S616 (onArt), and comparing the whole return value made two tests red that no suite run ever showed: without sprites they were skipped
const counts = r => ({ moved: r.moved, left: r.left });
needSprites(CAVERN.animation, CRYSTAL.animation);

test('a crystal under the crystal cavern\'s picture moves beside it, clear; a crystal in the open stays', () => {
	const cavern = entry('mine', 6, 6, CAVERN);
	const hidden = entry('resource', 5, 5, CRYSTAL);
	const open = entry('resource', 11, 2, CRYSTAL);
	const plan = { objects: [cavern, hidden, open], openMask: new Uint8Array(W * H).fill(1) };
	const blocked = blockedOf(plan);
	const r = declipPictures(plan, W, H, 0, blocked, blockingCells, footprintCells, ROOTS);
	assert.strictEqual(r.moved, 1);
	assert.ok(Math.max(Math.abs(hidden.x - 5), Math.abs(hidden.y - 5)) <= 2, `beside where it stood: now (${hidden.x},${hidden.y})`);
	assert.ok(!(hidden.x === 5 && hidden.y === 5), 'it left the hidden tile');
	assert.ok(blocked[hidden.y * W + hidden.x] & 1, 'its new tile is marked');
	assert.ok(!(blocked[5 * W + 5] & 1), 'its old tile is free');
	assert.deepStrictEqual([open.x, open.y], [11, 2], 'a crystal in the open stays as placed');
	// run again: nothing is half hidden any more
	assert.deepStrictEqual(counts(declipPictures(plan, W, H, 0, blocked, blockingCells, footprintCells, ROOTS)), { moved: 0, left: 0 });
});

test('a guarded crystal moves only inside its guard\'s ring', () => {
	const cavern = entry('mine', 6, 6, CAVERN);
	const hidden = entry('resource', 5, 5, CRYSTAL);
	const guard = entry('randomMonsterLevel1', 4, 4, FILL_TYPES.creeps[0].tpl, 'guard');   // its ring (3..5, 3..5) holds the crystal's tile
	const plan = { objects: [cavern, hidden, guard], openMask: new Uint8Array(W * H).fill(1) };
	const r = declipPictures(plan, W, H, 0, blockedOf(plan), blockingCells, footprintCells, ROOTS);
	assert.strictEqual(r.moved + r.left, 1);
	assert.ok(Math.max(Math.abs(hidden.x - 4), Math.abs(hidden.y - 4)) <= 1, `still inside the guard's ring: (${hidden.x},${hidden.y})`);
});

test('a guarded crystal that no hero could take without a fight does not move where one can (S048)', () => {
	// the guard's ring (3..5, 3..5) covers every open tile beside the crystal: the ground east and south of it is shut. Round (5,4), (5,3) and (3,5) there is
	// open ground outside the ring, and a hero takes a pickup from the tile beside it whatever guards the pickup's own tile
	const build = () => {
		const hidden = entry('resource', 5, 5, CRYSTAL), openMask = new Uint8Array(W * H).fill(1);
		for (const [x, y] of [[6, 5], [6, 4], [6, 6], [7, 4], [7, 5], [3, 6]]) openMask[y * W + x] = 0;
		return { hidden, plan: { objects: [entry('mine', 6, 6, CAVERN), hidden, entry('randomMonsterLevel1', 4, 4, FILL_TYPES.creeps[0].tpl, 'guard')], openMask } };
	};
	const waysOpen = ({ hidden, plan }) => {
		const b = blockedOf(plan), out = [];
		for (let y = hidden.y - 1; y <= hidden.y + 1; y++) for (let x = hidden.x - 1; x <= hidden.x + 1; x++) {
			if ((x === hidden.x && y === hidden.y) || b[y * W + x] || !plan.openMask[y * W + x] || Math.max(Math.abs(x - 4), Math.abs(y - 4)) <= 1) continue;
			out.push(`${x},${y}`);
		}
		return out;
	};
	const now = build();
	assert.deepStrictEqual(waysOpen(now), [], 'the premise: no way in without a fight');
	declipPictures(now.plan, W, H, 0, blockedOf(now.plan), blockingCells, footprintCells, ROOTS);
	assert.deepStrictEqual(waysOpen(now), [], `now at (${now.hidden.x},${now.hidden.y})`);
	process.env.VMAPGEN_DECLIP_WAYS = '0';
	try {
		const old = build();
		declipPictures(old.plan, W, H, 0, blockedOf(old.plan), blockingCells, footprintCells, ROOTS);
		assert.ok(waysOpen(old).length > 0, `the premise: the old rule moved it to (${old.hidden.x},${old.hidden.y}), open to any hero`);
	} finally { delete process.env.VMAPGEN_DECLIP_WAYS; }
});

test('a crystal with no free tile beside it stays; a sprite that cannot be read moves nothing', () => {
	const cavern = entry('mine', 6, 6, CAVERN);
	const hidden = entry('resource', 5, 5, CRYSTAL);
	const openMask = new Uint8Array(W * H);
	openMask[5 * W + 5] = 1;
	const plan = { objects: [cavern, hidden], openMask };
	assert.deepStrictEqual(counts(declipPictures(plan, W, H, 0, blockedOf(plan), blockingCells, footprintCells, ROOTS)), { moved: 0, left: 1 });
	const plan2 = { objects: [entry('mine', 6, 6, CAVERN), entry('resource', 5, 5, CRYSTAL)], openMask: new Uint8Array(W * H).fill(1) };
	assert.deepStrictEqual(counts(declipPictures(plan2, W, H, 0, blockedOf(plan2), blockingCells, footprintCells, [])), { moved: 0, left: 0 });
});

test('a crystal with no clear tile within two moves 3 or 4 tiles by a way of free tiles; VMAPGEN_DECLIP_WIDE=0 keeps two (left-widen row 2)', () => {
	const build = () => {
		const cavern = entry('mine', 6, 6, CAVERN);
		const hidden = entry('resource', 5, 5, CRYSTAL);
		// every tile within two of the crystal is shut but a road corridor west of it (4,5) and (3,5), which no pickup is moved onto but a hero crosses
		const openMask = new Uint8Array(W * H).fill(1);
		for (let y = 3; y <= 7; y++) for (let x = 3; x <= 7; x++) openMask[y * W + x] = 0;
		openMask[5 * W + 5] = 1; openMask[5 * W + 4] = 1; openMask[5 * W + 3] = 1;
		const plan = { objects: [cavern, hidden], openMask, roadCells: new Set([5 * W + 4, 5 * W + 3]) };
		return { plan, hidden, blocked: blockedOf(plan) };
	};
	const wide = build();
	const r = declipPictures(wide.plan, W, H, 0, wide.blocked, blockingCells, footprintCells, ROOTS);
	assert.strictEqual(r.moved, 1, JSON.stringify(r));
	const far = Math.max(Math.abs(wide.hidden.x - 5), Math.abs(wide.hidden.y - 5));
	assert.ok(far >= 3 && far <= 4, `moved ${far} tiles to (${wide.hidden.x},${wide.hidden.y})`);
	process.env.VMAPGEN_DECLIP_WIDE = '0';
	try {
		const narrow = build();
		assert.deepStrictEqual(counts(declipPictures(narrow.plan, W, H, 0, narrow.blocked, blockingCells, footprintCells, ROOTS)), { moved: 0, left: 1 });
		assert.deepStrictEqual([narrow.hidden.x, narrow.hidden.y], [5, 5]);
	} finally { delete process.env.VMAPGEN_DECLIP_WIDE; }
});
