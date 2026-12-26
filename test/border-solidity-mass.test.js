/**
 * border-solidity-mass.test.js - S442 (the lead: Classic modelled on the originals, whose blocked share of land runs 0.53 to 0.72, median 0.66; ours sat at 0.55 to 0.58 at every Border solidity).
 * From Band (0.5) to Solid (1) the free layout grows an interior row of scenery after every object is placed (rimfill.js, massOf in biomes.js): the blocked share rises, no object loses its room
 * and no visiting tile closes. A template map is unchanged.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv } = require('./_vcmi');
const sight = require('../tools/mapsight/lib/sight.js');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'src', 'main', 'generate-cli.js');
const OUT = path.join(require('os').tmpdir(), 'border-solidity-mass-' + process.pid);
const make = (solidity, extra) => {
	require('fs').mkdirSync(OUT, { recursive: true });
	const out = path.join(OUT, 's' + solidity + (extra ? 'x' : '') + '.vmap');
	const r = spawnSync(process.execPath, [CLI, '--template', 'Classic', '--w', '72', '--h', '72', '--players', '4', '--underground', '0', '--seed', '3', '--feel', '0.5', '--bio.borderSolidity', String(solidity), '--out', out],
		{ encoding: 'utf8', cwd: ROOT, env: { ...genEnv(), ...(extra || {}) }, windowsHide: true, timeout: 240000 });
	assert.strictEqual(r.status, 0, r.stderr);
	const M = sight.load(out);
	const n = M.W * M.H; let land = 0, bl = 0;
	for (let i = 0; i < n; i++) { if (M.terr[i] === 'wt') continue; land++; if (M.blocked[i]) bl++; }
	return { share: bl / land, objects: M.objs.length };
};

test('Solid carries more blocked ground than Band on the free layout, without losing objects', () => {
	const band = make(0.5), solid = make(1);
	assert.ok(solid.share >= band.share + 0.03, 'Band ' + band.share.toFixed(3) + ' Solid ' + solid.share.toFixed(3));
	assert.ok(solid.objects >= band.objects * 0.97, 'objects ' + band.objects + ' to ' + solid.objects);
});

test('the interior row is what VMAPGEN_MASS=0 takes away: at Solid less ground is blocked without it, at Band there is none to take', () => {
	// the rim lobes are full at Solid and absent at Band, so the two differ without the row too: by 0.032 to 0.068 on six seeds of a7719115 (2026-12-23), where this test once asked for less than 0.04
	const solid = make(1), without = make(1, { VMAPGEN_MASS: '0' });
	assert.ok(solid.share >= without.share + 0.02, 'Solid ' + solid.share.toFixed(3) + ', without the row ' + without.share.toFixed(3));
	assert.strictEqual(make(0.5, { VMAPGEN_MASS: '0' }).share, make(0.5).share);
});
