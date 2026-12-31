// Classic Scenarios (S926, S931, S947): a template of its own whose Subtemplate picks a scenario; Classic itself never draws one. Two maps are made.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const CT = require('../src/rmg/classicTypes');

const make = (name, args) => {
	const out = path.join(testTmp(), name);
	const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'main', 'generate-cli.js'), '--players', '2', '--seed', '7', '--out', out, ...args],
		{ env: genEnv(), encoding: 'utf8', timeout: 900000, windowsHide: true });
	return { status: run.status, said: `${run.stdout}${run.stderr}`, out };
};

test('the table: a scenario that is off is never drawn, and with one on the list is not offered', () => {
	for (let seed = 1; seed <= 200; seed++) assert.ok(CT.pickScenario(0, String(seed)).on);
	assert.strictEqual(CT.scenariosListed(), CT.scenariosOn().length > 1);
	// the pack takes a listed scenario's name out of the lobby's list: the generator still has to find its template (the Reviewer, December 31st)
	const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mod', 'approved-templates.json'), 'utf8'));
	for (const s of CT.scenariosOn()) if (s.template) delete j.approved[s.template];
	const cut = path.join(testTmp(), `approved_${process.pid}.json`);
	fs.writeFileSync(cut, JSON.stringify(j));
	try {
		const r = spawnSync(process.execPath, ['-e', 'const t = require("./src/rmg/template"); for (const s of require("./src/rmg/classicTypes").scenariosOn()) if (s.template) t.loadTemplate(s.template);'],
			{ cwd: path.join(__dirname, '..'), encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...genEnv(), VMAPGEN_APPROVED_TEMPLATES: cut } });
		assert.strictEqual(r.status, 0, (r.stderr || '').slice(-400));
	} finally { fs.rmSync(cut, { force: true }); }
	assert.ok(CT.isScenarios('classic scenarios') && !CT.isScenarios('Classic'));
});

test('Classic Scenarios makes its scenario, and Classic draws none', () => {
	const s = make('scen.vmap', ['--w', '72', '--h', '72', '--template', 'Classic Scenarios', '--bio.scenario', '1', '--accommodate', 'size,players,humans,underground']);
	assert.strictEqual(s.status, 0, s.said.slice(-600));
	assert.match(s.said, /classic scenario: Golems Aplenty/);
	const c = make('scen-classic.vmap', ['--w', '72', '--h', '72', '--bio.scenario', '1']);
	assert.strictEqual(c.status, 0, c.said.slice(-600));
	assert.doesNotMatch(c.said, /classic scenario:/);
	// a lobby that remembers a scenario by its template's name, once that name has left the list
	if (CT.scenariosListed()) {
		const g = make('scen-remembered.vmap', ['--w', '72', '--h', '72', '--template', 'Golems Aplenty', '--accommodate', 'size,players,humans,underground']);
		assert.strictEqual(g.status, 0, g.said.slice(-600));
		assert.match(g.said, /classic scenario: Golems Aplenty/);
	}
});
