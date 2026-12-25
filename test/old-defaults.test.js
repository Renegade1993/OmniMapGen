/**
 * old-defaults.test.js - numbers a lobby stored by itself are no choice of the player's (S358, S385; the lead 2026-12-22). K's lobby of November 21st held 58 sliders, 55 of them written by
 * the lobby's old Reset at their plain default; the generator took all 58 as set by hand, and Classic's bands and draws skipped them. mod/old-defaults.json lists the defaults of the
 * published versions; without --settingsVersion 2 such a number is Template, with it every number is law. The maps here are plans (--layout 1): no map is written.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv } = require('./_vcmi');

const ROOT = path.join(__dirname, '..'), CLI = path.join(ROOT, 'src', 'main', 'generate-cli.js');
const { KNOBS } = require('../src/biome/knobs'), { defer } = require('../src/main/leverStates'), LIST = require('../mod/old-defaults.json');
// what K's lobby sent on 2026-11-21 (live map 1709038892); layoutFamily, richPlacement and compOnly are K's own
const K58 = { compOnly: 0, artifactDensity: 0.006, artifactRichness: 0.5, biomeWobble: 0.6, bonusDensity: 1, borderSolidity: 1, chokeGuardRatio: 0.7, decorDensity: 1, dragonIslandLayout: 0, dwellingDensity: 1,
	guardBottlenecks: 1, guardDensity: 1, guardDistance: 0, guardDwellings: 1, guardGradient: 0, guardMines: 1, guardPortals: 2, guardShare: 1, guardTreasure: 1, highLootRatio: 0.25, interconnectPortal: 0.2,
	interconnectivity: 0.6, islandShape: 1, layoutFamily: 7, lootGuardWeight: 1, lowLootRatio: 0.25, mineDensity: 1, mineGuardWeight: 1, monsterStrength: 0, objectGuardShare: 0.75, openPathNoRoad: 0.55,
	openPathRoad: 0.26, pickupDensity: 1, resourceDensity: 1, richPlacement: 3, riverAmount: 1, roadCobblestone: 1, roadDirt: 1, roadGravel: 1, roadNetwork: 1, roadType: 2, stackScale: 1, startZoneShare: 0.5,
	starterMines: 1, subterraneanGateRatio: 1, subterraneanNarrow: 0.6, subterraneanOpen: 0.57, teams: 1, townRatio: 0.1, waterAccess: 2, waterBuildings: 1, waterContent: 0, waterCoverage: 0, waterShape: 8,
	waterTreasure: 1, zoneCap: 300, zoneCells: 400, zoneSizeVariety: 0 };
const OWN = { compOnly: 0, layoutFamily: 7, richPlacement: 3 };
const args = o => Object.entries(o).flatMap(([k, v]) => ['--bio.' + k, String(v)]);
const plan = (bio, more = [], env = { VMAPGEN_OLD_DEFAULTS: undefined }) => {
	const e = genEnv(env); if (e.VMAPGEN_OLD_DEFAULTS === undefined) delete e.VMAPGEN_OLD_DEFAULTS;
	const r = spawnSync(process.execPath, [CLI, '--layout', '1', '--w', '144', '--h', '144', '--players', '4', '--humans', '4', '--seed', '601', ...args(bio), ...more], { encoding: 'utf8', cwd: ROOT, env: e, windowsHide: true, timeout: 240000 });
	assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
	const out = r.stdout.split('\n'), settings = out.find(l => l.startsWith('settings:')) || '', layout = out.filter(l => l.startsWith('{')).pop();
	assert.ok(layout, 'a layout line');
	return { settings, layout, old: out.find(l => l.startsWith('old numbers:')) || '', zones: (settings.match(/zoneCells ([0-9.]+)/) || [])[1] };
};

test('the list has every slider but the game\'s own choices, and no value that is an answer today', () => {
	assert.strictEqual(LIST.settingsVersion, 2);
	for (const k of KNOBS) if (!k.cli && !k.stock) assert.ok((LIST.params[k.key] || []).includes(k.default) || !Object.keys(K58).includes(k.key), `${k.key} default ${k.default}`);
	for (const k of KNOBS) if (k.stock) assert.ok(!(k.key in LIST.params), `${k.key} is an answer the player sees`);
	assert.deepStrictEqual(LIST.params.guardPortals, [2], 'Off on Guards at portals is a player\'s choice');
	const st = defer(Object.fromEntries(Object.entries(K58).map(([k, v]) => [k, String(v)])), KNOBS, true, new Set(), LIST.params);
	assert.deepStrictEqual(Object.keys(st.opt).filter(k => !KNOBS.find(q => q.key === k && q.stock)).sort(), ['layoutFamily', 'richPlacement'], 'of the sliders K\'s own two are left');
});

test('K\'s 58 stored numbers plan the map that K\'s own three plan', { timeout: 600000 }, () => {
	const all = plan(K58), own = plan(OWN);
	assert.ok(Number(own.zones) > 800, `the size band speaks: ${own.settings}`);
	assert.strictEqual(all.layout, own.layout);
	assert.match(all.old, /^old numbers: 51 an older lobby stored by itself/); assert.strictEqual(own.old, '');
});

test('with the mark every number is law, one equal to an old default too', { timeout: 600000 }, () => {
	const law = plan(K58, ['--settingsVersion', '2']), before = plan(K58, [], { VMAPGEN_OLD_DEFAULTS: '0' }), own = plan(OWN), marked = plan(OWN, ['--settingsVersion', '2']);
	assert.strictEqual(law.layout, before.layout, 'as the generator read them before');
	assert.notStrictEqual(law.layout, own.layout);
	assert.strictEqual(marked.layout, own.layout, 'a lobby with nothing old in it is the same with the mark and without');
});

test('the built mod has the list in its root, beside template-info.json, and names settingsVersion: the lobby sends the mark only to a module with both (S385, DMB)', () => {
	const { skeletonEntries, buildModJson } = require('../tools/make_mod'), files = new Map(skeletonEntries());
	assert.ok(files.has('old-defaults.json') && files.has('template-info.json'), [...files.keys()].slice(0, 12).join());
	const list = JSON.parse(files.get('old-defaults.json').toString('utf8'));
	assert.strictEqual(list.settingsVersion, 2); assert.deepStrictEqual(list.params.zoneCells, [400]);
	const text = require('fs').readFileSync(path.join(ROOT, 'mod', 'mod.json'), 'utf8').replace(/\r\n/g, '\n');
	for (const o of [{ pager: false, atBegin: false }, { pager: true, atBegin: true, classic: true, api4: true }]) assert.ok(JSON.parse(buildModJson(text, o)).mapGenerator.arguments.includes('settingsVersion'));
});
