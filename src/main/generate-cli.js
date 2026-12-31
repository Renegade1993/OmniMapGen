/**
 * generate-cli.js - headless entry: node src/main/generate-cli.js --w 64 --h 64 --out map.vmap
 */
'use strict';

const { generateMap } = require('./generate');
const { listTemplates } = require('../rmg/template');
const { themeNames } = require('../biome/guardCreatures');

const KNOWN = new Set(['w', 'h', 'players', 'out', 'seed', 'threads', 'perode',
	'density', 'difficulty', 'underground', 'fixedfactions', 'name', 'road',
	'nocache', 'declaremods', 'rivers', 'rivershare', 'teams',
	'template', 'accommodate', 'listtemplates', 'humans', 'render', 'observer',
	'aionly', 'noart', 'preset', 'listknobs', 'vcmiroot', 'vcmiuserdir', 'guardtheme',
	'guardthemeshare', 'theme', 'dwellingthemeshare', 'bankthemeshare', 'strict', 'factions',
	'humancolors', 'heroes', 'layout', 'listbands', 'colors', 'feel', 'settingsversion', 'noplan']);
let planTried = false;   // a planned map was begun: if it fails, it is made again with --noplan
// --layout: the layout only (S035, DMB Dev's preview of the map the settings would make): plan the zones, links, starts and portal pairs, write
// one JSON line to stdout, make no map. The other options are the lobby's own (--w --h --players --template --underground --seed, the levers).
if (process.argv.includes('--layout')) {
	process.env.VMAPGEN_PLAN_ONLY = '1';
	const v = process.argv[process.argv.indexOf('--layout') + 1];
	if (v && v !== '1' && !v.startsWith('--')) process.env.VMAPGEN_LAYOUT_FILE = v;
}

/**
 * Parse `--key value` pairs, and refuse anything else.
 *
 * `-w 36` used to be accepted silently: the key came out as `-w`, nothing ever
 * read it, and the map arrived at the default 64x64 with no complaint. That
 * cost a session once and is written up in the handoff as a trap. A trap that
 * can be made impossible should be.
 */
function parseArgs(args) {
	const opt = {};
	for (let i = 0; i < args.length; i += 2) {
		const raw = args[i];
		if (!raw.startsWith('--'))
			fail(`options need two dashes: got "${raw}"`);
		// biome knob names are camelCase and have to survive verbatim
		const name = raw.slice(2);
		const key = name.startsWith('bio.') ? name : name.toLowerCase();
		if (i + 1 >= args.length)
			fail(`"${raw}" has no value`);
		if (!KNOWN.has(key) && !key.startsWith('bio.'))
			fail(`unknown option "${raw}"`);
		opt[key] = args[i + 1];
	}
	return opt;
}

function fail(msg) {
	console.error(`generate-cli: ${msg}`);
	console.error('usage: node src/main/generate-cli.js --w 36 --h 36 --players 2 '
		+ '--out map.vmap --seed 42 [--underground 1] [--bio.<knob> <float|random>]');
	console.error('       --template <rmg preset name|file|random>: runs at any size, level and player count; '
		+ '--strict 1 refuses outside its ranges, --accommodate size,players,humans,underground relaxing them');
	console.error('       --listtemplates 1 prints the presets the install offers');
	console.error('       --observer <color|1> seals that player underground and '
		+ 'makes every other slot AI-only (1 means red)');
	console.error('       --aionly 1 makes every slot AI-only, so the engine '
		+ 'turns its own spectator view on');
	console.error('       --vcmiroot <VCMI folder> --vcmiuserdir <VCMI user folder> '
		+ '(or VCMI_ROOT / VCMI_USER_DIR): nothing is guessed');
	console.error('       --theme <' + themeNames().join('|') + '> [--guardthemeshare 0..1] '
		+ '[--dwellingthemeshare 0..1] [--bankthemeshare 0..1] makes that share of the guards '
		+ '(default all), dwellings (half) and banks (0.3) one family\'s (--guardtheme: the same)');
	console.error('options: --' + [...KNOWN].join(' --') + ' --bio.<knob>');
	process.exit(2);
}

const opt = parseArgs(process.argv.slice(2));
// The options as received, first in the log (the in-game tab writes this
// output to extmapgen_log.txt): a bug report then says exactly what the tab
// asked for, and a test can check every widget against the flag it sent.
// Not for the two listings, whose output is read whole as JSON or lines.
if (!opt.listknobs && !opt.listtemplates && !opt.listbands) console.log('options:', JSON.stringify(opt));
// the open layout is a named entry of the template list (template-info.json, "openLayout": true): choosing it is choosing no template
if (opt.template && require('../rmg/template').isOpenLayoutName(opt.template)) delete opt.template;
// S926, S931: Classic Scenarios is the one of its scenarios the Subtemplate setting names, or one drawn by the seed (rmg/classicTypes.js SCENARIOS); from here on the run is that template's
const CT = require('../rmg/classicTypes');
let scenario = null, scenarioDrawn = false;
// (with a random template the Subtemplate row is gray, so the scenario is drawn too, whatever the row last held)
const asScenario = fromRandom => { const asked = fromRandom ? 0 : Number(opt['bio.scenario']) || 0; scenarioDrawn = !CT.scenariosOn().some(s => s.value === asked); scenario = CT.pickScenario(asked, opt.seed || '1'); console.log(`classic scenario: ${scenario.name}`); return scenario.template || undefined; };
// a lobby that remembers a scenario by its template's name (it left the list when Classic Scenarios came into it) gets Classic Scenarios with that subtemplate
const remembered = CT.scenariosListed() && CT.scenariosOn().find(s => s.template && s.template.toLowerCase() === String(opt.template || '').toLowerCase());
if (remembered) { opt['bio.scenario'] = String(remembered.value); opt.template = CT.SCENARIOS_NAME; }
if (CT.isScenarios(opt.template)) { const t = asScenario(); if (t) opt.template = t; else delete opt.template; }

// Where VCMI lives, named by the caller: the MapGen tab passes its own
// client's folder and user folder. These win over VCMI_ROOT and
// VCMI_USER_DIR, and everything downstream (templates, mods, object configs)
// reads them through locateVcmiRoots, which never guesses.
if (opt.vcmiroot) process.env.VCMI_ROOT = opt.vcmiroot;
if (opt.vcmiuserdir) process.env.VCMI_USER_DIR = opt.vcmiuserdir;

