/**
 * controls-said.test.js - a control that cannot do what is asked says so (S811, the lead's control reading of December 28th, 2026): "Most biomes per level" below a
 * biome per start and two more, and "Guards at portals" on an open map with no portals. A plan only (--layout 1), no map is written.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv } = require('./_vcmi');
const { KNOBS } = require('../src/biome/knobs');

const ROOT = path.join(__dirname, '..');
const help = key => KNOBS.find(k => k.key === key).help;

test('Most biomes per level below a biome per start and two more is said in the log', { timeout: 300000 }, () => {
	const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'main', 'generate-cli.js'), '--layout', '1', '--w', '72', '--h', '72', '--players', '4', '--seed', '3', '--bio.zoneCap', '4'],
		{ encoding: 'utf8', cwd: ROOT, env: genEnv(), windowsHide: true, timeout: 240000 });
	assert.strictEqual(r.status, 0, (r.stderr || '').slice(-600));
	assert.match(r.stderr, /Most biomes per level is 4; this level has 6, a biome for each of its 4 starts and two more/);
	assert.match(help('zoneCap'), /never has fewer than a biome for each of its starts and two more/);
});

test('Guards at portals says that Classic has none to guard until Portal share is turned up', () => {
	assert.match(help('guardPortals'), /only when Portal share is turned up/);
});
