/**
 * classicTypes.js - which of the six layout types a Classic map is.
 *
 * the player, 2026-12-03 (S676): "All six, with these names."; the same day (S677): "all these subtemplates are possible in the classic template generator, but
 * of course which one gets used at any given time can change based on what settings the user has picked. perhaps all of them are available, perhaps
 * not". So the settings are never changed to fit a type: they say which types are allowed, and the map's seed draws one of those.
 *
 * The weights are how many of the 121 original scenarios sort as each type, and `land` is the least land a start has on them (10th percentile, tiles).
 * The rules and where each number comes from: the spec of 2026-12-03 (SPEC-CLASSIC-TYPES.md, section 3) and ! LLM Files\2026-12-21_S676-plan-open-country.md.
 *
 * A type is drawn only once it is built (BUILT). Settings no type allows still make a map: it takes the fallback, and nothing is refused.
 * The draw has a stream of its own, so it moves no other roll.
 */
'use strict';

const TYPES = [
	{ name: 'Island Hopping', weight: 30, land: 644 },
	{ name: 'Across the Water', weight: 32, land: 695 },
	{ name: 'Two Worlds', weight: 18, land: 321 },
	{ name: 'Prize in the Middle', weight: 9, land: 324 },
	{ name: 'Walled Corners', weight: 4, land: 432 },
	{ name: 'Open Country', weight: 28, land: 347 },
];
// Open Country is on for players: a map planned from the originals (biome/mapplan.js). the player, December 30th, 2026, on When Dragons Clash (S907): "yes, and be sure not to follow the scenario too closely,
// make this the case for the default with the default water template (probably lakes) and be sure the subtemplate allows for plenty of flexibility for all the other settings given to the user".
// This replaces the refusal of December 24th (S752). A map that cannot be planned, or whose plan fails, is Classic as in 0.3.41 (generate-cli.js).
// S944, S956 (2026-12-30): out of the draw again: its roads are written after the generator's stub trimmers and end at nothing (road ends on 5 of 20 maps of 0.3.43, all of them planned; 0.3.41 on 1 of 19)
const BUILT = [], FALLBACK = 'Open Country';
// layout kinds taken out of the planner's pool as not fit for players (mapplan.js: behind, between, ends, knots, belt, star, leaves, lanes); the originals left out are bodies.js OUT
const OUT = [];
// water layouts (water.js WATER_SHAPES ids): those that cut the land into pieces, and those with the sea where the middle is
const SPLITS = ['islands', 'archipelago'], WET_MIDDLE = ['mediterranean', 'islands', 'archipelago'];
// the share of a surface's land that is open floor: assumed, not measured on Classic (the spec, section 5)
const OPEN_SURFACE = 0.75;

/** The types the settings allow. s: { W, H, levels, players, water (share of the map), shape (a water.js id), cave (open share of a cave floor), teams (how many, 0 none) }. */
function allowedTypes(s) {
	const water = Math.max(0, Number(s.water) || 0), two = s.levels > 1, splits = SPLITS.includes(s.shape), cave = Number(s.cave) || 0;
	const under = two && cave > 0 ? cave / (cave + OPEN_SURFACE * (1 - water)) : 0;
	const land = s.W * s.H * (two ? 2 : 1) * (1 - water) / Math.max(1, s.players);
	const whole = water < 0.12 || !splits, deep = under >= 0.35;
	const rule = {
		'Island Hopping': water >= 0.35 && water <= 0.60 && splits && s.players > 1,
		'Across the Water': water >= 0.12 && water < 0.35 && splits && s.players > 1,
		'Two Worlds': deep && water < 0.35 && whole,
		'Prize in the Middle': water < 0.35 && !splits && !(water > 0 && WET_MIDDLE.includes(s.shape)) && !deep,
		'Walled Corners': water <= 0.10 && !splits && !deep && (!s.teams || s.players >= 2 * s.teams),
		'Open Country': water < 0.35 && !splits && !deep,
	};
	return TYPES.filter(t => rule[t.name] && land >= t.land).map(t => t.name);
}

function roll(seed) {
	let h = 2166136261 >>> 0;
	for (const ch of `${seed}|classic-type`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
	h = Math.imul(h ^ (h >>> 15), h | 1) >>> 0;
	h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
	return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
}

/** The map's type: { type, allowed, fallback }; type is null while none is built. `built` is for tests; fallback is true when none of the allowed types is built, or none is allowed. */
function drawType(settings, seed, built = BUILT) {
	const allowed = allowedTypes(settings), from = TYPES.filter(t => allowed.includes(t.name) && built.includes(t.name));
	if (!built.length) return { type: null, allowed, fallback: true };
	if (!from.length) return { type: FALLBACK, allowed, fallback: true };
	let u = roll(seed) * from.reduce((a, t) => a + t.weight, 0);
	for (const t of from) { u -= t.weight; if (u < 0) return { type: t.name, allowed, fallback: false }; }
	return { type: from[from.length - 1].name, allowed, fallback: false };
}

// S926, S931, S947: Classic Scenarios, a template of its own in the list: Classic maps that follow an original scenario, one picked in the Subtemplate list ("Random" first: one drawn by the seed).
// `on` takes a scenario in or out. The list is offered only with two or more on, and then its scenarios' templates leave the Template list (tools/make_mod.js): with one alone nothing moves.
const SCENARIOS_NAME = 'Classic Scenarios';
const SCENARIOS = [
	{ name: 'Golems Aplenty', value: 1, share: 1, template: 'Golems Aplenty', on: true },
	{ name: 'Open Country', value: 2, share: 1, template: null, on: true },   // every size from 36, one level or two, two to eight players, any water (S951); back in 0.3.45 (the player, 2026-12-31 10:51, S972: "everything presented to me to date")
];
const scenariosOn = () => SCENARIOS.filter(s => s.on);
const scenariosListed = () => scenariosOn().length > 1;
const isScenarios = name => String(name || '').toLowerCase() === SCENARIOS_NAME.toLowerCase();
function pickScenario(value, seed) {
	const on = scenariosOn(), picked = on.find(s => s.value === value);
	if (picked) return picked;
	let h = Math.imul((Number(seed) || 1) ^ 0x931, 0x9e3779b1) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0; h = (h ^ (h >>> 13)) >>> 0;
	let u = (h / 4294967296) * on.reduce((a, s) => a + s.share, 0);
	for (const s of on) { u -= s.share; if (u < 0) return s; }
	return on[on.length - 1];
}

module.exports = { drawType, allowedTypes, TYPES, BUILT, OUT, SCENARIOS, SCENARIOS_NAME, scenariosOn, scenariosListed, isScenarios, pickScenario };
