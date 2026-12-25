/**
 * empty-rock-marks.test.js - when the cave is shaped for its art again, a tile a lake stands on is opened as floor and stays taken (emptyrock.js, 2026-12-24): floor nothing uses becomes rock, a lake with one tile on
 * kept ground stays whole with the others on rock, and such a tile was opened as bare rock with its mark gone. The shaping itself (cavefit.js) is stood in for: it opens the two tiles asked.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const W = 24, H = 12, N = W * H, at = (x, y) => y * W + x;
const LAKE = at(12, 6), BARE = at(20, 6);
require('../src/biome/cavefit').fitCave = open => { open[LAKE] = 1; open[BARE] = 1; return { opened: 2, closed: 0 }; };
const { emptyToRock } = require('../src/biome/emptyrock');

test('the tile under the lake stays taken, the bare one is free', () => {
	const open = new Uint8Array(N), blocked = new Uint8Array(N);
	for (let y = 2; y < 10; y++) for (let x = 2; x < 22; x++) open[at(x, y)] = 1;
	for (let c = 0; c < N; c++) if (!open[c]) blocked[c] = 1;
	open[LAKE] = 0; blocked[LAKE] = 1;                       // rock under the lake's far end
	const chest = { type: 'treasureChest', x: 6, y: 6, l: 0, template: { mask: ['A'] } }, lake = { type: 'lake', x: 12, y: 6, l: 0, template: { mask: ['BBBBB'] } };   // from 8 to 12: its near end on kept ground
	const cells = re => (t, x, y) => t.mask.flatMap((r, i) => [...r].map((ch, j) => [ch, x - (r.length - 1 - j), y - (t.mask.length - 1 - i)])).filter(q => re.test(q[0])).map(q => [q[1], q[2]]);
	const blocks = cells(/[AB]/), visits = cells(/A/), plan = { openMask: open, zone: new Int32Array(N), objects: [chest, lake], roadCells: new Set() };
	for (const o of plan.objects) for (const [x, y] of blocks(o.template, o.x, o.y)) blocked[at(x, y)] = 1;
	emptyToRock(plan, W, H, 0, blocked, 1, new Set(['treasureChest']), blocks, visits, o => o.type === 'lake', {});
	assert.ok(plan.objects.includes(lake), 'the lake stays');
	assert.ok(open[LAKE] && (blocked[LAKE] & 1), 'floor under the lake, still taken');
	assert.ok(open[BARE] && !(blocked[BARE] & 1), 'bare rock opened to walk on');
});