// Without the game's pictures every tile of a piece counts as full: woods come out as strewn plants and single small mountains. The maps of a blind test were made so and nobody was told (S752, 2026-12-25). A run of our own stops
// here; a player's game never fails to make a map because of it (the lead): the lobby names its user folder on the command line, and then the map is made and the line handed back. --noart 1 goes on in a run of our own.
const noArt = opt.listknobs || opt.listtemplates || opt.listbands || require('../biome/pictures').artThere() ? null
	: 'the game\'s pictures were not found (H3sprite.lod in the Data folder of VCMI_USER_DIR, VCMI_ROOT or VMAPGEN_SPRITE_ROOT): woods come out as strewn plants and single small mountains';
if (noArt && !opt.vcmiuserdir && !(Number(opt.noart) > 0)) { console.error(`Error: ${noArt}. --noart 1 makes the map all the same`); process.exit(3); }
if (noArt) console.error(`Warning: ${noArt}`);

// Generator levers: a named preset first (default 'nostalgia', which is the
// calibrated defaults and moves nothing), then --bio.<key> <float> on top,
// e.g. --bio.interconnectivity 0.8 --bio.borderSolidity 0.35.
const PRESETS = require('../biome/presets.json');
const presetName = String(opt.preset || 'nostalgia').toLowerCase();
if (!PRESETS[presetName] || presetName.startsWith('_'))
	fail(`unknown preset "${opt.preset}"; presets: `
		+ Object.keys(PRESETS).filter(k => !k.startsWith('_')).join(', '));
const biomes = { ...PRESETS[presetName].values };
// --bio.<key> random: the lever rolled in its own range from the map's seed (stockChoices.randomLever), before anything reads it; the rolls join
// the map's "random:" line and its settings line shows the value rolled
const leverRolls = [];
// S358 (the player: "the sliders always dominate and rule. The exception is random or Template, those defer, and allow the template to lean"): a lever given as
// Template, as a number below its range, or as Random where the map's lean draws it, is handed to the lean (Classic) or to the template's own value, as if it
// were absent (src/main/leverStates.js); every other value is law
const handedToLean = [];
// numbers an older lobby stored by itself, taken as Template (leverStates.js)
let staleLevers = [];
{
	const bio = Object.fromEntries(Object.entries(opt).filter(([k]) => k.startsWith('bio.')).map(([k, v]) => [k.slice(4), v]));
	const states = require('./leverStates');
	const st = states.defer(bio, require('../biome/knobs').KNOBS,
		!opt.template || require('./stockChoices').isRandomTemplate(opt.template), require('../biome/classicFeel').leaning(), states.oldDefaults(opt.settingsversion));
	staleLevers = st.stale;
	for (const k of st.stale) delete opt['bio.' + k];
	for (const k of st.handed) { delete opt['bio.' + k]; handedToLean.push(k); }
	// the overhauled monster controls (src/biome/monsterKeys.js, S387) stand for earlier keys; translated before anything reads them
	const mk = require('../biome/monsterKeys');
	if (Object.keys(mk.NEW_KEYS).some(k => opt['bio.' + k] !== undefined)) {
		const t = mk.translate(Object.fromEntries(Object.entries(opt).filter(([k]) => k.startsWith('bio.')).map(([k, v]) => [k.slice(4), v])));
		for (const k of Object.keys(opt)) if (k.startsWith('bio.')) delete opt[k];
		for (const [k, v] of Object.entries(t.bio)) opt['bio.' + k] = v;
	}
}
for (const [k, v] of Object.entries(opt)) {
	if (!k.startsWith('bio.') || !require('./stockChoices').isRandomLever(v)) continue;
	const knob = require('../biome/knobs').KNOBS.find(q => q.key === k.slice(4) && !q.cli);
	if (!knob) fail(`--${k} random: no lever of that name in src/biome/knobs.js`);
	opt[k] = String(require('./stockChoices').randomLever(knob, opt.seed));
	leverRolls.push(`${knob.key} ${opt[k]}`);
}
// the line written beside the map (its .zones.json "settings", shown on the mapsight card): the template, the base set (the preset) and the
// levers that differ from the base with their values, e.g. "Coldshadow's Fantasy; base: nostalgia; changed: waterContent 2, waterCoverage 0.45"
// the base value of a lever: the preset's own, else the lever's default, else the generator's built-in one
const leverBase = () => {
	const knobDefault = Object.fromEntries(require('../biome/knobs').KNOBS.filter(k => k.default !== undefined).map(k => [k.key, k.default]));
	return { ...require('../biome/biomes').BIOME_DEFAULTS, ...knobDefault, ...PRESETS[presetName].values };
};
// Classic's lever defaults for a W x H map (src/biome/classicBands.js, S320): the values the lobby shows and Reset returns to, and what an untouched lever means
const classicBandsFor = (W, H, levels, players, named) => require('../biome/classicBands').resolve(W, H, levels, leverBase(),
	Object.fromEntries(require('../biome/knobs').KNOBS.filter(k => !k.cli && k.min !== undefined && k.max !== undefined).map(k => [k.key, { min: k.min, max: k.max }])), players, named);
