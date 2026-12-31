/**
 * mine-slider.test.js - the Mines slider on a template map (the player, 2026-10-04: the slider adjusts around the default for the map and
 * template, as the Neutral town slider does). A zone's template mines times the slider; 1x leaves them as they are.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { scaledMines } = require('../src/biome/plan');

const zone = { wood: 1, ore: 1, gold: 1, gems: 1 };
const total = m => Object.values(m).reduce((a, b) => a + b, 0);

test('1x leaves the template mines as they are', () => {
	assert.strictEqual(scaledMines(zone, 1), zone);
});

test('0 takes every mine, 2x doubles, 0.5x halves without rounding each one up', () => {
	assert.strictEqual(total(scaledMines(zone, 0)), 0);
	assert.strictEqual(total(scaledMines(zone, 2)), 8);
	assert.strictEqual(total(scaledMines(zone, 0.5)), 2);
});

test('a zone with no mines, or a slider that is not a number, is left alone', () => {
	assert.strictEqual(scaledMines(null, 2), null);
	assert.strictEqual(scaledMines(zone, undefined), zone);
});

test('the fraction left over carries to the next resource', () => {
	const m = scaledMines({ wood: 1, ore: 1, sulfur: 1 }, 1.5);
	assert.strictEqual(total(m), 4);
});

test('above 1x the template\'s own set goes down first, then the set once more a round, so a full zone lacks some of each kind (S358, the Reviewer: Golems Aplenty at 3x had 0 to 6 gold mines where 1x has 8)', () => {
	const { spawnSync } = require('child_process'), fs = require('fs'), path = require('path'), { genEnv, testTmp } = require('./_vcmi'), sight = require('../tools/mapsight/lib/sight');
	const mines = density => {
		const out = path.join(testTmp(), `vmapgen_mines_${density}.vmap`), r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', '0', '--template', 'Golems Aplenty', '--w', '72', '--h', '72', '--players', '4', '--seed', '94',
			'--bio.mineDensity', String(density)], { encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
		assert.strictEqual(r.status, 0, r.stderr.slice(-600));
		const M = sight.load(out), n = { gold: 0, all: 0 }; for (const o of M.objs) if (o.type === 'mine') { n.all++; if (o.subtype === 'goldMine') n.gold++; }
		for (const f of [out, out + '.zones.json']) fs.rmSync(f, { force: true });
		return n;
	};
	const one = mines(1), three = mines(3);
	assert.ok(three.gold >= one.gold, `gold mines ${one.gold} at 1x, ${three.gold} at 3x`); assert.ok(three.all > one.all * 1.3, `mines ${one.all} at 1x, ${three.all} at 3x`);
});
