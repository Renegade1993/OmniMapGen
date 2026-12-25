/**
 * stored_defaults.js [--check] - writes mod/old-defaults.json: for every lever the plain defaults it had in the published versions (S358, S385).
 *
 * The lobby stores every number it writes, and its old Reset wrote all of them. Such a number is no choice of the player's, so leverStates.js takes it as Template
 * unless the lobby says that it has cleared them (--settingsVersion 2). The lobby reads the same file from the module's folder and clears them once (DMB, S385). The game's
 * own choices (computer players, water content, the three road types: `stock` in knobs.js) are left out: a number there is an answer the player sees. So is an old default
 * that is a named position today and not today's default: Guards at portals stood at Off before 0.3.0, and Off is what a player picks now. Nothing here is typed by hand:
 * each version tag (v*) is unpacked from this repository into .tmp/stored_defaults, its own knobs.js is asked for its defaults, and the folder goes again. Run it in the step that makes a release, after the tag, and commit the file.
 * --check writes nothing and exits 1 when the file does not hold what the tags give.
 */
'use strict';

const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'mod', 'old-defaults.json'), TMP = path.join(ROOT, '.tmp', 'stored_defaults');
const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { maxBuffer: 1 << 28, windowsHide: true });

const { KNOBS } = require('../src/biome/knobs'), stock = new Set(KNOBS.filter(k => k.stock).map(k => k.key));
const answer = (key, v) => { const k = KNOBS.find(q => q.key === key); return !!k && k.default !== v && (k.stops || []).some(([s]) => Number(s) === v); };
const levers = {}, versions = [];
for (const tag of git('tag', '--list', 'v*', '--sort=version:refname').toString().split(/\s+/).filter(Boolean)) {
	fs.rmSync(TMP, { recursive: true, force: true });
	fs.mkdirSync(TMP, { recursive: true });
	const tar = path.join(TMP, 'src.tar');
	let knobs;
	try {
		fs.writeFileSync(tar, git('archive', tag, 'src'));
		execFileSync('tar', ['-xf', 'src.tar'], { cwd: TMP, windowsHide: true });
		if (!fs.existsSync(path.join(TMP, 'src', 'biome', 'knobs.js'))) continue;   // before the lobby had sliders
		knobs = JSON.parse(execFileSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(require("./src/biome/knobs.js").KNOBS.filter(k => !k.cli).map(k => [k.key, k.default])))'], { cwd: TMP, windowsHide: true }).toString());
	} catch (e) { throw new Error(`${tag}: ${e.message}`); }
	versions.push(tag.slice(1));
	for (const [key, v] of knobs) if (Number.isFinite(v) && !stock.has(key) && !answer(key, v) && !(levers[key] = levers[key] || []).includes(v)) levers[key].push(v);
}
fs.rmSync(TMP, { recursive: true, force: true });
const text = JSON.stringify({ _about: 'The plain default of every lever in the published versions, oldest first. Made by tools/stored_defaults.js from the version tags; read by the generator (src/main/leverStates.js) and by the lobby.',
	settingsVersion: 2, versions, params: Object.fromEntries(Object.entries(levers).sort((a, b) => (a[0] < b[0] ? -1 : 1))) }, null, '\t') + '\n';
if (process.argv.includes('--check')) {
	const same = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') === text;
	console.log(same ? 'old-defaults.json holds what the tags give' : 'old-defaults.json is not what the tags give: run tools/stored_defaults.js');
	process.exit(same ? 0 : 1);
}
fs.writeFileSync(OUT, text);
console.log(`${Object.keys(levers).length} levers over ${versions.length} versions (${versions[0]} to ${versions[versions.length - 1]}); more than one default: ${Object.entries(levers).filter(([, v]) => v.length > 1).map(([k, v]) => `${k} ${v.join(' ')}`).join(', ')}`);