// the levers the player set, as numbers: the lean works its zone count from them (S358)
const namedLevers = () => Object.fromEntries(Object.entries(opt).filter(([k, v]) => k.startsWith('bio.') && Number.isFinite(parseFloat(v))).map(([k, v]) => [k.slice(4), parseFloat(v)]));
// the levers whose value differs from the base: a step that follows a template's own numbers stands back where the player has set the thing himself (S358)
const leversSet = (() => { const base = leverBase(); return Object.entries(opt).filter(([k]) => k.startsWith('bio.')).map(([k, v]) => [k.slice(4), parseFloat(v)]).filter(([k, v]) => Number.isFinite(v) && (base[k] === undefined || Math.abs(base[k] - v) > 1e-9)).map(([k]) => k); })();
let settingsLine = (() => {
	const base = leverBase();
	const changed = Object.entries(opt).filter(([k]) => k.startsWith('bio.')).map(([k, v]) => [k.slice(4), parseFloat(v)])
		.filter(([k, v]) => Number.isFinite(v) && (base[k] === undefined || Math.abs(base[k] - v) > 1e-9)).map(([k, v]) => `${k} ${v}`);
	return `${opt.template || 'open layout'}; base: ${presetName}; changed: ${changed.length ? changed.join(', ') : 'none'}`;
})();
const { KNOBS } = require('../biome/knobs');
const KNOB_KEYS = new Set(KNOBS.filter(k => !k.cli).map(k => k.key));
for (const [k, v] of Object.entries(opt)) {
	if (!k.startsWith('bio.')) continue;
	const key = k.slice(4), val = parseFloat(v);
	if (!Number.isFinite(val)) fail(`--${k} needs a number, got "${v}"`);
	// unknown names still pass (older internal knobs), but say so: a typo
	// used to be silently ignored
	if (!KNOB_KEYS.has(key))
		console.error(`generate-cli: note: --bio.${key} is not in the knob list (src/biome/knobs.js)`);
	biomes[key] = val;
}

// --theme <name> themes guards and dwellings (--guardtheme is the older name)
const themeArg = opt.theme || opt.guardtheme;
const guardTheme = themeArg ? String(themeArg).toLowerCase() : null;
if (guardTheme && !themeNames().includes(guardTheme))
	fail(`unknown theme "${themeArg}"; themes: ${themeNames().join(', ')}`);
const share01 = (name, def) => {
	const v = opt[name] !== undefined ? parseFloat(opt[name]) : def;
	if (!(v >= 0 && v <= 1)) fail(`--${name} needs a number from 0 to 1, got "${opt[name]}"`);
	return v;
};
const guardThemeShare = share01('guardthemeshare', 1);
const dwellingThemeShare = share01('dwellingthemeshare', 0.5);
const bankThemeShare = share01('bankthemeshare', 0.3);

const COLORS = ['red', 'blue', 'tan', 'green', 'orange', 'purple', 'teal', 'pink'];

// The game's own Random Map Setup choices (src/main/stockChoices.js): player
// counts, Random, water content, monster strength and road types, rolled
// from the map's seed and reported
const stock = require('./stockChoices');
const roll = stock.roller(opt.seed);
for (const r of leverRolls) roll.rolled.push('lever ' + r);
const RANDOM_TEMPLATE = stock.isRandomTemplate(opt.template);
stock.applyWaterContent(biomes, roll, {
	islandsShape: require('../biome/water').WATER_SHAPES.findIndex(s => s.id === 'islands'),
	defaultCoverage: KNOBS.find(k => k.key === 'waterCoverage').default || 0.2,
});
stock.applyMonsterStrength(biomes, roll);

// The levers the in-game tab passes for three of the generator's own options
// (src/biome/knobs.js): road type, river amount and teams arrive as
// --bio.<key> like every other lever; an explicit --road, --rivershare or
// --teams still wins.
const ROAD_BY_KNOB = ['pd', 'pg', 'pc'];   // dirt, gravel, cobblestone (config/roads.json)
const RIVER_SHARE = 0.018;                  // the share rivers run through at amount 1
function teamsFromCount(count, colors) {
	const t = Math.round(count);
	if (!(t >= 2) || t >= colors.length) return undefined;   // everyone for themselves
	return Array.from({ length: t }, (_, k) => colors.filter((_, i) => i % t === k));
}

