/**
 * quest-artifacts-map.test.js - on a map as it is written, every seer's hut can be served: the artifact it asks for lies there by name, drawn as itself, and is out of the map's random draws (S393, 2026-12-22).
 * Which artifacts a hut may ask for is read from the game's own data (ARTRAITS.TXT, OBJECTS.TXT): VMAPGEN_SPRITE_ROOT names a folder that has them. Without it every hut asks for
 * resources, and the test says so.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), path = require('path'), { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi'), sight = require('../tools/mapsight/lib/sight');
const DATA = process.env.VMAPGEN_SPRITE_ROOT || '';
const bare = s => String(s).split(':').pop();

for (const [name, args] of [['Jebus Cross 108x108', ['--template', 'Jebus Cross', '--w', '108', '--h', '108', '--players', '4']], ['no template 108x108', ['--w', '108', '--h', '108', '--players', '4']]])
	test(`${name}: every seer's hut asks for what lies on the map, and every mod on it is named`, { timeout: 200000 }, () => {
		const out = path.join(testTmp(), `vmapgen_quest_${process.pid}_${args.length}.vmap`);
		const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', DATA ? '1' : '0', '--seed', '4', ...(DATA ? ['--vcmiuserdir', DATA] : []), ...args],
			{ encoding: 'utf8', timeout: 180000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
		assert.strictEqual(r.status, 0, r.stderr.slice(-600));
		const M = sight.load(out), huts = M.objs.filter(o => o.type === 'seerHut'), lying = new Map(M.objs.filter(o => o.type === 'artifact').map(o => [bare(o.subtype), o]));
		assert.ok(huts.length > 0, 'no hut on this map');
		const asked = huts.map(h => h.options.quest.limiter).filter(l => { if (l.artifacts.length) return true; assert.ok(Object.keys(l.resources || {}).length === 1); return false; }).map(l => bare(l.artifacts[0]));
		if (DATA) assert.ok(asked.length > 0, 'every hut asks for resources'); else assert.strictEqual(asked.length, 0);
		assert.strictEqual(new Set(asked).size, asked.length, 'two huts ask for one artifact');
		for (const id of asked) { assert.ok(lying.has(id), `${id} lies nowhere`); assert.ok(!/avarand/i.test(lying.get(id).template.animation), `${id} is drawn as a random artifact`); }
		const none = (((M.header || {}).allowedArtifacts || {}).noneOf || []).map(bare);
		// every mod with something on the map is named in its file, the asked artifacts' among them
		if (DATA) { const { readOwners, leftOut } = require('../tools/harness/mods_named'); assert.deepStrictEqual(leftOut(readOwners(genEnv().VCMI_ROOT, DATA), { header: M.header, objects: M.objs }).map(r => `${r.mods}: ${r.what}`), []); }
		if (M.header) for (const id of asked) assert.ok(none.includes(id), `${id} can be drawn at random too`);
	});
