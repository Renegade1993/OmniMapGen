/**
 * starting-mines-off.test.js - the lever "Starting mines" Off leaves the starts without a sawmill and an ore pit, on a template too (S811, the lead's control reading of
 * December 28th, 2026: on Golems Aplenty every start kept both, because the fill laid the template's own wood and ore there and a late pass put back what was missing).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');

const ROOT = path.join(__dirname, '..');

/** Sawmills and ore pits per start zone of the map made with these settings. */
function startMines(template, more) {
	const out = path.join(testTmp(), `vmapgen_startmines_${process.pid}_${template.replace(/\W/g, '')}_${more.join('').replace(/\W/g, '') || 'on'}.vmap`);
	const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'main', 'generate-cli.js'), '--template', template, '--w', '72', '--h', '72', '--players', '4', '--underground', '0', '--seed', '5001', ...more, '--out', out],
		{ encoding: 'utf8', cwd: ROOT, env: genEnv(), windowsHide: true, timeout: 600000 });
	assert.strictEqual(r.status, 0, (r.stderr || '').slice(-600));
	const M = require('../tools/mapsight/lib/sight').load(out), L = JSON.parse(fs.readFileSync(out + '.zones.json', 'utf8')).levels[0];
	const home = new Map(L.starts.map((s, i) => [L.zone[s.y * M.W + s.x], i])), n = L.starts.map(() => 0);
	for (const o of M.objs) if ((o.l || 0) === 0 && o.type === 'mine' && /^(sawmill|orePit)$/.test(o.subtype)) { const i = home.get(L.zone[o.at[1] * M.W + o.at[0]]); if (i !== undefined) n[i]++; }
	for (const f of [out, out + '.zones.json']) fs.rmSync(f, { force: true });
	return n;
}

test('Golems Aplenty: every start has wood and ore with "Starting mines" on, none with it off', { timeout: 1500000 }, () => {
	const on = startMines('Golems Aplenty', []), off = startMines('Golems Aplenty', ['--bio.starterMines', '0']);
	assert.ok(on.length === 4 && on.every(k => k >= 2), `on: ${on}`);
	assert.deepStrictEqual(off, [0, 0, 0, 0], `off: ${off}`);
});
