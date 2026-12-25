/**
 * gold-owner.test.js - a gold mine has one guard, and no other stack stands over its entrance (S110, K 2026-11-10: "there should only need to be one
 * guard, even if there aren't any blockers"). The mine is placed with its guard's tile (src/biome/goldfront.js); a finished map with a second stack
 * over a front, or an open front, fails here, and nothing in the generator patches it afterwards.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const GOLD = require('../src/biome/goldfront');
const { mineTemplate } = require('../src/biome/economy');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');
const { footprintFits } = require('../src/biome/content');
const sight = require('../tools/mapsight/lib/sight');

const W = 30, H = 30, tpl = mineTemplate('goldMine', 'grass'), at = (x, y) => y * W + x;
const ask = (over = {}) => ({ open: () => true, stand: () => true, stackAt: () => false, ...over });

test('the guard stands straight below the entrance, where its ring covers the whole front', () => {
	const g = GOLD.guardTile(new Uint8Array(W * H), 0, W, H, tpl, 15, 15, ask());
	assert.strictEqual(g, at(14, 16));
	assert.ok(GOLD.frontOf(tpl, 15, 15, W, H).every(c => Math.abs(c % W - g % W) <= 1 && Math.abs(((c / W) | 0) - ((g / W) | 0)) <= 1));
});

test('a spot is refused when another stack already rings its front, or when no one tile covers all of it', () => {
	const b = new Uint8Array(W * H);
	assert.strictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ stackAt: c => c === at(16, 17) })), -1, 'a stack below the front');
	assert.strictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ stackAt: c => c === at(13, 14) })), -1, 'a stack at the mine\'s shoulder');
	assert.notStrictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ stackAt: c => c === at(16, 18) })), -1, 'a stack whose ring stays off the front');
	assert.strictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ stand: c => c !== at(14, 16) })), -1, 'the middle tile taken for a guard: either end leaves the other open');
	assert.strictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ open: () => false })), -1, 'no way in');
	assert.strictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ open: c => c !== at(13, 16), stand: c => c !== at(14, 16) })), -1, 'scenery on one end now: a guard at the other end leaves it open once the scenery goes');
	assert.strictEqual(GOLD.guardTile(b, 0, W, H, tpl, 15, 15, ask({ open: c => c !== at(13, 16), ground: c => c !== at(13, 16), stand: c => c !== at(14, 16) })), at(15, 16), 'rock on one end: it never opens');
});

test('a claimed front refuses every other stack and no pickup, on its own level only, until the mine goes', () => {
	const b = new Uint8Array(W * H * 2), mon = OBJECT_TEMPLATES.randomMonster, art = OBJECT_TEMPLATES.randomArtifact;
	GOLD.claim(b, 0, W, H, tpl, 15, 15);
	assert.strictEqual(footprintFits(mon, 16, 17, 0, W, H, b, true), false, 'a stack beside the front');
	assert.strictEqual(footprintFits(mon, 16, 18, 0, W, H, b, true), true, 'a stack a tile further off');
	assert.strictEqual(footprintFits(art, 16, 17, 0, W, H, b, true), true, 'an artifact on the same tile');
	assert.strictEqual(footprintFits(mon, 16, 17, 1, W, H, b, true), true, 'the level below');
	GOLD.sync(b, 0, [{ type: 'mine', subtype: 'goldMine', l: 0, x: 15, y: 15 }]);
	assert.ok(GOLD.claimed(b, at(16, 17)), 'the mine still stands');
	GOLD.sync(b, 0, []);
	assert.ok(!GOLD.claimed(b, at(16, 17)) && !GOLD.claims(b), 'the mine was taken out');
});

test('the mine guard levers: off, zero, a share, and as set', () => {
	assert.strictEqual(GOLD.wantsGuard({ guardMines: 0 }, () => 0), false);
	assert.strictEqual(GOLD.wantsGuard({ guardMines: 1, mineGuardWeight: 0 }, () => 0), false);
	assert.strictEqual(GOLD.wantsGuard({ mineGuardWeight: 0.5 }, () => 0.6), false);
	assert.strictEqual(GOLD.wantsGuard({ mineGuardWeight: 0.5 }, () => 0.4), true);
	assert.strictEqual(GOLD.wantsGuard({}, () => { throw new Error('no draw at the default'); }), true);
});

// one flagged grid map of each kind: a floor mine beside a pile guard (36), a bank's guard over a mine's front (72)
for (const [name, size, players, seed] of [['36x36 two players seed 1', 36, 2, 1], ['72x72 two players seed 2', 72, 2, 2]])
	test(`${name}: every gold mine has one stack over its front and no open way in`, { timeout: 240000 }, () => {
		const out = path.join(testTmp(), `vmapgen_gold_owner_${size}_${process.pid}.vmap`);
		const args = ['--w', size, '--h', size, '--players', players, '--humans', players, '--underground', 0, '--seed', seed, '--factions', Array(players).fill('random').join(','),
			'--bio.guardPortals', 2, '--bio.waterShape', 8].map(String);
		const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, ...args], { encoding: 'utf8', timeout: 200000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
		assert.strictEqual(r.status, 0, r.stderr.slice(-600));
		const M = sight.load(out), mons = M.objs.filter(o => o.cls === 'monster'), gold = M.objs.filter(o => o.cls === 'mine' && /gold/i.test(String(o.subtype || o.type)));
		assert.ok(gold.length >= 2, `${gold.length} gold mines on the map`);
		for (const q of gold) {
			const near = (m, i) => { const c = i % (M.W * M.H); return m.l === q.l && Math.abs(m.at[0] - c % M.W) <= 1 && Math.abs(m.at[1] - ((c / M.W) | 0)) <= 1; };
			const over = mons.filter(m => M.approach(q).some(i => near(m, i)));
			assert.strictEqual(over.length, 1, `gold mine ${q.at.join(',')}: stacks ${over.map(m => m.at.join(',')).join(' ')}`);
			assert.ok(M.approach(q).filter(i => M.ground(i) && !M.blocked[i]).every(i => near(over[0], i)), `gold mine ${q.at.join(',')}: a way in outside the guard's ring`);
		}
		for (const f of [out, out + '.zones.json', out.replace(/\.vmap$/, '.zonedump.json')]) fs.rmSync(f, { force: true });
	});
