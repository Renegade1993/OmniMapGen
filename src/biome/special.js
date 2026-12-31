'use strict';
/**
 * Special buildings (S350, the player 2026-11-19: "Special buildings (slider on the Treasure page)", after the S343 census of the originals): the trading posts,
 * universities, sanctuaries, hill forts, cartographers, signs and one-way monolith pairs the original scenarios have and the generator never wrote.
 *
 * Each kind is drawn per fill (one biome) at the originals' rate per 1,000 ground tiles, times the player's "Special buildings" slider (1x is the
 * originals' own rate, 0 none), and placed as a landmark with the fill's own machinery (content.js: put, the terrain art table, the owed-to-the-next-biome
 * debt). Rates are the pooled counts over the 127 original scenarios (TemplateFactory\census, S350; Arrogance and the Allied copies left out) divided by
 * their ground tiles, one for the overworld and one for the underground, so a map of any size and levels gets the originals' density.
 * The guards are the fill's own guard pass (GUARD_CHANCE in content.js: the share of each kind the originals stand a monster beside); a one-way
 * monolith end follows the Guards at portals lever like every other monolith end.
 *
 * Classic only: a template zone (zoneMeta) is left to its own rules. VMAPGEN_SPECIAL_BUILDINGS=0 writes none (the proof arm).
 */

// per 1,000 ground tiles: [overworld, underground]; oneWay is pairs a map (the mean of the entrance and exit counts, which differ by the odd unpaired one)
const RATES = {
	tradingPost: [0.235, 0.189],
	university: [0.118, 0.173],
	sanctuary: [0.115, 0.123],
	hillFort: [0.146, 0.173],
	cartographer: [0.031, 0.099],
	sign: [0.319, 0.436],
	oneWay: [0.150, 0.263],
	// S052 (the player, 2026-10-31: "let's do a full scan for any buildings not placed on my map that should have been (vanilla and mods)"): the kinds the original maps have and no generated map ever had (neverlaid.js, specialrates.js, the same 127
	// scenarios and the same count, 2026-12-25). A swan pond is on grass, earth and swamp there and a magic spring on stones: their rates are per 1,000 tiles of those grounds. Left out: the market of time (one map of 127), quest guards,
	// garrisons and the special grounds (the player's word is wanted for those), and what a sea has, which waterfill.js lays
	swanPond: [0.22, 0.10],   // 0.32 to 1,000 tiles of its own grounds there, but those are two thirds of their land and nearly all of ours (kindrates.js: 0.37 to 1,000 tiles of land, theirs 0.14 to 0.23)
	coverOfDarkness: [0.096, 0.099],
	eyeOfTheMagi: [0.171, 0.206],
	hutOfTheMagi: [0.099, 0.123],
	abandonedMine: [0.30, 0.18],   // 0.156 and 0.090 over the whole map; ours stand in the lands that are no start's, about half of it
	magicSpring: [0.62, 0.33],
	pillarOfFire: [0, 0.403],
	lighthouse: [0.10, 0],
};
// the grounds a kind stands on, where the originals keep to some
const GROUNDS = { swanPond: /^(grass|dirt|swamp)$/, magicSpring: /^rough$/ };
// the object types and subtypes of the core config; their art is the one the original scenarios stand most often (terrainArt.js artsOf), changed to the
// art real maps put on the zone's ground when put() places it
const CLASSES = {
	tradingPost: { type: 'tradingPostDUPLICATE' },      // the trading post of every ground but snow
	tradingPostSnow: { type: 'tradingPost' },
	university: { type: 'university' },
	sanctuary: { type: 'sanctuary' },
	hillFort: { type: 'hillFort' },
	cartographerLand: { type: 'cartographer', subtype: 'cartographerLand', rewardable: true },
	cartographerSub: { type: 'cartographer', subtype: 'cartographerSubterranean', rewardable: true },
	sign: { type: 'sign' },
	swanPond: { type: 'swanPond', subtype: 'swanPond', rewardable: true },
	coverOfDarkness: { type: 'coverOfDarkness', subtype: 'coverOfDarkness', rewardable: true },
	eyeOfTheMagi: { type: 'eyeOfTheMagi' },
	hutOfTheMagi: { type: 'hutOfTheMagi' },
	// the engine sets the troglodytes in an abandoned mine itself and draws what it yields from this list, the originals' own; on bare earth they use the other type's picture
	abandonedMine: { type: 'abandonedMine', subtype: 'mine', options: { possibleResources: ['mercury', 'ore', 'sulfur', 'crystal', 'gems', 'gold'] } },
	abandonedOnDirt: { type: 'mine', subtype: 'abandoned', options: { possibleResources: ['mercury', 'ore', 'sulfur', 'crystal', 'gems', 'gold'] } },
	magicSpring: { type: 'magicSpring', subtype: 'magicSpring', rewardable: true },
	pillarOfFire: { type: 'pillarOfFire', subtype: 'pillarOfFire', rewardable: true },
	lighthouse: { type: 'lighthouse', subtype: 'lighthouse', coast: true },
};
const baseTpl = (type, subtype) => {
	const a = artsOf(type, subtype);
	return a && a.length ? { animation: a[0].anim, mask: a[0].mask, visitableFrom: a[0].visitableFrom } : null;
};
// the one-way monolith colours the originals use, by the maps that have each (census: monolith1 to monolith8)
const ONE_WAY_COLOURS = [27, 30, 18, 3, 10, 7, 4, 4];

