/**
 * sea-starts.test.js - on Lakes and Mediterranean water a free layout's starts keep to the corners (classicStarts.js seaInside): further in they stood where the water goes, each on a square block of land with ruler-straight
 * shores (S754, 2026-12-24, 72x72 with four players, seed 11, both layouts). A block: a town with straight shores of nine tiles or more on two sides or more within eleven tiles.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), path = require('path'), fs = require('fs'), { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi'), sight = require('../tools/mapsight/lib/sight');
const { seaInside } = require('../src/rmg/classicStarts'), { WATER_SHAPES } = require('../src/biome/water'), stock = require('../src/main/stockChoices');
const at = id => WATER_SHAPES.findIndex(w => w.id === id);

test('the sea lies inside the land on Lakes and Mediterranean alone, and only where there is water', () => {
	for (const w of WATER_SHAPES) assert.strictEqual(seaInside({ waterShape: at(w.id), waterCoverage: 0.3 }), w.id === 'lakes' || w.id === 'mediterranean', w.id);
	assert.strictEqual(seaInside({ waterShape: at('mediterranean'), waterCoverage: 0 }), false); assert.strictEqual(seaInside({}), false); assert.strictEqual(seaInside({ waterCoverage: 0.2 }), true, 'no layout named is Lakes');
	assert.strictEqual(seaInside({ waterShape: at('islands'), waterCoverage: 0.45 }, 36, 36), true); assert.strictEqual(seaInside({ waterShape: at('islands'), waterCoverage: 0.45 }, 72, 72), false); assert.strictEqual(seaInside({ waterShape: at('coastal'), waterCoverage: 0.3 }, 36, 36), false);
});

test('a layout drawn by Random or left at Template is judged by what was drawn', () => {
	const settle = (shape, seed) => { const b = { waterContent: 1, waterShape: shape, waterCoverage: 0.3 }; stock.applyWaterContent(b, stock.roller(seed), { islandsShape: at('islands'), defaultCoverage: 0.2 }); return b; }, seen = new Set();
	for (let seed = 1; seed <= 40; seed++) { const b = settle(7, String(seed)), id = WATER_SHAPES[b.waterShape].id; seen.add(id); assert.strictEqual(seaInside(b), id === 'lakes' || id === 'mediterranean', `seed ${seed} ${id}`); }
	assert.ok(seen.has('lakes') && seen.has('mediterranean') && seen.has('coastal'), [...seen].join(' ')); assert.strictEqual(seaInside(settle(8, '1')), true);
});

/** Straight shores of nine tiles or more: runs of a row or column line with water on one side and land on the other, the two outermost rows left out; side: where the water lies. */
function shores(rows, W, H) {
	const wet = (x, y) => /^(wt|wa)/.test(rows[y][x]), out = [];
	const line = (n, step, put) => { let a = 2, s = 0; for (let k = 2; k <= n - 2; k++) { const t = k < n - 2 ? step(k) : 9; if (t !== s) { if ((s === 1 || s === -1) && k - a >= 9) put(a, k - 1, s); a = k; s = t; } } };
	for (let y = 2; y < H - 3; y++) line(W, x => (wet(x, y) ? 1 : 0) - (wet(x, y + 1) ? 1 : 0), (a, b, s) => out.push({ side: s > 0 ? 'N' : 'S', x0: a, x1: b, y0: y, y1: y + 1 }));
	for (let x = 2; x < W - 3; x++) line(H, y => (wet(x, y) ? 1 : 0) - (wet(x + 1, y) ? 1 : 0), (a, b, s) => out.push({ side: s > 0 ? 'W' : 'E', x0: x, x1: x + 1, y0: a, y1: b }));
	return out;
}
for (const id of ['mediterranean', 'lakes']) test(`no start of a Classic map with ${id} water stands on a square block of land`, { timeout: 400000 }, () => {
	const out = path.join(testTmp(), `vmapgen_seastarts_${process.pid}_${id}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', '0', '--w', '72', '--h', '72', '--players', '4', '--humans', '1', '--underground', '0', '--seed', '11',
		'--bio.waterShape', String(at(id)), '--bio.waterContent', '1', '--bio.waterCoverage', id === 'lakes' ? '0.2' : '0.3'], { encoding: 'utf8', timeout: 380000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	assert.strictEqual(r.status, 0, r.stderr.slice(-600));
	const M = sight.load(out), lines = shores(M.levels[0].rows, M.W, M.H), bad = []; assert.ok(M.levels[0].rows.flat().some(t => /^w/.test(t)), 'the map has water');
	for (const o of M.objs) { if (o.cls !== 'town' || o.l !== 0) continue; const [x, y] = o.entr[0];
		const sides = new Set(lines.filter(s => Math.max(s.x0 - x, x - s.x1, s.y0 - y, y - s.y1) <= 11 && ((s.side === 'N' && s.y1 <= y) || (s.side === 'S' && s.y0 >= y) || (s.side === 'W' && s.x1 <= x) || (s.side === 'E' && s.x0 >= x))).map(s => s.side));
		if (sides.size >= 2) bad.push(`(${x},${y}) ${[...sides].join('')}`); }
	for (const f of [out, out + '.zones.json']) fs.rmSync(f, { force: true });
	assert.deepStrictEqual(bad, []);
});
