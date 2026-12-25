/**
 * take-after-joins.test.js - S048: the pass that evens what each start takes with no fight runs after the last pass that shuts ground between zones. When it ran
 * before, a start with an open way out was counted with the loot beyond it, the others were raised toward that figure, and then the way was shut.
 * One Classic map on which the late zone joins act; the generator's own log gives the order.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { genEnv } = require('./_vcmi');

const ROOT = path.join(__dirname, '..');

// 36x36 with a cave level since 2026-12-22: with the drawn starts and the larger zones (S042, S500) no such join is left on seeds 1 to 11 of 72x72
test('36x36 eight players two levels: the takes are evened after the zone joins of the late passes', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'take-joins-'));
	try {
		let acted = 0;
		for (const seed of [41, 47, 52]) {
			const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'main', 'generate-cli.js'), '--w', '36', '--h', '36', '--underground', '1', '--players', '8', '--seed', String(seed),
				'--out', path.join(dir, `t${seed}.vmap`)], { encoding: 'utf8', cwd: ROOT, env: genEnv(), windowsHide: true, timeout: 240000 });
			assert.strictEqual(r.status, 0, r.stderr.slice(-800));
			const joins = r.stderr.indexOf('zone joins after the start passes'), takes = r.stderr.indexOf("starts' take with no fight");
			if (joins < 0 || takes < 0) continue;
			acted++;
			assert.ok(joins < takes, `seed ${seed}: the takes were evened before the zone joins`);
		}
		assert.ok(acted > 0, 'the premise: both passes acted on one of the seeds');
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
