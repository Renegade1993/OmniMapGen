/**
 * planned-starts-apart.test.js (S752, 2026-12-25)
 *
 * On a planned map without mods no start walks into another start's land, into the wild land or into one it shares without a fight. Without mods the stacks are placeholders of a level, "any creature of level 5": the plan rated
 * them 0, found none to copy, and every gate, door and niche it cut stayed without a stack; 6 of 47 starts on 13 such maps walked into another start's land. Makes three maps.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const S = require('../tools/mapsight/lib/sight.js');
const PLACES = { maps: 0, all: 0, close: 0, obelisks: 0, asked: 0 };   // filled by the maps below, read by the last test

for (const [seed, side, players] of [[830057103, 72, 6], [830057107, 72, 2], [830057119, 72, 3]]) test(`seed ${seed}, ${side}x${side} for ${players}, no mods: every start stays in its own land until it fights`, () => {
	const out = path.join(testTmp(), `vmapgen_apart_${process.pid}_${seed}.vmap`), r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--declaremods', '0', '--noart', '1', '--w', String(side), '--h', String(side), '--players', String(players), '--humans', String(players), '--bio.compOnly', '0', '--template', 'Classic Scenarios', '--bio.scenario', '2', '--seed', String(seed), '--out', out], { encoding: 'utf8', timeout: 300000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	try {
		assert.strictEqual(r.status, 0, r.stderr.slice(-600)); assert.match(r.stderr, /the map's plan \(middle\)/, 'a planned map');
		const M = S.load(out), Z = JSON.parse(fs.readFileSync(out + '.zones.json', 'utf8')).levels[0].zone, W = M.W, at = ([x, y]) => y * W + x, starts = S.starts(M).filter(s => !s.l), stacks = M.objs.filter(o => !(o.l || 0) && /^(monster|randomMonster)/.test(o.type));
		assert.ok(stacks.some(o => /^randomMonsterLevel/.test(o.type)), 'the stacks are placeholders of a level, the case this test is for'); assert.ok(1000 * stacks.length / (W * M.H) >= 7.5, `${stacks.length} stacks`); assert.strictEqual(starts.length, players);
		for (const s of starts) {
			const town = M.objs.find(o => o.cls === 'town' && !(o.l || 0) && Math.max(Math.abs(o.at[0] - s.at[0]), Math.abs(o.at[1] - s.at[1])) <= 1), home = Z[at(s.at)], q = M.approach(town).filter(c => !M.blocked[c]), seen = new Set(q); let away = 0; assert.ok(q.length, 'the gate is free');
			for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; if (Z[q[h]] !== home) away++; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if (!M.inb(x + a, y + b)) continue; const c = (y + b) * W + x + a; if (seen.has(c) || !M.ground(c) || M.blocked[c] || M.guardOf[c] >= 0) continue; seen.add(c); q.push(c); } }
			assert.ok(away < 10, `the start at ${s.at} walks ${away} tiles of another land without a fight`); assert.ok(seen.size > 60, `the start at ${s.at} walks ${seen.size} tiles`);
		}
		// the big buildings keep apart (content.js roomWish): with no such rule 30 percent of them had another within three tiles, on 100 originals 14 to 17 (bigpairs.js)
		const big = M.objs.filter(o => !(o.l || 0) && o.at && (/^(mine|creatureBank|crypt|dragonUtopia|pyramid|town|randomTown)$/.test(o.type) || /dwelling|creatureGenerator/i.test(o.type))).map(o => o.at), lonely = p => Math.min(...big.filter(q => q !== p).map(q => Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]))));
		PLACES.all += big.length; PLACES.close += big.filter(p => lonely(p) <= 3).length; PLACES.maps++;
		// a map has the kinds of building of the original it follows (ownkinds.json): nine of the 35 have no obelisk, nor has a map that follows one of them; on 42 maps 270 stood, 283 asked (2026-12-26)
		const its = (require('../src/biome/ownkinds.json').buildings[require('../src/biome/bodies').drawCharacter(seed).row].obelisk || 0) * W * M.H / 1000, stand = M.objs.filter(o => !(o.l || 0) && o.type === 'obelisk').length; if (!its) assert.strictEqual(stand, 0, `${stand} obelisks, its original has none`); PLACES.obelisks += stand; PLACES.asked += its;
	} finally { for (const f of [out, out + '.zones.json', out.replace(/\.vmap$/, '.zonedump.json')]) fs.rmSync(f, { force: true }); }
});

test('on these maps the mines, dwellings, guarded places and castles stand apart, and there are as many obelisks as on their originals', () => {
	assert.strictEqual(PLACES.maps, 3, 'read on all three'); assert.ok(PLACES.all >= 90, `${PLACES.all} of them`); assert.ok(PLACES.close <= 0.27 * PLACES.all, `${PLACES.close} of ${PLACES.all} have another one within three tiles`); assert.ok(PLACES.asked > 5 && Math.abs(PLACES.obelisks - PLACES.asked) < 0.65 * PLACES.asked, `${PLACES.obelisks} obelisks, ${PLACES.asked.toFixed(1)} asked`);
});