const { artsOf } = require('./terrainArt');
// the share of the originals that have each kind at all (127 scenarios, S350): the originals bunch their buildings on some maps and have none on others, so a map has a kind or
// not, drawn from its seed, and the rate above is spread over the maps that have it (rate / share), which keeps the rate per 1,000 ground tiles and the share of maps both at the originals'
const SHARE = { tradingPost: 0.62, university: 0.43, sanctuary: 0.42, hillFort: 0.44, cartographerLand: 0.13, cartographerSub: 0.08, sign: 0.42, oneWay: 0.36,
	// magi: the eye and the hut, on the same maps (36 of 39 and 37); the pillar of fire on a third of the maps with a level below, the lighthouse on 45 of 100 with a sea, the magic spring on 42 of 100 with stones
	swanPond: 0.44, coverOfDarkness: 0.32, magi: 0.30, abandonedMine: 0.33, magicSpring: 0.42, pillarOfFire: 0.33, lighthouse: 0.45 };
/** A map's yes or no for one kind, from its seed alone (a hash, so the fill's own stream is not moved and every biome and level of the map agrees). */
function hasKind(seed, key) {
	let h = Math.imul((Number(seed) | 0) + 1, 2654435761);
	for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
	h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
	h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
	return (((h ^ (h >>> 16)) >>> 0) / 4294967296) < SHARE[key];
}
const enabled = () => process.env.VMAPGEN_SPECIAL_BUILDINGS !== '0';

