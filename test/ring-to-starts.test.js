/**
 * ring-to-starts.test.js
 *
 * S634 (the player, 2026-11-29, his 200x200 six-player Coldshadow's Fantasy game, seed 829015609: "purple has to go all the way through these mid-biomes to my
 * base biome and past it to get to the mid through my front door ... being locked out of dragon and high-tier biomes by another player's front door"; the
 * same on November 2nd: "the only path through to the rest of the map was through another player's area"). On a one-level map the template's junctions
 * ring the centre zone (plan.js surfaceCluster); the ring's slots went to the junctions in zone order, so a junction served by two starts on the left of the
 * map stood at the bottom right and the 17-18, 9-17, 10-17 and 11-18 links had no shared border (a guarded monolith the only way out of the start's pocket).
 * Each junction now takes the slot nearest the seated starts it serves.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { surfaceCluster } = require('../src/biome/plan');
const tpl = require('../src/rmg/templates/coldshadowsFantasy.json')["Coldshadow's Fantasy"];

const ids = Object.keys(tpl.zones);
const zones = ids.map(id => ({ id: +id, type: tpl.zones[id].type, owner: tpl.zones[id].owner || 0, forcedLevel: tpl.zones[id].forcedLevel || null }));
const at = id => ids.indexOf(String(id));
const conns = tpl.connections.map(c => ({ aRef: { l: 0, i: at(c.a) }, bRef: { l: 0, i: at(c.b) } }));
const forced = new Set(zones.filter(z => z.forcedLevel === 'underground').map(z => z.id));
const W = 200, H = 200;
const left = x => x < W / 2, top = y => y < H / 2;
const slotOf = (a) => (top(a.y) ? 'top' : 'bottom') + '-' + (left(a.x) ? 'left' : 'right');
const run = starts => surfaceCluster(zones, conns, W, H, 0, forced, starts);
const place = o => ({ owner: o[0], x: o[1], y: o[2], l: 0 });

test('six players on the left and right edges: each junction stands on the side of the starts it serves', () => {
	// the player's game: zones 1, 2 (junction 17) on the left, 3, 4 (junction 18) on the right, 5 top left (junction 19), 8 top right (junction 20)
	const a = run([[1, 23, 115], [2, 30, 175], [3, 182, 117], [4, 169, 177], [5, 23, 23], [8, 178, 21]].map(place));
	assert.ok(left(a[at(17)].x), `junction 17 serves starts 1 and 2 on the left: ${JSON.stringify(a[at(17)])}`);
	assert.ok(!left(a[at(18)].x), `junction 18 serves starts 3 and 4 on the right: ${JSON.stringify(a[at(18)])}`);
	assert.ok(left(a[at(19)].x) && top(a[at(19)].y), `junction 19 serves starts 5 (top left): ${JSON.stringify(a[at(19)])}`);
	assert.ok(!left(a[at(20)].x) && top(a[at(20)].y), `junction 20 serves start 8 (top right): ${JSON.stringify(a[at(20)])}`);
	assert.strictEqual(new Set(zones.map((z, i) => (a[i] && z.id !== 21 ? slotOf(a[i]) : null)).filter(Boolean)).size, 4, 'four junctions take four different slots');
	assert.deepStrictEqual({ x: a[at(21)].x, y: a[at(21)].y }, { x: 100, y: 100 }, 'the hub stays in the middle');
});

test('no seated start: the ring keeps the zone order it had', () => {
	const a = run([]), b = run(null);
	for (const r of [a, b]) {
		assert.strictEqual(slotOf(r[at(17)]), 'bottom-right');
		assert.strictEqual(slotOf(r[at(18)]), 'bottom-left');
		assert.strictEqual(slotOf(r[at(19)]), 'top-left');
		assert.strictEqual(slotOf(r[at(20)]), 'top-right');
	}
});

test('starts already beside the order the ring had: nothing moves', () => {
	// 1 and 2 bottom right, 3 and 4 bottom left, 5 top left, 8 top right
	const a = run([[1, 170, 120], [2, 170, 180], [3, 30, 180], [4, 30, 120], [5, 23, 23], [8, 178, 21]].map(place));
	assert.strictEqual(slotOf(a[at(17)]), 'bottom-right');
	assert.strictEqual(slotOf(a[at(18)]), 'bottom-left');
	assert.strictEqual(slotOf(a[at(19)]), 'top-left');
	assert.strictEqual(slotOf(a[at(20)]), 'top-right');
});

// the layout pick on the player's own game: the kept layout has every seated start's way (its door link and the link on to a junction) on a shared border, and no start zone starved
// seeds 4 and 5: the draw with the fewest links missing parts a start from its way, another one with as many does not (S754, 2026-12-25)
for (const [seed, name] of [['829015609', 'The player\'s 200x200 six-player game (seed 829015609)'], ['4', '200x200 six players, seed 4'], ['5', '200x200 six players, seed 5']]) test(`${name}, layout only: the kept layout has no chain link missing and no start zone starved`, { timeout: 300000 }, () => {
	const { spawnSync } = require('child_process');
	const path = require('path');
	const { genEnv } = require('./_vcmi');
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--layout', '1', '--w', '200', '--h', '200', '--players', '6', '--humans', '3',
		'--seed', seed, '--template', "Coldshadow's Fantasy", '--out', path.join(require('os').tmpdir(), `vmapgen_ring_${process.pid}.vmap`)],
	{ encoding: 'utf8', timeout: 280000, cwd: path.join(__dirname, '..'), windowsHide: true, env: { ...genEnv(), VMAPGEN_LAYOUT_TRACE: '1' } });
	const err = r.stderr || '';
	const kept = /zone layout (\d+) of (\d+) kept, (\d+) of 22 template links/.exec(err);
	assert.ok(kept, 'no layout line: ' + err.slice(-600));
	// up to three size draws are laid and any of them may be kept (plan.js chooseTemplateLayout): the generator says which; the last 32 lines of the trace are the last draw's (a false red on 09a394f7, S754)
	const mine = err.split(/\r?\n/).filter(l => /^\[layout\] L0 kept size draw \d of \d made /.test(l)).pop();
	assert.ok(mine, 'the trace does not say which size draw was kept');
	assert.ok(mine.includes(`: k${Number(kept[1]) - 1} lost 0 missing ${kept[3]} `), `${mine} is not the layout the map takes: ${kept[0]}`);
	assert.match(mine, / chain 0 start-starved 0$/, mine);
	assert.ok(/the dragon ring turned to the starts it serves/.test(err), 'the ring turned to the starts');
});