async function main() {
	if (opt.listtemplates) {
		console.log([...require('../rmg/template').openLayoutNames(), ...listTemplates()].join('\n'));
		return;
	}
	// --listknobs 1: the lever list as JSON (pages, knobs with defaults and
	// ranges, presets), for the in-game UI build and anything else that
	// needs the one true set of defaults
	if (opt.listknobs) {
		const { PAGES } = require('../biome/knobs');
		const presets = Object.fromEntries(Object.entries(PRESETS).filter(([k]) => !k.startsWith('_')));
		console.log(JSON.stringify({ pages: PAGES, knobs: KNOBS, presets }, null, 1));
		return;
	}
	// --listbands 1 --w 144 --h 144 --underground 1: Classic's lever values for that map as JSON ({"levers": {...}}), for the lobby's sliders and its Reset
	if (opt.listbands) {
		const bw = parseInt(opt.w || '64', 10), bh = parseInt(opt.h || '64', 10);
		console.log(JSON.stringify({ levers: classicBandsFor(bw, bh, opt.underground === '1' || opt.underground === 'true' ? 2 : 1, parseInt(opt.players || '8', 10)) }));
		return;
	}
	let W = parseInt(opt.w || '64', 10);
	let H = parseInt(opt.h || '64', 10);
	const RANDOM_SIZE = stock.isRandomSize(opt.w) || stock.isRandomSize(opt.h);
	const tplMod = require('../rmg/template');
	// the seats a rolled count gives, and whether they fall in two teams or more under the lobby's teams (--teams; a colour in no group is its own
	// team): a map whose players are all allies has no opponent, and the game declares victory on day 1 (the player's lobby, 2026-10-24: red and pink
	// together, computer players random, rolled 0, the generated map 'won' at once). VMAPGEN_OPPONENT=0 off.
	const seatHumans = opt.humancolors ? [...new Set(String(opt.humancolors).split(',').map(s => s.trim().toLowerCase()).filter(Boolean))] : null;
	const teamOf = new Map();
	if (opt.teams) opt.teams.split(';').forEach((g, i) => g.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).forEach(c => teamOf.set(c, i)));
	const opponents = (n, hh) => {
		const seats = seatHumans ? COLORS.filter(c => seatHumans.includes(c) || COLORS.filter(k => !seatHumans.includes(k)).indexOf(c) < Math.max(n, seatHumans.length) - seatHumans.length) : COLORS.slice(0, n);
		return new Set(seats.map(c => (teamOf.has(c) ? 'g' + teamOf.get(c) : c))).size >= 2;
	};
	const counts = stock.playerCounts({ players: opt.players, humans: opt.humans, compOnly: biomes.compOnly,
		templatePlayers: opt.template && !RANDOM_TEMPLATE ? tplMod.loadTemplate(opt.template).raw.players : null,
		allowed: opt.teams && process.env.VMAPGEN_OPPONENT !== '0' ? opponents : undefined }, roll);
	// --humanColors red,green (DMB at Begin): the colours the seated humans
	// took in the lobby. They are the map's human-or-computer seats and the
	// rest of its players take the first colours left, as computer-only seats
	// (canHumanPlay false, stock's COMP_ONLY). Without it every seat is open
	// and the players are the first colours, as before.
	const humanColors = opt.humancolors
		? [...new Set(String(opt.humancolors).split(',').map(s => s.trim().toLowerCase()).filter(Boolean))] : null;
	for (const c of humanColors || [])
		if (!COLORS.includes(c)) fail(`--humanColors: "${c}" is no player colour; colours: ${COLORS.join(', ')}`);
	// --heroes red=core:gird,tan=core:solmyr (DMB at Begin, DMB Dev 2026-10-14): the heroes the humans picked in the lobby. None is placed
	// anywhere on the map: the game drops a pick that a hero already on the map is (CGameState pickNextHeroType), and on the player's first try
	// of seed 693382086 the guest's Solmyr stood in a prison (25,29), so the guest got a random hero
	const pickedHeroes = [];
	for (const pair of String(opt.heroes || '').split(',').map(s => s.trim()).filter(Boolean)) {
		const [c, hero] = pair.split('=').map(s => (s || '').trim());
		if (!COLORS.includes(c.toLowerCase()) || !hero) fail(`--heroes: "${pair}" is not colour=hero (colours: ${COLORS.join(', ')}; a hero as scope:name, core:solmyr)`);
		pickedHeroes.push(hero.includes(':') ? hero : `core:${hero}`);
	}
	// --colors purple,teal (DMB at Begin, S303; the player: "swap any color out for any player seat, regardless of how many seats are present"): every
	// player's colour in seat order. The map has exactly those seats, in that order, so its player slots and its start zones take those colours
	// and none other. Two seats never share a colour. --humanColors stays the seated humans' subset of it.
	const seatColors = opt.colors ? String(opt.colors).split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;
	if (seatColors) {
		for (const c of seatColors) if (!COLORS.includes(c)) fail(`--colors: "${c}" is no player colour; colours: ${COLORS.join(', ')}`);
		if (new Set(seatColors).size !== seatColors.length) fail(`--colors ${opt.colors}: two seats never share a colour`);
		if (!seatColors.length) fail('--colors needs at least one colour');
		for (const c of humanColors || []) if (!seatColors.includes(c)) fail(`--humanColors: "${c}" is not one of the --colors seats (${seatColors.join(', ')})`);
	}
	const nPlayers = seatColors ? seatColors.length : humanColors ? Math.max(counts.nPlayers, humanColors.length) : counts.nPlayers;
	if (RANDOM_SIZE) { W = H = stock.randomSize(seatColors ? seatColors.length : humanColors ? Math.max(counts.nPlayers, humanColors.length) : counts.nPlayers, roll); }
	const humans = humanColors ? humanColors.length : counts.humans;
	const mapColors = seatColors ? seatColors : humanColors
		? COLORS.filter(c => humanColors.includes(c)
			|| COLORS.filter(k => !humanColors.includes(k)).indexOf(c) < nPlayers - humanColors.length)
		: COLORS.slice(0, nPlayers);
	const underground = opt.underground === '1' || opt.underground === 'true';
	// Random (the player, 2026-10-18: "literally runs one of the templates in the list, at random"): every approved template, and Throwback, the open layout, which takes any map
	// (where Classic Scenarios is listed, Random draws it, and not its scenarios' templates beside it: S947)
	const inList = [...tplMod.openLayoutNames(), ...tplMod.listTemplates(), ...(CT.scenariosListed() ? [CT.SCENARIOS_NAME] : [])].filter(n => !(CT.scenariosListed() && CT.scenariosOn().some(s => s.template === n)));
	const picked = !RANDOM_TEMPLATE ? opt.template : stock.randomTemplate(inList, name => {
		if (tplMod.isOpenLayoutName(name) || CT.isScenarios(name)) return true;
		const tpl = tplMod.loadTemplate(name);
		const req = { w: W, h: H, levels: underground ? 2 : 1, players: nPlayers, humans, seed: 1 };
		return !tplMod.checkConstraints(tpl.raw, tplMod.resolveZones(tpl.raw), req, new Set()).violations.length;
	}, roll);
	const template = CT.isScenarios(picked) ? asScenario(true) : picked && tplMod.isOpenLayoutName(picked) ? undefined : picked;
	let buildFeel, ownPosts = false;   // buildFeel: how near stock Nostalgia the map's economy is; ownPosts: nobody set the special buildings (S052, src/biome/classicBuildings.js)
	let specialLean, layoutFeel = 0, artFeel;   // artFeel: how near stock Nostalgia the map's scenery is (S480, src/biome/artpass.js)
	// Classic follows the map's size (S320): every lever the player did not name takes the value of the band this map is in
	if (!template) {
		const band = classicBandsFor(W, H, underground ? 2 : 1, nPlayers, namedLevers());
		const named = Object.keys(band).filter(k => opt['bio.' + k] === undefined);
		for (const k of named) biomes[k] = band[k];
		if (named.length) settingsLine += `; Classic band ${Math.round(Math.sqrt(W * H))}: ` + named.map(k => `${k} ${band[k]}`).join(', ');
		// and then the map's feel (S340): drawn from the seed, between an old-school scenario and the Nostalgia band, lever by lever
		const feelMod = require('../biome/classicFeel');
		const d = feelMod.draw(Number(opt.seed) || 1, opt.feel !== undefined ? opt.feel : process.env.VMAPGEN_FEEL, Math.sqrt(W * H));
		if (d) {
			layoutFeel = d.group.layout === undefined ? d.f : d.group.layout;
			const ranges = Object.fromEntries(KNOBS.filter(k => !k.cli && k.min !== undefined && k.max !== undefined).map(k => [k.key, { min: k.min, max: k.max }]));
			const moved = feelMod.apply(d, { ...leverBase(), ...biomes }, ranges, { W, H, levels: underground ? 2 : 1, players: nPlayers, named: namedLevers() });
			const set = Object.keys(moved).filter(k => opt['bio.' + k] === undefined);
			for (const k of set) biomes[k] = moved[k];
			// Special buildings on Template (S365): the lean draws the count, 1x on an old-school map down to none on a Nostalgia one (resolved with the mode below)
			specialLean = feelMod.specialLean(d);
			artFeel = d.group.dressing !== undefined ? d.group.dressing : d.f;
			buildFeel = d.group.economy !== undefined ? d.group.economy : d.f;
			const line = `feel ${d.f.toFixed(2)} (${Object.entries(d.group).filter(([g]) => feelMod.feelTable().groups[g] && Object.keys(feelMod.feelTable().groups[g]).length).map(([g, v]) => `${g} ${v.toFixed(2)}`).join(', ')})`;
			biomes.pilesApart = require('../biome/lean').pilesApart(opt.seed, d.group.economy !== undefined ? d.group.economy : d.f);   // S727, rule 5
			if (opt['bio.keymasterPockets'] === undefined && d.pockets) { biomes.keymasterPockets = d.pockets; roll.rolled.push(`keymaster pockets ${d.pockets}`); }
			roll.rolled.push(line);
			if (set.length) settingsLine += `; ${line}: ` + set.map(k => `${k} ${moved[k]}`).join(', ');
		}
	}
	else {
		// S386 (the player: the number on a slider in its Template state is what the template gives at this size, and moving it raises or lowers that): on a named template Biome size and
		// Start biome size set by hand are ratios to what the template makes by itself at this map size and player count (src/biome/neutral.js, the table in template-info.json).
		// Converted here to the plan's own reading (400 cells a biome and 0.5 for the starts are the template's own), so a lever left out or on Template reaches the plan exactly
		// as before (the first version changed the lever's default and moved two pinned maps) and a number set equal to the neutral gives the template's own map. No table for the size: as before.
		const nv = require('../biome/neutral').neutralFor(template, W, H, nPlayers);
		if (nv) {
			const note = [];
			if (nv.zoneCells > 0 && opt['bio.zoneCells'] !== undefined && Number.isFinite(biomes.zoneCells)) { const v = biomes.zoneCells; biomes.zoneCells = v / nv.zoneCells * 400; note.push(`Biome size ${v} of ${nv.zoneCells}`); }
			if (nv.startZoneShare > 0 && opt['bio.startZoneShare'] !== undefined && Number.isFinite(biomes.startZoneShare)) { const v = biomes.startZoneShare; biomes.startZoneShare = v / nv.startZoneShare * 0.5; note.push(`Start biome size ${v} of ${nv.startZoneShare}`); }
			if (note.length) settingsLine += `; template neutral at ${Math.round(Math.sqrt(W * H))}: ` + note.join(', ');
		}
	}
	// Special buildings (S365, S366, S388): the mode (Template, Random, Off, On) and the amount, on every layout
	{
		const sp = require('../biome/special');
		const mode = opt['bio.specialMode'] !== undefined ? parseFloat(opt['bio.specialMode']) : 0;
		const amount = opt['bio.specialDensity'] !== undefined ? parseFloat(opt['bio.specialDensity']) : undefined;
		const res = sp.resolveMode({ mode, amount, template: !!template, lean: specialLean, seed: Number(opt.seed) || 1 });
		biomes.specialDensity = res.amount;
		biomes.specialForce = res.force ? 1 : 0;
		ownPosts = res.mode === 0 && amount === undefined && !template;
		if (res.mode === 0 && amount === undefined && !template && specialLean !== undefined) settingsLine += `; specialDensity ${res.amount}`;
		else if (res.mode !== 0 || amount !== undefined) settingsLine += `; special buildings ${sp.MODE_NAMES[res.mode]}, amount ${res.amount}`;
	}
	if (staleLevers.length) console.log(`old numbers: ${staleLevers.length} an older lobby stored by itself, taken as Template: ${staleLevers.join(', ')}`);
	if (handedToLean.length) roll.rolled.push('handed to the lean: ' + handedToLean.join(', '));
	if (roll.rolled.length) console.log('random:', roll.rolled.join(', '));
	console.log('settings:', settingsLine);
	// The corners and the middles of the sides: a named template's first candidate (generate.js lays its starts out from there), and the spots of a map
	// with an observer, whose chamber stands clear of them. The free layout draws its own (S042, src/rmg/classicStarts.js, below).
	let corners =[[4,4],[W-5,H-5],[4,H-5],[W-5,4],[4,(H/2)|0],[W-5,(H/2)|0],[(W/2)|0,4],[(W/2)|0,H-5]];
	// --observer red (or --observer 1, which means red, the conventional human
	// colour). The observer's town is placed underground by the generator, so
	// it takes no surface corner: the corners go to the CONTESTANTS in order,
	// which is what keeps two of them on OPPOSITE corners instead of adjacent
	// ones just because a lower-numbered colour was sequestered.
	const observerColor = !opt.observer ? null
		: (opt.observer === '1' || opt.observer === 'true')
			? COLORS[0] : String(opt.observer).toLowerCase();
	if (observerColor && !mapColors.includes(observerColor))
		fail(`--observer ${opt.observer}: this map's colours are `
			+ mapColors.join(', '));
	// S042 (the player, 2026-11-05: "are we so sure that notalgia and other classic templates always start in corners"): Classic's starts stand where the original
	// scenarios' and stock Nostalgia's do, a different set of spots on every seed
	if (!template && !observerColor && !require('../rmg/classicStarts').seaInside(biomes, W, H)) {
		const drawn = require('../rmg/classicStarts').classicStarts(W, H, mapColors.length, opt.seed || '1');
		corners = drawn.spots;
		console.log(`start spots: ${drawn.spots.map(([x, y]) => `(${x},${y})`).join(' ')}; nearest two ${Number.isFinite(drawn.nearest) ? drawn.nearest.toFixed(0) + ' tiles' : 'none'}, `
			+ `land largest over smallest ${drawn.uneven.toFixed(2)}`
			+ (drawn.legal ? '' : '; NO SET KEPT THE DISTANCE BETWEEN STARTS at this size and player count: the widest apart was taken'));
	}
	let corner = 0;
	// Which colour starts where (the player, 2026-10-18: "We should always randomize per-color start positions"): the colours are shuffled over the starts from the map's seed,
	// on every map, no switch. Teams keep the starts they shared, the observer keeps its place (src/rmg/colorStarts.js).
	const teamGroups = opt.teams
		? opt.teams.split(';').map(g => g.split(',').map(s => s.trim()))
		: biomes.teams !== undefined ? teamsFromCount(biomes.teams, mapColors) : undefined;
	// S676 (the player, 2026-12-03: "All six, with these names."): Classic's layout type, drawn from the seed among those the settings allow and that are built (classicTypes.js BUILT). None is built for players now (S752).
	if (!template) {
		const shapes = require('../biome/water').WATER_SHAPES, openCountry = !!scenario && scenario.name === 'Open Country'; let sh = shapes[Math.max(0, Math.min(shapes.length - 1, Math.round(Number(biomes.waterShape)) || 0))];
		// S907: Open Country is a map planned from the originals. Where a map cannot be planned (two levels, water, an observer, under 72, nine players), or its plan has failed (--noplan), Classic has no type, as in 0.3.41
		// S951: every size, both level counts and any water but the island shapes, which leave no country whole
		// Open Country is a land map: Islands water lies round one mainland there, its most open sea (S931, S951)
		if (openCountry && Number(biomes.waterCoverage) > 0 && sh && sh.islands) { const at = shapes.findIndex(q => q.id === 'continental'); console.log(`Open Country is one mainland: the sea of ${sh.label} lies round it`); biomes.waterShape = at; biomes.waterCoverage = Math.min(0.35, Number(biomes.waterCoverage)); if (biomes.waterContentMode === 2) biomes.waterContentMode = 1; sh = shapes[at]; }
		const wetApart = Number(biomes.waterCoverage) > 0 && !!(sh && sh.islands);
		const types = require('../rmg/classicTypes'), canPlan = !opt.noplan && !observerColor && !wetApart && mapColors.length >= 2 && mapColors.length <= 8 && Math.min(W, H) >= 36;
		const kind = types.drawType({
			W, H, levels: underground ? 2 : 1, players: mapColors.length, water: biomes.waterCoverage, shape: sh && sh.id,
			cave: biomes.subterraneanOpen !== undefined ? biomes.subterraneanOpen : leverBase().subterraneanOpen, teams: teamGroups ? teamGroups.length : 0,
		}, opt.seed || '1', canPlan ? (openCountry ? ['Open Country'] : types.BUILT) : []);
		if (openCountry && !canPlan) console.log('Open Country could not be planned with these settings and this map number: this map is made in the free layout');
		if (kind.type) console.log(`classic type: ${kind.type}; the settings allow ${kind.allowed.join(', ') || 'none of the six'}${kind.fallback ? '; none of those is built' : ''}`);
		// step 4: its treasure zones are drawn among all, unless the player set Rich zones (plan.js richKeys)
		if (kind.type === 'Open Country' && namedLevers().richPlacement === undefined) biomes.openRich = true;
		// the monster sliders the player set: the step that brings the stacks to the original's (stacksown.js) adds them on top (S358, S881)
		biomes.ownSliders = Object.fromEntries(['monsterStrength', 'stackScale', 'guardDensity', 'guardShare', 'guardTreasure'].filter(k => namedLevers()[k] !== undefined).map(k => [k, namedLevers()[k]]));
		// step 5: how much of the land its leading terrain takes, from the originals' own shares or, by the map's layout feel, from Nostalgia's (src/biome/leadground.js).
		// S752: the plan of the map before anything else (biome/mapplan.js): one level, dry, no observer; its starts, its roads, its towns. A player's own levers stand
		const planned = kind.type === 'Open Country' && !observerColor && !wetApart && mapColors.length >= 2 && mapColors.length <= 8 && Math.min(W, H) >= 36;   // seven and eight players too (S752P): their countries come out as even as with six, 530 to 610 tiles each on 72x72, the castles 13 to 19 tiles apart (plan78.js)
		if (planned) {
			planTried = true;
			if (process.env.VMAPGEN_PLAN_FAIL) throw new Error('a plan made to fail (VMAPGEN_PLAN_FAIL)');   // the fallback's own test
			// the keymaster pockets the feel rolled (one map in five, S344) need a plan with side lands between two countries: until the plan was told of them not one of 89 maps had a tent
			// the sea lies before the lands are dealt, so that they share the dry ground alone (S951); generate.js lays the same one again round the castles
			const seaOf = (starts, zone = null) => (require('../biome/water').buildWaterPlan(W, H, biomes, starts.map((s, k) => ({ x: s[0], y: s[1], ...(zone ? { within: Uint8Array.from(zone, z => (z === k ? 1 : 0)) } : {}) })), parseInt(opt.seed || '1', 10) || 1, null) || {}).mask, sea = Number(biomes.waterCoverage) > 0 ? seaOf([]) : null;
			const own = namedLevers(), rolled = own.keymasterPockets === undefined ? Math.round(Number(biomes.keymasterPockets)) || 0 : 0;
			const mp = require('../biome/mapplan'), planFor = sea1 => mp.drawPlan({ W, H, players: mapColors.length, seed: opt.seed || '1', ...(sea1 ? { sea: sea1 } : {}), levers: { ...(rolled ? { ...own, keymasterPockets: rolled, rolledPockets: true } : own), ...(biomes.waterContentMode === 0 || Number(biomes.waterCoverage) > 0 ? { noLakes: true } : {}) } });
			let plan = planFor(sea);
			// every castle keeps dry ground round it, and on a small map that sends the sea elsewhere (36x36 with four players: 30 of 100 tiles were not what the plan was drawn for, and a castle stood half on another ground; S951, S954): the plan is
			// drawn again for the sea its castles leave until the two are the same but for 2 tiles of 100 (5 above 48x48, where a drawing takes seconds), four times at the most, and the closest is kept
			if (sea) { let was = sea, best = null; for (let round = 1; ; round++) { const real = seaOf(plan.starts, mp.layPlan(plan, W, H, null).zone); let off = 0; for (let c = 0; c < W * H; c++) if (!was[c] !== !real[c]) off++; if (!best || off < best.off) best = { plan, off, round }; if (off <= (W * H <= 2304 ? 0.02 : 0.05) * W * H || round === 4) break; was = real; try { plan = planFor(was); } catch { break; } }
				plan = best.plan; if (best.round > 1) console.log(`the plan drawn ${best.round} times for the sea its castles leave, ${(100 * best.off / (W * H)).toFixed(1)}% of the map other`); }
			if (sea) { const w = mp.ownWays(plan, W, H, seaOf(plan.starts, mp.layPlan(plan, W, H, null).zone)); if (w[0] || w[2]) console.log(`the plan's starts the sea had cut off from the middle: ${w[0]} led there by a strip of the middle land, ${w[1]} tiles; ${w[2]} with no dry way`); }
			biomes.mapPlan = plan; corners = plan.starts;
			// the originals' own number of trading posts, universities and the like (biome/special.js): a planned map is one of theirs whatever its feel. The player's slider stands
			if (opt['bio.specialDensity'] === undefined && !(parseFloat(opt['bio.specialMode']) > 0)) biomes.specialDensity = 1;
			// the plan's own roads (none, each castle's own, a net), but whoever moves a slider about roads wants the net
			const roads = ['roadNetwork', 'roadType', 'openPathRoad', 'openPathNoRoad', 'roadDirt', 'roadGravel', 'roadCobblestone'].some(k => own[k] !== undefined); if (roads) { plan.roads = 'net'; plan.roadGoal = undefined; } /* Off too: it is the plan of On with none of its roads drawn (the player, 2026-11-05) */ else if (plan.roads !== 'net') { plan.roadsOff = own.roadNetwork !== undefined; biomes.roadNetwork = 0; } else if (own.roadType === undefined) biomes.roadType = plan.seat.roadType;
			if (plan.roads === 'net' && !roads) { plan.roadShare = 1; plan.rings = plan.seat.rings; }   // its rings are opened to what the originals have (roadswing.js openRings); a player who moved a slider about roads keeps the whole net
			if (roads) { const r = Number(biomes.openPathRoad === undefined ? 0.26 : biomes.openPathRoad), n = Number(biomes.openPathNoRoad === undefined ? 0.55 : biomes.openPathNoRoad); plan.roadShare = r + n > 0 ? r / (r + n) : 0; }
			// the amounts of the originals (mapplan.js amountsOf); a slider the player moved stands, as a share of its default where the plan deals the thing
			if (own.artifactDensity === undefined) biomes.artifactDensity = Math.max(0.0005, (plan.amounts.artifacts - 1.2) / 1000);
			// stacks: 17 to 19 to 1,000 tiles at 144x144, the originals 5 to 15 (72x72: 9 to 12 against 11 to 17)
			if (own.guardDensity === undefined) biomes.guardDensity = (Number(biomes.guardDensity) || 1) * (Math.min(W, H) >= 140 ? 0.65 : Math.min(W, H) >= 100 ? 0.85 : 1) * Math.max(0.35, Math.min(1.7, (plan.amounts.stacks || 12.2) / 12.2));   // and as many as the map's own original has: theirs 7 to 17, ours 9.5 to 15.8 whatever it drew (thingsown.js)
			plan.by = { ...(own.mineDensity === undefined ? {} : { mines: Number(own.mineDensity) }), ...(own.dwellingDensity === undefined ? {} : { dwellings: Number(own.dwellingDensity) }) };
			if (own.riverAmount === undefined) biomes.riverAmount = plan.seat.rivers;   // 8 of the 28 originals have none
			if (own.pickupDensity === undefined) biomes.pickupDensity = plan.amounts.chests / 13; if (own.resourceDensity === undefined) biomes.resourceDensity = plan.amounts.piles / 16;   // read on 15 maps: so many chests and piles to 1,000 tiles for each 1 of the slider
			if (own.decorDensity === undefined) biomes.decorDensity = plan.bare ? 0.35 : 0.62;   // dead trees on lava stood as a mesh over the land, and the ranges drowned in it
			console.log(`the map's plan (${plan.family}): ${plan.say}; roads: ${plan.roads}; starts ${plan.starts.map(s => s.join(',')).join(' ')}`);
		}
		if (!planned && kind.type === 'Open Country') { const lg = require('../biome/leadground'); // every map of the type, whatever its feel (the lead, 2026-12-24: a map of this name that kept its lands would bring the player's "I don't see much of a difference" back)
			biomes.openGround = lg.drawGround(opt.seed || '1', 0);
			// one field (biome/openfield.js, S728), one ground for the whole map and no walls between lands, unless the player set Border solidity
			if (biomes.openGround.grounds) { biomes.openGround.field = true; biomes.openGround.want = 1; if (namedLevers().borderSolidity === undefined) biomes.borderSolidity = 0; } }
		// step 3: Open Country's neutral towns are drawn for the map from the originals' own counts (src/rmg/classicTowns.js)
		if (kind.type === 'Open Country') {
			const base = Number(leverBase().townRatio) || 0.1, asked = biomes.townRatio === undefined ? base : Number(biomes.townRatio);
			biomes.openTowns = require('../rmg/classicTowns').drawTowns({
				seed: opt.seed || '1', players: mapColors.length, levels: underground ? 2 : 1, scale: asked / base,
				land: W * H * (underground ? 2 : 1) * (1 - Math.max(0, Math.min(0.95, Number(biomes.waterCoverage) || 0))),
			});
			console.log(`neutral towns drawn: ${biomes.openTowns.above} above ground, ${biomes.openTowns.below} below (${biomes.openTowns.aStart.toFixed(2)} a start)`);
		}
	}
	const startColors = require('../rmg/colorStarts').colorsToStarts(mapColors, observerColor, teamGroups, opt.seed || '1');
	console.log('start colours (start 1 first):', startColors.join(', '));
	roll.rolled.push('start colours ' + startColors.join(', '));
	// --factions castle,random,tower,...: each player's own pick in colour order
	// (the lobby's, when the map is made at Begin), a name to pin or random to
	// roll; a player with no entry keeps every faction open in the map
	const picks = opt.factions ? String(opt.factions).split(',').map(s => s.trim()) : [];
	const players = startColors.map(c => {
		const i = mapColors.indexOf(c);
		const faction = 'core:' + ['castle','rampart','tower','inferno',
			'necropolis','dungeon','stronghold','fortress'][COLORS.indexOf(c)];
		const seat = humanColors ? { canPlay: humanColors.includes(c) ? 'PlayerOrAI' : 'AIOnly' } : {};
		// with --humanColors the lobby offers every colour and DMB sends a pick per
		// colour from red on; without it, one per map player in colour order
		const pick = humanColors ? picks[COLORS.indexOf(c)] : picks[i];
		const chosenFaction = pick ? pick.toLowerCase() : undefined;
		if (c === observerColor)
			// a placeholder; generateMap overwrites it with the chamber anchor
			return { color: c, factions: [faction], townPos: { x: 0, y: 0, l: 1 }, ...seat };
		const [cx, cy] = corners[corner++];
		return { color: c, factions: [faction], chosenFaction, townPos: { x: cx, y: cy, l: 0 }, ...seat };
	});

	const res = await generateMap({
		mapW: W, mapH: H,
		players,
		outFile: opt.out || 'out.vmap',
		// beside the map in its .zones.json (generate.js), so a map from the player's game can be made again with the same options
		cliOptions: { ...opt, w: String(W), h: String(H) },   // the size as made (a Random size is the one it rolled)
		settingsLine,
		leversSet,
		artFeel, buildFeel, ownPosts,
		rolled: roll.rolled.slice(),
		seed: parseInt(opt.seed || '1', 10),
		threads: parseInt(opt.threads || '0', 10) || undefined,
		pErode: opt.perode ? parseFloat(opt.perode) : 0.25,
		density: opt.density ? parseFloat(opt.density) : 0.5,
		difficulty: opt.difficulty || 'NORMAL',
		underground,
		factionAgnostic: opt.fixedfactions !== '1',
		// The VCMI scenario browser lists the header name, so every map
		// generated as 'OmniGen' shows as one identical entry. Default to
		// the output file's stem; --name still overrides.
		name: opt.name
			|| require('path').parse(opt.out || 'out.vmap').name,
		roadShortId: opt.road || stock.roadFromToggles(biomes)
			|| (biomes.roadType !== undefined ? ROAD_BY_KNOB[Math.max(0, Math.min(2, Math.round(biomes.roadType)))] : 'pc'),
		noCache: opt.nocache === '1' || opt.nocache === 'true',
		rivers: !(opt.rivers === '0' || opt.rivers === 'false'),
		riverShare: opt.rivershare ? parseFloat(opt.rivershare)
			: biomes.riverAmount !== undefined ? RIVER_SHARE * biomes.riverAmount : undefined,
		// header.mods records what a map REQUIRES, and the game refuses to
		// load a map whose requirements are missing, so this does make a map
		// unopenable by anyone whose mod set differs - correct behavior for a
		// map that actually uses that content, same as any other requirement.
		// Defaults on (queue: fidelity lens, 2026-09-25 - banks read 0.49x
		// corpus with this off, because the corpus is heavily HotA-mixed and
		// declareMods:false silently excludes every mod-sourced creature bank
		// regardless of what's actually installed): --declaremods 0 opts back
		// out for a map meant to be portable to an unknown install.
		declareMods: !(opt.declaremods === '0' || opt.declaremods === 'false'),
		biomes,
		template,
		// as Scenario Information shows it (S948): a drawn scenario says so, as a drawn template does
		scenario: scenario && `${scenario.name}${scenarioDrawn ? ' (picked by Random)' : ''}${scenario.name === 'Open Country' && !biomes.mapPlan ? ' (it had no room on this map, which was laid out freely)' : ''}`,
		// every template constraint is accommodated unless --strict 1 asks for
		// the old refusal (then --accommodate names what may still bend)
		accommodate: opt.accommodate
			? opt.accommodate.split(',').map(s => s.trim().toLowerCase())
			: [],
		strictTemplate: opt.strict === '1' || opt.strict === 'true',
		humans,
		pickedHeroes,
		// --observer 1: the LAST player slot is sealed in an underground
		// chamber with no way in or out, the rest become AI-only contestants.
		observerColor,
		// --aionly 1: every slot AIOnly, so no human can take one and VCMI
		// switches its own spectator interface on.
		aiOnly: opt.aionly === '1' || opt.aionly === 'true',
		// --teams "red,tan;blue,green" -> [["red","tan"],["blue","green"]]
		teams: teamGroups,
		guardTheme,
		guardThemeShare,
		dwellingThemeShare,
		bankThemeShare,
	});
	console.log('generated:', JSON.stringify(noArt ? { ...res, warning: noArt } : res));
	if (opt.render) {
		const { renderVmap } = require('../preview/render');
		require('fs').writeFileSync(opt.render, renderVmap(res.outFile));
		console.log('rendered:', opt.render);
	}
	process.exit(0); // workers may linger on stdio flush; CLI is done
}

