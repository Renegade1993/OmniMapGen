/**
 * _vcmi.js - the VCMI install the test suite generates against, named once.
 *
 * The generator never guesses where VCMI lives (locateVcmiRoots in
 * src/parser/modCrawler.js), so a test that runs generate-cli has to say so.
 * VMAPGEN_TEST_ROOT and VMAPGEN_TEST_USER_DIR win when set. Otherwise the
 * install is DMB's test build beside this folder (..\VCMI\dmbtest in the
 * project's layout, so only a run from the main checkout finds it; a git
 * archive or a worktree needs VMAPGEN_TEST_ROOT, and the suite stops with a
 * message saying so when the folder is missing): it carries the MapGen tab, the engine's own templates and
 * DMB's (Golem Foundry), and the match chain never redeploys it the way it
 * does testinstall. The fork's source tree was the install until DMB made
 * MapGen a mod (fork c5519a7a7, September 26th): its templates left the tree,
 * and two tests could no longer find Golem Foundry. No user folder by
 * default, so the suite reads no one's installed mods and gives the same maps
 * on any machine.
 */
'use strict';

const TEST_ROOT = process.env.VMAPGEN_TEST_ROOT
	|| require('path').join(__dirname, '..', '..', 'VCMI', 'dmbtest');
// The default folder exists only beside the main checkout. A git archive or a worktree under .tmp has no such sibling, and
// every test that generates would fail with a long stack; refuse once, here, and say what to set.
if (!require('fs').existsSync(TEST_ROOT)) {
	throw new Error(`The test install ${TEST_ROOT} does not exist. Set VMAPGEN_TEST_ROOT to the VCMI test install `
		+ `(for the project's layout: VMAPGEN_TEST_ROOT="C:/AI Projects/Heroes 3/VCMI/dmbtest") and run the suite again.`);
}
const TEST_USER_DIR = process.env.VMAPGEN_TEST_USER_DIR || null;

/** Environment for a spawned generate-cli: the test install, nothing else. A number a test gives is meant, one equal to an old default too (leverStates.js oldDefaults). */
function genEnv(extra = {}) {
	const env = { ...process.env, ...extra, VCMI_ROOT: TEST_ROOT };
	if (!env.TEST_STORED_NUMBERS) env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --require "${require('path').join(__dirname, '_marked.js').replace(/\\/g, '/')}"`.trim();
	if (TEST_USER_DIR) env.VCMI_USER_DIR = TEST_USER_DIR;
	else delete env.VCMI_USER_DIR;
	return env;
}

/** Point this test process itself at the test install (for listTemplates). */
function useTestRoots() {
	process.env.VCMI_ROOT = TEST_ROOT;
	if (TEST_USER_DIR) process.env.VCMI_USER_DIR = TEST_USER_DIR;
	else delete process.env.VCMI_USER_DIR;
}

/**
 * Where tests put fixtures and output maps: VCMIMapGen\.tmp\test, never the
 * user's TEMP. K's rule (2026-09-26): files go in the project folder or DMB's
 * own program and user folders, not in a place a framework picks by default.
 */
function testTmp() {
	const dir = require('path').join(__dirname, '..', '.tmp', 'test');
	require('fs').mkdirSync(dir, { recursive: true });
	return dir;
}

/**
 * Every map a test makes is asked for Kaylan's map rules (src/rulecheck, S781), and what it breaks is kept in one file for the run: a line a map. tools/rulecheck/rulecheck.js --log FILE reads it, red when a rule is broken; the
 * tests themselves stay about their own subject.
 */
process.env.VMAPGEN_RULES_LOG = process.env.VMAPGEN_RULES_LOG || require('path').join(testTmp(), 'rules.jsonl');
process.env.VMAPGEN_RULES_TEST = require('path').basename(process.argv[1] || '', '.test.js');

/**
 * The folders the game's sprites are read from. The test install has none, and the tests that judge pictures were skipped for it: five of them stood red from November 29th to December 21st, 2026 and no run
 * showed it (the lead, 2026-12-21: "have the suite fail, not skip, when it finds no sprites"). VMAPGEN_SPRITE_ROOT is a folder with the game's Data folder in it.
 */
const spriteRoots = () => [TEST_ROOT, process.env.VMAPGEN_SPRITE_ROOT].filter(Boolean);
/** Refuses to go on without the sprites a file's tests need. */
function needSprites(...animations) {
	const { spriteOf } = require('../src/biome/pictures'), none = animations.filter(a => !spriteOf(a, spriteRoots()));
	if (none.length) throw new Error(`No sprite for ${none.join(', ')} in ${spriteRoots().join(' or ')}. Set VMAPGEN_SPRITE_ROOT to a folder that contains the game's Data folder (for the project's layout: `
		+ `VMAPGEN_SPRITE_ROOT="C:/AI Projects/Heroes 3/.tmp/opus-seeing/kenv-opus") and run the suite again.`);
}

module.exports = { TEST_ROOT, TEST_USER_DIR, genEnv, useTestRoots, testTmp, spriteRoots, needSprites };
