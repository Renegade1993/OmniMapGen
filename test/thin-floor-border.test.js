/**
 * thin-floor-border.test.js - widening a cave passage opens no step between two lands (S654, the Reviewer's W1, 2026-12-24). The pass runs once more after the lines between the lands are checked and guarded; on a free
 * layout it took no note of lands, and a tile of rock opened at the line let a start walk past the link's guard (Classic 144 three players two levels seed 1, level 1, (70,120) to (69,121)).
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { thinFloorWiden } = require('../src/biome/plan');

const W = 20, H = 12, at = (x, y) => y * W + x;
/** A passage one tile wide down column 8 of land 0; with `beside`, land 1's floor lies two columns west of it, so the rock between touches both. */
const cave = beside => {
	const open = new Uint8Array(W * H), zone = new Int32Array(W * H), blocked = new Uint8Array(W * H).fill(1);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) zone[at(x, y)] = x < 7 || x > 9 ? 1 : 0;
	const dig = (x, y) => { open[at(x, y)] = 1; blocked[at(x, y)] = 0; };
	for (let y = 2; y <= 9; y++) { dig(8, y); if (beside) { dig(6, y); dig(5, y); dig(10, y); dig(11, y); } }
	// the two lands meet at the far end, so all of it is one piece of ground
	if (beside) { dig(7, 9); dig(9, 9); }
	const pl = { openMask: open, zone, objects: [], biomeTerrain: null };
	thinFloorWiden(pl, 0, W, H, blocked, () => 0.5);
	const walk = c => open[c] && !(blocked[c] & 1), fresh = [];
	for (let y = 2; y <= 8; y++) for (const x of [7, 9]) if (walk(at(x, y))) fresh.push(`${x},${y}`);
	return fresh;
};

test('a passage in the middle of its land is widened', () => assert.ok(cave(false).length > 0));
test('rock that touches another land\'s floor is not opened to walk on', () => assert.deepStrictEqual(cave(true), []));
test('rock of the next land beside a passage becomes the passage\'s own ground: no step over the line, not even by a row of such tiles or over a pickup (2026-12-25)', () => {
	// land 0's passage runs down column 8 to row 6, land 1's down column 9 from row 9; all the rock between them is land 1's. A chest lies at the head of land 1's passage
	for (const chest of [false, true]) {
		const open = new Uint8Array(W * H), zone = new Int32Array(W * H).fill(1), blocked = new Uint8Array(W * H).fill(1), objects = [], dig = (x, y, z) => { open[at(x, y)] = 1; blocked[at(x, y)] = 0; zone[at(x, y)] = z; };
		for (let y = 2; y <= 6; y++) dig(8, y, 0); for (let y = 8; y <= 10; y++) dig(10, y, 1);
		if (chest) { objects.push({ type: 'treasureChest', x: 10, y: 8, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } }); blocked[at(10, 8)] = 1; }
		thinFloorWiden({ openMask: open, zone, objects, biomeTerrain: null }, 0, W, H, blocked, () => 0.5);
		const goes = c => open[c] && (!(blocked[c] & 1) || (chest && c === at(10, 8))), over = [];
		for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (goes(at(x, y)) && goes(at(x + a, y + b)) && zone[at(x, y)] === 0 && zone[at(x + a, y + b)] === 1) over.push(`${x},${y}>${x + a},${y + b}`);
		assert.deepStrictEqual(over, [], chest ? 'with a chest' : 'bare');
	}
});