main().catch(e => {
	console.error(e);
	if (!planTried) process.exit(1);
	// S907: a planned map that cannot be made still gives a map: the same settings from the next originals of the pool (bodies.js, VMAPGEN_PLAN_NEXT), and if they all fail, without the plan
	// how many originals are tried goes by the map's tiles alone, never by a clock, or a slower PC would make another map of the same number: DMB stops the generator after ten minutes, and a try on 144x144 with two levels takes two (S952)
	const tiles = (Number(opt.w) || 0) * (Number(opt.h) || 0) * (opt.underground === '1' || opt.underground === 'true' ? 2 : 1), most = tiles <= 2 * 72 * 72 ? 4 : tiles <= 2 * 108 * 108 ? 2 : 0;
	const done = Number(process.env.VMAPGEN_PLAN_NEXT) || 0, next = done < most;
	console.log(next ? 'the planned map could not be made; it is planned once more from the next original' : 'the planned map could not be made; Classic without a plan is made instead');
	const again = require('child_process').spawnSync(process.execPath, [__filename, ...process.argv.slice(2), ...(next ? [] : ['--noplan', '1'])], { stdio: 'inherit', windowsHide: true, env: { ...process.env, VMAPGEN_PLAN_NEXT: next ? String(done + 1) : '' } });
	process.exit(again.status === null ? 1 : again.status);
});
