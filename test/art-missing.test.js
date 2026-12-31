/**
 * art-missing.test.js (S752, 2026-12-25)
 *
 * Without the game's pictures the scenery is laid blind: the generator has to say so (the maps of a blind test were made that way and nothing in the log told it). No map is made.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { artMissing } = require('../src/biome/content');
const { TEST_ROOT, testTmp } = require('./_vcmi');

test('the line comes when more than half of the pictures are missing, and not for a few', () => {
	assert.match(artMissing({ asked: 400, blind: 400 }), /WARNING: 400 of 400 pictures not found/); assert.strictEqual(artMissing({ asked: 400, blind: 12 }), null); assert.strictEqual(artMissing({ asked: 5, blind: 5 }), null, 'too few asked to say');
});

test('a run with no game folder counts every picture as missing', () => {
	const env = { ...process.env, VMAPGEN_SPRITE_ROOT: '', VCMI_USER_DIR: '', VCMI_ROOT: __dirname };
	const r = spawnSync(process.execPath, ['-e', `const C = require(${JSON.stringify(path.join(__dirname, '../src/biome/content.js'))}); for (let i = 0; i < 30; i++) C.artPix({ animation: 'avltr' + i + '.def', mask: ['VV', 'VB'] }); console.log(C.artMissing())`], { encoding: 'utf8', env, windowsHide: true });
	assert.match(r.stdout, /WARNING: 30 of 30 pictures not found/, r.stderr.slice(-300));
});

// our own runs stop, a player's game goes on (the lead, 2026-12-25: "a PLAYER's game must never fail to make a map because of it"): the lobby names its user folder on the command line
const cli = more => { const out = path.join(testTmp(), `vmapgen_noart_${process.pid}.vmap`), env = { ...process.env, VCMI_ROOT: TEST_ROOT }; delete env.VCMI_USER_DIR; delete env.VMAPGEN_SPRITE_ROOT;
	const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '36', '--h', '36', '--players', '2', '--seed', '3', '--settingsVersion', '2', '--out', out, ...more], { encoding: 'utf8', timeout: 200000, cwd: path.join(__dirname, '..'), windowsHide: true, env }), made = fs.existsSync(out);
	for (const f of [out, out + '.zones.json']) try { fs.unlinkSync(f); } catch (e) { /* not made */ } return { ...r, made }; };

test('a run of our own without the art stops and says why; --noart 1 lets it go on', () => {
	const r = cli([]); assert.strictEqual(r.status, 3); assert.match(r.stderr, /^Error: the game's pictures were not found/m); assert.strictEqual(r.made, false);
	const q = cli(['--noart', '1']); assert.strictEqual(q.status, 0, q.stderr.slice(-400)); assert.strictEqual(q.made, true); assert.match(q.stderr, /^Warning: the game's pictures/m);
});

test('the lobby\'s run makes the map and hands the warning back', () => {
	const empty = path.join(testTmp(), `vmapgen_noart_user_${process.pid}`); fs.mkdirSync(empty, { recursive: true });
	try { const r = cli(['--vcmiuserdir', empty]); assert.strictEqual(r.status, 0, r.stderr.slice(-400)); assert.strictEqual(r.made, true); assert.doesNotMatch(r.stdout + r.stderr, /^Error: /m); assert.match(r.stdout, /"warning":"the game's pictures were not found/); } finally { fs.rmdirSync(empty); }
});
