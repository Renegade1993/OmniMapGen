/**
 * spare-start-town.test.js - a start zone no player takes holds a neutral town (S037; the player, 2026-11-05: "neutral towns should be what empty starts are"; the lead's order of 2026-11-22).
 * Coldshadow's Fantasy at 72x72 with 3 players has 5 start zones with no player; the smaller-than-the-template's-smallest trim (plan.js keptNeutralTowns) took their stand-in towns first
 * (0 of 5 held one, 3 of 6 at 2 players), and now keeps one in each and trims the other neutral towns instead. The zone data is the sidecar the generator writes beside the map.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');

function gen(players, tag) {
	const out = path.join(testTmp(), `vmapgen_spare_${process.pid}_${tag}.vmap`);
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '72', '--h', '72', '--players', String(players), '--seed', '1',
		'--template', "Coldshadow's Fantasy", '--out', out], { encoding: 'utf8', timeout: 280000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	assert.strictEqual(r.status, 0, (r.stderr || '').slice(-400));
	return out;
}

function spareZones(out) {
	const sight = require('../tools/mapsight/lib/sight');
	const M = sight.load(out), j = JSON.parse(fs.readFileSync(out + '.zones.json', 'utf8'));
	let spare = 0, withTown = 0;
	for (let l = 0; l < j.levels.length; l++) {
		const L = j.levels[l], taken = new Set((L.starts || []).map(s => L.zone[s.y * M.W + s.x])), towns = new Set();
		for (const o of M.objs) if ((o.l || 0) === l && o.cls === 'town') towns.add(L.zone[o.at[1] * M.W + o.at[0]]);
		L.templateTypes.forEach((t, z) => { if (/^(playerStart|cpuStart)$/.test(t) && !taken.has(z)) { spare++; if (towns.has(z)) withTown++; } });
	}
	return { spare, withTown };
}

const clean = out => { for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* gone already */ } };

test("Coldshadow's Fantasy 72x72, 3 players: every start zone no player takes holds a town", { timeout: 600000 }, () => {
	const out = gen(3, 'p3');
	try {
		const r = spareZones(out);
		assert.ok(r.spare >= 4, `start zones with no player: ${r.spare}`);
		assert.strictEqual(r.withTown, r.spare, `${r.withTown} of ${r.spare} start zones with no player hold a town`);
	} finally { clean(out); }
});