// The four states of the Special buildings control (S388, the player: "Template, Random, Off and On/Forced ... the player can leave it to the template, make it completely random, have it off
// always, or have it on always", with the amount slider as Water content has Amount of water). specialMode: 0 Template, 1 Random, 2 Off, 3 On.
const MODE_NAMES = ['Template', 'Random', 'Off', 'On'];
/** Whether a fill may draw special buildings: any open-layout biome (no zoneMeta), and on a named template only a neutral zone when the mode forces them (never a start zone). */
function zoneAllows(zoneMeta, force) {
	if (!zoneMeta) return true;
	if (!force) return false;
	return !/^(playerStart|cpuStart)$/.test(String((zoneMeta.spec && zoneMeta.spec.type) || '')) && !zoneMeta.ownerColor;
}
const unit = (seed, tag) => {   // a number in [0, 1) from the seed and a tag, its own hash so no stream of the map moves
	let h = Math.imul((Number(seed) | 0) + 7, 2654435761);
	for (let i = 0; i < tag.length; i++) h = Math.imul(h ^ tag.charCodeAt(i), 16777619);
	h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
	h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/**
 * What the mode and the amount make of a map: { amount, force, mode }. amount is the slider's number when the player set one (0 to 3x), else undefined; lean is Classic's
 * draw for the map (classicFeel.specialLean) or undefined; template is true on a named template.
 *   Off       none, on every layout, whatever the amount says.
 *   On        the amount (1x when it was never moved), on every layout: on a named template in its neutral zones (force).
 *   Random    from the seed: none on 3 maps in 10, else the amount (an amount drawn from 0.5x to 2.0x in steps of 0.1 when it was never moved), on every layout.
 *   Template  an amount set by hand counts as On at that amount; else Classic draws the count from its feel, and a named template has none (Coldshadow's Fantasy and Jebus
 *             Cross have none of their own).
 */
function resolveMode({ mode, amount, template, lean, seed }) {
	const m = Number.isFinite(Number(mode)) ? Math.max(0, Math.min(3, Math.round(Number(mode)))) : 0;
	const set = Number.isFinite(Number(amount)) && Number(amount) >= 0 ? Math.round(Number(amount) * 100) / 100 : undefined;
	if (m === 2) return { amount: 0, force: false, mode: m };
	if (m === 3) return { amount: set !== undefined ? set : 1, force: true, mode: m };
	if (m === 1) {
		if (unit(seed, 'specialRandomOn') < 0.3) return { amount: 0, force: false, mode: m };
		return { amount: set !== undefined ? set : Math.round((0.5 + Math.floor(unit(seed, 'specialRandomAmount') * 16) / 10) * 10) / 10, force: true, mode: m };
	}
	if (set !== undefined) return { amount: set, force: true, mode: m };
	if (template) return { amount: 0, force: false, mode: m };
	return { amount: lean !== undefined ? lean : 1, force: false, mode: m };
}

/**
 * The landmarks one fill adds, as the fill's landmark list takes them: { type, subtype, tpl, special: true } and, for a one-way pair,
 * { oneWay: true, type, subtype, tpl, exit: { type, subtype, tpl } }.
 * rare(rate): the fill's stochastic count for a rate per 1,000 usable cells; lever: the Special buildings slider; underground: the level is a cave level
 * (not a mirrored one); terrain: the zone's ground by lowercase name; rng: the fill's stream.
 * own: { rare, rng } the same count and stream for the kinds of S052, apart, so that a map without any of them is what it was; start: a player's start land; sea: the level has a sea; magi: what the map still lacks of ['hutOfTheMagi',
 * 'eyeOfTheMagi'], taken from it; first: the same for the kinds of which one is sure. row: the original a planned map follows (bodies.js drawCharacter): then it has that one's kinds, as many to 1,000 tiles
 * (ownkinds.json special; S752: nine maps of ours in 14 had signs, eleven originals in 35: each kind was drawn by itself).
 */
function draw({ rare, rng, lever, underground, terrain, seed, guardP, own = null, start = false, sea = false, magi = [], first = [], row = null }) {
	if (!enabled() || !(lever > 0)) return [];
	const out = [];
	const lvl = underground ? 1 : 0;
	const mk = (c, n, r = rng) => {
		const tpl = baseTpl(c.type, c.subtype || 'object');
		if (!tpl) return;
		// guardP(type): the chance this kind stands a guard of its own; the ask is drawn here so the fill holds the guard's tile when it places the building
		for (let i = 0; i < n; i++) out.push({ type: c.type, subtype: c.subtype || 'object', tpl, special: true, ...(c.rewardable ? { rewardable: true } : {}), ...(c.options ? { options: c.options } : {}), ...(c.coast ? { coast: true } : {}),
			...(guardP && GUARD_SHARE[c.type] !== undefined && r() < guardP(c.type) ? { guardAsk: true } : {}) });
	};
	// the count of one kind in this fill: none when the map does not have the kind, else the rate over the maps that do
	const its = row === null || underground ? null : require('./ownkinds.json').special[row], has = key => (its ? (key === 'magi' ? !!(its.hutOfTheMagi || its.eyeOfTheMagi) : !!its[key]) : hasKind(seed, key));
	const count = (key, rate) => (its ? rare((its[key.replace(/(Land|Sub)$/, '')] || 0) * lever) : has(key) ? rare(rate * lever / SHARE[key]) : 0);
	mk(terrain === 'snow' ? CLASSES.tradingPostSnow : CLASSES.tradingPost, count('tradingPost', RATES.tradingPost[lvl]));
	mk(CLASSES.university, count('university', RATES.university[lvl]));
	mk(CLASSES.sanctuary, count('sanctuary', RATES.sanctuary[lvl]));
	mk(CLASSES.hillFort, count('hillFort', RATES.hillFort[lvl]));
	mk(underground ? CLASSES.cartographerSub : CLASSES.cartographerLand, underground ? count('cartographerSub', RATES.cartographer[1]) : count('cartographerLand', RATES.cartographer[0]));
	mk(CLASSES.sign, count('sign', RATES.sign[lvl]));
	for (let n = count('oneWay', RATES.oneWay[lvl]); n > 0; n--) {
		const k = pickColour(rng), sub = 'monolith' + (k + 1), ent = baseTpl('monolithOneWayEntrance', sub), ex = baseTpl('monolithOneWayExit', sub);
		if (!ent || !ex) continue;
		out.push({ oneWay: true, type: 'monolithOneWayEntrance', subtype: sub, tpl: ent, exit: { type: 'monolithOneWayExit', subtype: sub, tpl: ex } });
	}
	if (own) {
		const some = (type, share = type) => (has(share) && (!GROUNDS[type] || GROUNDS[type].test(terrain)) ? own.rare(its ? (its[type] || 0) * lever * (type === 'abandonedMine' ? 1.9 : 1) : RATES[type][lvl] * lever / SHARE[share]) : 0);   // 1.9: no start's land has one
		for (const type of ['swanPond', 'coverOfDarkness', 'magicSpring', ...(underground ? ['pillarOfFire'] : []), ...(sea && !underground ? ['lighthouse'] : [])]) mk(CLASSES[type], some(type), own.rng);
		// a hut shows what the eyes see: one of each first, then as many as the rates give
		for (const type of ['hutOfTheMagi', 'eyeOfTheMagi']) { const first = has('magi') && magi.includes(type) ? 1 : 0; if (first) magi.splice(magi.indexOf(type), 1); mk(CLASSES[type], Math.max(first, some(type, 'magi')), own.rng); }
		// none in a start's land: on the originals an abandoned mine stands seven steps and more from any start, half of them 21, and it pays its owner every day
		// (the first land that may have one has one, on a map of the third that has any: a planned map's lands without a player are small, and 1 map of 14 had one, 4 of the originals')
		if (!start) { const sure = has('abandonedMine') && first.includes('abandonedMine') ? 1 : 0; if (sure) first.splice(first.indexOf('abandonedMine'), 1); mk(terrain === 'dirt' ? CLASSES.abandonedOnDirt : CLASSES.abandonedMine, Math.max(sure, some('abandonedMine')), own.rng); }
	}
	return out;
}

function pickColour(rng) {
	const total = ONE_WAY_COLOURS.reduce((a, b) => a + b, 0);
	let roll = rng() * total;
	for (let i = 0; i < ONE_WAY_COLOURS.length; i++) { roll -= ONE_WAY_COLOURS[i]; if (roll <= 0) return i; }
	return 0;
}

// the chance each kind draws a guard of its own, as the top-up to the share the originals stand a monster beside (census S350: hill fort .58, university .53, cartographer
// .52, trading post .25, sanctuary .25). Stacks stand beside a special building anyway (80 Classic maps with no own guard, slider 1: hill fort 31.3 percent, university 9.2,
// cartographer 17.2, trading post 27.2, sanctuary 22.8), so the own draw asks (target - beside) / (1 - beside), over the .88 of asks that find a tile: .44, .55, .48, none for
// the trading post (already over) and .03 for the sanctuary. Used by content.js GUARD_CHANCE and the guard ask drawn with each building.
// S350 (the ring ruler, the lead 11-21: a stack on the door tile or one of its eight neighbours is what a hero meets): beside by the ring with no own guard (48 Classic maps): hill fort 12.7, university 5.8, cartographer 4.9, trading post 11.1, sanctuary 6.8 percent; the originals by the ring: 50.8, 51.5, 52.9, 17.6, 15.1; own ask (target - beside) / ((1 - beside) x .88 that find a tile): .50, .55, .57, .08, .10.
// measured with these asks (48 Classic maps, ring ruler, originals in brackets): hill fort 46.9 (50.8), university 49.1 (51.5), cartographer 64.6 (52.9), trading post 20.1 (17.6), sanctuary 14.5 (15.1); so the hill fort goes to .55 and the cartographer back to .50 (it read 50.0 at .48)
// S052's kinds: a stack within two tiles of the door on the originals at 32 of 100 covers of darkness, 21 eyes, 28 huts, 30 pillars of fire, 27 lighthouses, 12 swan ponds and 11 magic springs, with about one in ten there anyway; an abandoned mine has its own troglodytes
const GUARD_SHARE = { hillFort: 0.55, university: 0.55, cartographer: 0.50, tradingPost: 0.08, tradingPostDUPLICATE: 0.08, sanctuary: 0.10, coverOfDarkness: 0.27, eyeOfTheMagi: 0.13, hutOfTheMagi: 0.22, pillarOfFire: 0.25, lighthouse: 0.21, swanPond: 0.02, magicSpring: 0.01 };

/** one trading post for a ground, as draw() makes it */
function post(terrain) {
	const c = terrain === 'snow' ? CLASSES.tradingPostSnow : CLASSES.tradingPost, tpl = baseTpl(c.type, 'object');
	return tpl ? { type: c.type, subtype: 'object', tpl, special: true } : null;
}

module.exports = { draw, post, enabled, hasKind, resolveMode, zoneAllows, MODE_NAMES, RATES, SHARE, GUARD_SHARE, CLASSES };
