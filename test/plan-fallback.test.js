// A Classic map is planned from the originals where it can be (S907); where it cannot, or the plan fails, it is Classic without a type, as in 0.3.41. Two maps of 72 by 72 and one small one are made.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');

const make = (name, args, env = {}) => {
	const out = path.join(testTmp(), name);
	const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'main', 'generate-cli.js'), '--players', '2', '--seed', '7', '--template', 'Classic Scenarios', '--bio.scenario', '2', '--out', out, ...args],
		{ env: { ...genEnv(), ...env }, encoding: 'utf8', timeout: 600000, windowsHide: true });
	return { run, out, said: `${run.stdout}${run.stderr}` };
};
const options = out => JSON.parse(fs.readFileSync(`${out}.zones.json`, 'utf8')).options;

test('a planned map that fails is made again without a plan, and a map comes out', () => {
	const r = make('plan-fail.vmap', ['--w', '72', '--h', '72'], { VMAPGEN_PLAN_FAIL: '1' });
	assert.strictEqual(r.run.status, 0, r.said.slice(-600));
	assert.match(r.said, /Classic without a plan is made instead/);
	assert.ok(fs.existsSync(r.out), 'the map is there');
	assert.strictEqual(options(r.out).noplan, '1');
});

test('the scenario Open Country is planned at 36 and at 72 (S951)', () => {
	const small = make('plan-small.vmap', ['--w', '36', '--h', '36']);
	assert.strictEqual(small.run.status, 0, small.said.slice(-600));
	assert.match(small.said, /classic type: Open Country[\s\S]*the map's plan/);
	const plain = make('plan-72.vmap', ['--w', '72', '--h', '72']);
	assert.strictEqual(plain.run.status, 0, plain.said.slice(-600));
	assert.match(plain.said, /classic type: Open Country[\s\S]*the map's plan/);
});
