/**
 * start-ways.test.js
 *
 * S634 / S639 (the player, 2026-11-29: "purple has to go all the way through these mid-biomes to my base biome and past it to get to the mid through my front door ...
 * locked out of dragon and high-tier biomes by another player's front door"; 2026-12-01: "lets make sure this check becomes a permanent part of our template diagnostics").
 * TemplateFactory/tools/mapmeasure/start_ways.js counts the starts LOCKED: no way on foot (monoliths off) to a middle zone that avoids every other seated player's start zone and the
 * door zones linked to it. Pinned on a few fixed seeds: none locked. the player's own game (200x200, six players, Coldshadow's Fantasy, seed 829015609) had purple locked on 0.3.38.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv } = require('./_vcmi');

const ROOT = process.env.TF_ROOT || (function up(d) { return fs.existsSync(path.join(d, 'TemplateFactory')) || path.dirname(d) === d ? d : up(path.dirname(d)); })(__dirname);
const TOOL = path.join(ROOT, 'TemplateFactory', 'tools', 'mapmeasure', 'start_ways.js');
const SIGHT = path.join(__dirname, '..', 'tools', 'mapsight', 'lib', 'sight.js');
const TEMPLATES = path.join(__dirname, '..', 'src', 'rmg', 'templates');

function ways(opts, tag) {
	const out = path.join(os.tmpdir(), `vmapgen_ways_${process.pid}_${tag}.vmap`), js = out + '.ways.json';
	try {
		const args = [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out];
		for (const [k, v] of Object.entries(opts)) args.push('--' + k, String(v));
		const g = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 900000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv(), maxBuffer: 1 << 28 });
		assert.strictEqual(g.status, 0, (g.stderr || '').slice(-600));
		const m = spawnSync(process.execPath, [TOOL, out, '--json', js, '--templates', TEMPLATES, '--sight', SIGHT], { encoding: 'utf8', timeout: 280000, windowsHide: true, env: genEnv() });
		assert.strictEqual(m.status, 0, (m.stderr || '') + (m.stdout || ''));
		return { r: JSON.parse(fs.readFileSync(js, 'utf8')), text: m.stdout };
	} finally {
		for (const f of [out, out + '.zones.json', js]) try { fs.unlinkSync(f); } catch (e) { /* gone already */ }
	}
}

const have = fs.existsSync(TOOL);

test('The player\'s 11-29 game (200x200, six players, Coldshadow\'s Fantasy, seed 829015609): no start is locked out of the middle', { timeout: 1200000, skip: have ? false : 'start_ways.js is not at ' + TOOL }, () => {
	const { r, text } = ways({ w: 200, h: 200, players: 6, humans: 3, seed: 829015609, template: "Coldshadow's Fantasy" }, 'k');
	assert.strictEqual(r.measured, true, text);
	assert.strictEqual(r.count, 6, 'six seated starts: ' + text);
	assert.strictEqual(r.locked, 0, text);
	assert.strictEqual(r.starts.filter(s => s.lockedWithPortals).length, 0, text);
});

test('Coldshadow\'s Fantasy 108x108 four players seed 1 and six players seed 2: no start is locked out of the middle', { timeout: 1200000, skip: have ? false : 'start_ways.js is not at ' + TOOL }, () => {
	for (const [players, seed] of [[4, 1], [6, 2]]) {
		const { r, text } = ways({ w: 108, h: 108, players, humans: 1, seed, template: "Coldshadow's Fantasy" }, `s${seed}`);
		assert.strictEqual(r.measured, true, text);
		assert.strictEqual(r.locked, 0, `players ${players} seed ${seed}: ${text}`);
	}
});

test('a free layout has no template links: start_ways.js says so and measures nothing', { timeout: 600000, skip: have ? false : 'start_ways.js is not at ' + TOOL }, () => {
	const { r } = ways({ w: 72, h: 72, players: 2, humans: 1, seed: 1 }, 'free');
	assert.strictEqual(r.measured, false);
	assert.match(r.reason, /no template links/);
});
