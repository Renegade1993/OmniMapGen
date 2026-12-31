/**
 * knobs.js - every generator lever a player can move, in one list (queue
 * item 25, the in-game MapGen UI).
 *
 * The in-game settings pages, the settings schema entries and the English
 * strings are all produced from this list, so a default can never drift
 * between them again (the standalone Electron app, retired 2026-09-26, had
 * carried four stale defaults that would have undone the corpus
 * calibration). Defaults are read from BIOME_DEFAULTS, not restated.
 *
 * A knob reaches the generator as `--bio.<key> <number>` (generate-cli.js),
 * except the ones marked `cli`, which are the generator's own flags.
 *
 * Fields: key, page, label, help, min, max, step, and optionally `stops`
 * (named positions on the scale, for a notched control), `unit` ('x' for a
 * multiplier, shown as 1.0x), `cli`, and `ignoredOnTemplate` (a lever a template
 * map does not read: the lobby shows it greyed with this one-line reason, never
 * as a control that silently does nothing; the lead, 2026-10-20). A label fits the page at about 21
 * characters; a longer one runs under its control.
 */
'use strict';

const { BIOME_DEFAULTS } = require('./biomes');
const { WATER_SHAPES, MAX_COVERAGE } = require('./water');

const PAGES = [
	// "Biomes" is the player's word for what the generator calls zones (2026-09-27: every
	// "zone" a player reads); the ids and setting keys stay, so saved settings hold
	{ id: 'zones', label: 'Biomes' },
	{ id: 'borders', label: 'Borders' },
	{ id: 'treasure', label: 'Treasure' },
	{ id: 'monsters', label: 'Monsters' },
	{ id: 'underground', label: 'Underground' },
	{ id: 'scenery', label: 'Scenery' },
	{ id: 'water', label: 'Water' },
];

const KNOBS = [
	// ---- zones
	{ key: 'zoneCells', page: 'zones', label: 'Biome size',
		help: 'Map cells per biome (a 20 by 20 patch is 400). Bigger biomes mean fewer of them. Player starts are sized on their own: together they take about half the land. A template keeps its zones; at 400 they are its own sizes, bigger biomes give its neutral zones more of the land and the starts less, smaller biomes the other way.',
		min: 150, max: 3000, step: 50 },   // 1500 until 2026-10-20: the engine's Nostalgia (24 zones on 144x144, two levels) sat at the top of the slider with no margin
	// the player, 2026-09-25, on the old flat 12-zone default binding on every map
	// bigger than about 72x72 at the default zone size: "bigger means
	// density parameters stay the same, you just get more of them." The
	// range now covers what Zone size actually implies at the largest map
	// (252x252 at Zone size's own minimum, 150, wants 423 zones), and the
	// default (300) sits above what any map wants at the default zone size
	// (400) so it stays out of the way unless someone deliberately pulls it
	// down to make a few large, simple zones on purpose.
	{ key: 'zoneCap', page: 'zones', label: 'Most biomes per level',
		help: 'The most biomes a level may have, starts included. It only matters when set below what Biome size gives; the biomes then grow to fill the map. Without a template a level never has fewer than a biome for each of its starts and two more. A template under the cap merges its zones, the smallest linked pair first, until it fits (21 zones at a cap of 8 on two levels become 16); at the default it keeps all of them.',
		min: 4, max: 450, step: 1 },
	{ key: 'startZoneShare', page: 'zones', label: 'Start biome size',
		help: 'How much of the land the players\' start biomes take together, split evenly between them: 0.5 is about half, as real maps give. On a template 0.5 is its own start zones; more gives the starts more of the land and the neutral zones less.',
		min: 0.2, max: 0.8, step: 0.05 },
	{ key: 'zoneSizeVariety', page: 'zones', label: 'Biome size variety',
		help: 'How unequal the biomes are in size, starts aside. At 0 they are as even as the layout draws them; at 1 the big ones are far bigger and the small ones smaller (the tenth-largest against the tenth-smallest: about 4 to 1 at 0, 16 to 1 at 1). On a template 0 is its own sizes.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'richPlacement', page: 'zones', label: 'Rich zones',
		help: 'Where the treasure biomes go. Far: as far from the starts as the map allows. Centre: in the middle of the map. Between: between the starts, each rich zone shared by its two nearest players. Random: one of the three, picked from the seed. On a template Far keeps its own rich zones; Centre and Between give its richest treasure to the zones in that place, and its starts and special zones keep theirs. Where several of its zones have the same treasure, the better placed among them get more of it and the others less.',
		min: 0, max: 3, step: 1, stops: [[0, 'Far'], [1, 'Centre'], [2, 'Between'], [3, 'Random']] },
	{ key: 'highLootRatio', page: 'zones', label: 'Treasure biomes',
		help: 'Share of the biomes, starts aside, that are treasure biomes: the richest loot behind the strongest guards. On a template 0.25 is its own loot: its treasure zones keep their number and their piles and guards grow with the setting (half the value at 0, two and a half times at 1).',
		min: 0, max: 1, step: 0.05 },
	{ key: 'townRatio', page: 'zones', label: 'Neutral town biomes',
		help: 'Neutral towns. On a chosen template 0.10 is its own towns scaled to the map size, and the slider scales that count (0.20 doubles it, 0 leaves only the start towns). On the open layout it is the share of biomes, starts aside, built around a neutral town.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'lowLootRatio', page: 'zones', label: 'Open low-loot biomes',
		help: 'Share of the biomes, starts aside, that are open ground with light loot and resource buildings such as windmills and water wheels. On a template 0.25 is its own loot: its junction zones keep their number and their loot lightens as the setting rises (twice the value at 0, two fifths at 1).',
		min: 0, max: 1, step: 0.05 },

	// ---- borders and links
	{ key: 'borderSolidity', page: 'borders', label: 'Border solidity',
		help: 'How biomes are walled off from each other. Solid: thick, uneven mountain rims, as the game\'s own generator makes them. Mixed and Band: an even strip, with smaller rims or none. Porous: thin walls one tile wide. None: no walls, only a change of terrain.',
		min: 0, max: 1, step: 0.05,
		// stops sit on the generator's own thresholds (biomes.js rimModeOf,
		// rimLobeScale, bordersOff) so the label names the mode you get
		stops: [[0, 'None'], [0.25, 'Porous'], [0.5, 'Band'], [0.75, 'Mixed'], [1, 'Solid']] },
	// on the Borders page, with its tooltip in the player's words (2026-09-27)
	{ key: 'biomeWobble', page: 'borders', label: 'Border wobble',
		help: 'How much the borders between biomes bend. 0 gives straight lines; higher values make the borders meander, which changes the shape of every biome and the ground beside each border.',
		min: 0, max: 1.5, step: 0.05 },
	{ key: 'interconnectivity', page: 'borders', label: 'Biome connections',
		help: 'Share of neighbouring biomes joined by a passage. Lower gives fewer ways through; every biome can still be reached. On a template the default is its own links: above it zones that touch gain passages, guarded like the strongest link either has; below it some of its links close, each only if every zone can still be reached. A start\'s links are always the template\'s.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'layoutFamily', page: 'borders', label: 'Layout family',
		help: 'How the biomes join. Mixed joins neighbours as the map\'s cut makes them. Tree: one way between any two biomes. Sparse mesh: a tree with a few loops. Hub: every start joins one central biome, by a portal pair where the two do not touch. Pairs: the starts joined two by two, nearest first, and the pairs joined through the other biomes. Ring: the biomes round the map\'s edge joined in a circle. Chain: the same circle opened into a line, away from the starts where there is room. Random picks one of these from the seed. Past Mixed, Biome connections opens more borders on top (none at 0; never one between two starts from Hub on) and Portal share is the share of the links that are portal pairs. Templates keep their own links.',
		min: 0, max: 7, step: 1, stops: [[0, 'Mixed'], [1, 'Tree'], [2, 'Sparse mesh'], [3, 'Hub'], [4, 'Pairs'], [5, 'Ring'], [6, 'Chain'], [7, 'Random']], default: 0,
		ignoredOnTemplate: 'A template joins its biomes by its own links.' },
	{ key: 'interconnectPortal', page: 'borders', label: 'Portal share',
		help: 'Share of the passages that are a pair of portals instead of a gap in the wall. The game has eight portal colours, so past eight pairs the rest open as gaps. On a template the default is the template\'s own portals; above it a share of its other passages, a start\'s never, become portal pairs with their guard and road kept.',
		min: 0, max: 1, step: 0.02 },
	{ key: 'openPathNoRoad', page: 'borders', label: 'Passages without road',
		help: 'How often a passage has no road through it, set against Passages with road: equal settings give half of each. On a template the default is the template\'s own roads; with more road weight, passages without one gain a road, with less some lose theirs, a start\'s excepted.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'openPathRoad', page: 'borders', label: 'Passages with road',
		help: 'How often a passage has a road through it, set against Passages without road: equal settings give half of each. On a template the default is the template\'s own roads; with more road weight, passages without one gain a road, with less some lose theirs, a start\'s excepted.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'roadNetwork', page: 'borders', label: 'Build Road Network',
		help: 'Roads linking every town. Off means no roads on the map at all: none to see and no road bonus for moving, while the ground between places stays open to walk. Road type then does nothing.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },
	{ key: 'roadType', page: 'borders', label: 'Road type',
		help: 'What the roads are paved with. Moving along cobblestone costs half what open grass does, gravel 65% and dirt 75%. Real random maps pave nearly every road with cobblestone. Does nothing while Build Road Network is Off.',
		min: 0, max: 2, step: 1, stops: [[0, 'Dirt'], [1, 'Gravel'], [2, 'Cobblestone']], default: 2 },

	// ---- treasure
	{ key: 'artifactDensity', page: 'treasure', label: 'Artifacts',
		help: 'How many artifacts lie on the map. 0 places none; more puts more of them in the zones, as loose treasure and behind guards. Artifact quality below decides which kinds.',
		min: 0, max: 0.02, step: 0.001 },
	{ key: 'artifactRichness', page: 'treasure', label: 'Artifact quality',
		help: 'How good the artifacts are: low gives mostly treasure and minor artifacts, high more major artifacts and relics. On a template the default is its own treasure values; the slider moves the mix of tiers and keeps the number.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'pickupDensity', page: 'treasure', label: 'Chests and campfires',
		help: 'How many treasure chests, spell scrolls and campfires: 1x is the usual amount, 2x twice as many, 0 none.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	{ key: 'resourceDensity', page: 'treasure', label: 'Resource piles',
		help: 'How many resource piles lie loose on the map: 1x is the usual amount, 0 none.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	{ key: 'mineDensity', page: 'treasure', label: 'Mines',
		help: 'How many mines, not counting each start sawmill and ore pit: 1x is the usual amount (on a template, its own mines scaled to the map size), 0 none.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	{ key: 'starterMines', page: 'treasure', label: 'Starting mines',
		help: 'Whether every start gets a sawmill and an ore pit beside its town, as the original maps give every player wood and ore at home. Off leaves the starts without them; the zones\' other mines do not change.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },
	{ key: 'dwellingDensity', page: 'treasure', label: 'Creature dwellings',
		help: 'How many creature dwellings stand outside the towns: 1x is the usual amount, 0 none.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	{ key: 'bonusDensity', page: 'treasure', label: 'Shrines and bonuses',
		help: 'How many shrines, schools and buildings that raise a skill, luck or morale: 1x is the usual amount, 0 none.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	// S350 (the player, 2026-11-19: "Special buildings (slider on the Treasure page)"): the buildings the original scenarios have and no shrine slider covers
	// S388 (the player: "the old school buildings need a multi-button setting like the water has. Template, Random, Off and On/Forced"): the mode, with the amount slider beside it as Water content has Amount of water
	{ key: 'specialMode', page: 'treasure', label: 'Special buildings',
		help: 'Trading posts, universities, sanctuaries, hill forts, cartographers, signs and one-way portals, as the original scenarios have them. Template (the default): the layout decides. Classic draws the amount from its feel, none on a map that feels like the game\'s Nostalgia, and a template map has none of its own; moving the amount below counts as On. Random: the map decides from its seed, none on three maps in ten, else an amount between 0.5x and 2x. Off: none, on every layout. On: always, on every layout; on a template they stand in its neutral zones, never in a start zone.',
		min: 0, max: 3, step: 1, stops: [[0, 'Template'], [1, 'Random'], [2, 'Off'], [3, 'On']], default: 0 },
	{ key: 'specialDensity', page: 'treasure', label: 'Special amount',
		help: 'How many special buildings stand on the map: 1x is the amount the original scenarios have, 0 none, up to 3x. Left on Template it follows the choice above; set by hand it counts as On at that amount, on a template map too, unless the choice above is Off.',
		min: 0, max: 3, step: 0.1, unit: 'x' },   // S365: a value below the range (the lobby sends -1) is Template; so is the lever left out (every slider has the notch since S385, tools/gen_vcmi_ui.js)

	// ---- monsters (the player, 2026-09-24: a tier control, one stack-size scale that
	// moves the whole curve, and a guard switch per placement context)
	{ key: 'monsterStrength', page: 'monsters', label: 'Monster tier',
		help: 'Shifts every monster by whole creature levels: Weak puts a level 2 creature where a level 3 one would stand, Strong a level 4 one.',
		min: -2, max: 2, step: 1, stops: [[-2, 'Very weak'], [-1, 'Weak'], [0, 'Normal'], [1, 'Strong'], [2, 'Very strong']] },
	{ key: 'stackScale', page: 'monsters', label: 'Stack size',
		help: 'How many creatures stand in each stack. At 1.0x the game rolls each creature\'s usual number; 2.0x about doubles every stack, 0.5x halves it.',
		min: 0.25, max: 3, step: 0.05, unit: 'x' },
	{ key: 'guardDensity', page: 'monsters', label: 'Monster count',
		help: 'How many monsters guard treasure or stand in the open: 1x is the usual number, 0 none. Guards between biomes follow Guards at bottlenecks.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	{ key: 'guardShare', page: 'monsters', label: 'Guarding vs roaming',
		help: 'Share of the monsters that guard something worth taking; the rest stand in the open. 100% (the default) puts every monster on a guard post, on the open layout as on a template, and none in the open; 0% leaves every monster roaming on the open layout. On a template each guard brings some roaming monsters below 100%, on average 2 x (1 - the setting), and the guards stay: up to about a third more monsters on large maps, less on small ones (a 72x72 template gave 1.05 times as many at 50% and 1.15 at 0%). From 0.3.18 the scale runs 0 to 100%; before it the same map was 75%.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'guardTreasure', page: 'monsters', label: 'Guards on treasure',
		help: 'Monsters guard artifacts, chests, Pandora\'s boxes, prisons, banks and other treasure. Off leaves treasure unguarded, and those monsters stand in the open instead.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },
	{ key: 'guardMines', page: 'monsters', label: 'Guards on mines',
		help: 'Monsters guard mines and other resource buildings. Off leaves them unguarded.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },
	{ key: 'guardDwellings', page: 'monsters', label: 'Guards on dwellings',
		help: 'Monsters guard creature dwellings. Off leaves them unguarded.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },
	{ key: 'guardBottlenecks', page: 'monsters', label: 'Guards at bottlenecks',
		help: 'Monsters guard the ways between biomes: passages and gates, a template\'s links included. Off leaves them all open.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },
	{ key: 'chokeGuardRatio', page: 'monsters', label: 'Bottleneck guard share',
		help: 'Share of the passages between biomes with a guard in them. A passage out of a start always has one. On a template the default is the template\'s own guards; below it some passages lose theirs (none at 0), above it passages the template leaves open gain one. On a map much smaller than the template is made for, the default leaves its links open (a 36x36 Coldshadow) or some of them (sizes in between); the top of the slider guards every link again.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'guardGradient', page: 'borders', label: 'Guard gradient',
		help: 'How much weaker the guards between biomes are near the starts than far from them. 0 leaves them as they are. At 1 a start\'s ways out are guarded two creature levels lower and the passages farthest from every start two levels higher; on a template its own link guards run from a third of their strength at the starts to three times at the farthest. A level with no start counts as far.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'guardDistance', page: 'borders', label: 'Guards by distance',
		help: 'How much stronger the guards get the farther they stand from the starts. 0 leaves them as they are. At 1 the stacks nearest the starts are a creature level weaker and the farthest a level stronger, every kind of guard alike, the average level unchanged.',
		min: 0, max: 1, step: 0.05 },
	{ key: 'guardPortals', page: 'monsters', label: 'Guards at portals',
		help: 'Off: no monster in front of any portal end, whatever put it there.\nOn: a monster in front of every portal end.\nTemplate: the template\'s own guards on its portal links and none on the rest; the open layout reads this as On. Classic has portals only when Portal share is turned up; until then there is nothing here to guard.',
		min: 0, max: 2, step: 1, stops: [[0, 'Off'], [1, 'On'], [2, 'Template']], default: 2 },
	{ key: 'lootGuardWeight', page: 'monsters', label: 'Treasure guard pull',
		help: 'How strongly guards gather on treasure and dwellings compared with the rates measured on your random maps.',
		min: 0, max: 4, step: 0.1, unit: 'x' },
	{ key: 'mineGuardWeight', page: 'monsters', label: 'Mine guard pull',
		help: 'How strongly guards gather on mines compared with the rates measured on your random maps.',
		min: 0, max: 4, step: 0.1, unit: 'x' },

	// ---- underground
	{ key: 'subterraneanGateRatio', page: 'underground', label: 'Gates between levels',
		help: 'How many subterranean gates link the surface and the underground: 1x is the usual number. On a template 1x is its own gates, a pair on each link that has one; above it links gain a second pair, guarded like the link (2x: every link). Below 1x a template keeps its gates.',
		min: 0, max: 2, step: 0.1, unit: 'x' },
	{ key: 'subterraneanNarrow', page: 'underground', label: 'Narrow tunnels',
		help: 'How the underground is carved: 0 gives wide caverns, 1 narrow tunnels between small chambers.',
		min: 0, max: 1, step: 0.05 },
	// the player (2026-09-27): starts underground by default, as in the game, inferred
	// from the template, and the player's to override
	{ key: 'undergroundStarts', page: 'underground', label: 'Starting levels',
		help: 'Split Spawns Between Overworld and Underground: decides which level each player starts on, on a two-level map.\nAll Overworld: every start on the surface.\nMixed: some starts on the surface and some underground, spread as far apart as possible.\nAll Underground: every start underground; needs a two-level map.\nRandom: each seed picks one of the other three.\nTemplate preference: {templatePreference}\nOn a one-level map every start is on the surface, whatever is chosen.',
		min: 0, max: 4, step: 1, stops: [[0, 'All Overworld'], [1, 'Mixed'], [2, 'All Underground'], [3, 'Random'], [4, 'Template preference']] },
	{ key: 'subterraneanOpen', page: 'underground', label: 'Open cave floor',
		help: 'How much of the underground is open floor rather than solid rock. Real two-level maps leave about 57% open.',
		min: 0.2, max: 0.9, step: 0.05 },
	// S341 (the player, 2026-11-19: "a map generation tick option somewhere to set the subterranean layer to mimic the overworld")
	{ key: 'mirrorLevels', page: 'underground', label: 'Subterranean Like Overworld',
		help: 'Makes the underground a second map like the overworld: its own starting positions and its own centre, joined to the top level by portals, with no cave floor or rock. Which level each player starts on still follows Starting levels (on Mixed, only a player whose town belongs underground, a Dungeon, starts down there). Narrow tunnels and Open cave floor do nothing while it is on. It does nothing on a one-level map, or on a template that is one fixed map.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']] },

	// ---- scenery
	{ key: 'decorDensity', page: 'scenery', label: 'Scenery',
		help: 'How much scenery (mountains, trees, rocks) fills the inside of biomes: 1x is the usual amount. At 0 only the rocks that close the way past a guard stay. The walls between biomes follow Border solidity.',
		min: 0, max: 2, step: 0.1, unit: 'x' },
	{ key: 'rivers', page: 'scenery', label: 'Rivers', cli: 'rivers',
		help: 'Whether rivers run across the land of the map. Off draws none; On draws them in the amount River amount sets.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']], default: 1 },
	{ key: 'obelisks', page: 'scenery', label: 'Obelisks and Grail',
		help: 'Template places the obelisks as the template (or the open layout) does. On places obelisks on any map, at the rate real random maps of this size carry, where the map has none. Off places no obelisks and no Grail.',
		min: 0, max: 2, step: 1, stops: [[0, 'Template'], [1, 'On'], [2, 'Off']], default: 0 },
	{ key: 'riverAmount', page: 'scenery', label: 'River amount',
		help: 'How much of the map the rivers run through: 1x is what real random maps have.',
		min: 0.25, max: 3, step: 0.25, unit: 'x', default: 1 },

	// ---- map (drawn on the Map page, beside the player counts)
	{ key: 'teams', page: 'map', label: 'Teams',
		help: 'How many allied teams the players form, dealt out in colour order: with two, red, tan, orange and teal against blue, green, purple and pink. None: every player for themselves.',
		// to seven, as the game's own Random Map Setup offers
		min: 1, max: 7, step: 1, stops: [[1, 'None'], [2, 'Two'], [3, 'Three'], [4, 'Four'], [5, 'Five'],
			[6, 'Six'], [7, 'Seven']], default: 1 },

	// ---- the game's own Random Map Setup choices (stock: true), which the
	// classic tab lays out as that screen does; the released tab has its own
	// players, road type and water levers instead, and leaves these out
	{ key: 'compOnly', page: 'map', stock: true, label: 'Computer only players',
		help: 'Players only the computer plays, beside the human or computer seats. Random picks a number the template allows.',
		min: -1, max: 7, step: 1, default: 3 },
	{ key: 'roadDirt', page: 'map', stock: true, label: 'Dirt road',
		help: 'Allows dirt roads. Roads take the best type allowed, cobblestone first, as in the game\'s own generator; with none allowed there are no roads.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']], default: 1 },
	{ key: 'roadGravel', page: 'map', stock: true, label: 'Gravel road',
		help: 'Allows gravel roads. Roads take the best type allowed, cobblestone first, as in the game\'s own generator; with none allowed there are no roads.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']], default: 1 },
	{ key: 'roadCobblestone', page: 'map', stock: true, label: 'Cobblestone road',
		help: 'Allows cobblestone roads. Roads take the best type allowed, cobblestone first, as in the game\'s own generator; with none allowed there are no roads.',
		min: 0, max: 1, step: 1, stops: [[0, 'Off'], [1, 'On']], default: 1 },
	// S926, S931 (the player, December 30th: "pick from subtemplates in a secondary dropdown"): the scenarios of Classic Scenarios that are on (rmg/classicTypes.js SCENARIOS)
	{ key: 'scenario', page: 'map', stock: true, label: 'Subtemplate',
		help: 'Classic Scenarios only. Random draws one of the scenarios by the map number. Golems Aplenty: Golem Factories to take, as in the original scenario. Open Country: countries with long lanes and wild belts between the players.',
		min: 0, max: Math.max(...require('../rmg/classicTypes').scenariosOn().map(s => s.value)), step: 1, stops: [[0, 'Random'], ...require('../rmg/classicTypes').scenariosOn().map(s => [s.value, s.name])], default: 0 },
	{ key: 'waterContent', page: 'map', stock: true, label: 'Water content',
		help: 'None makes a dry map. Normal lays the water as this page sets it, Islands as islands; with Amount of water at 0%, either one uses 20% water. Random rolls one of the three. Template places the water as the template does.',
		min: -1, max: 3, step: 1, stops: [[0, 'None'], [1, 'Normal'], [2, 'Islands'], [-1, 'Random'], [3, 'Template']], default: 3 },   // rests on Template (the player, S385, S387); a lobby without the button sends nothing, which is dry

	// ---- water
	{ key: 'waterCoverage', page: 'water', label: 'Amount of water',
		help: 'How much of the surface is water. 0 is a dry map; more water leaves less land and more shore. Islands and Archipelago need about a quarter of the surface or more to part the islands.',
		min: 0, max: MAX_COVERAGE, step: 0.05 },
	{ key: 'waterShape', page: 'water', label: 'Water layout',
		help: 'Where the water goes. ' + WATER_SHAPES.map(s => `${s.label}: ${s.help}`).join(' ') + ' Random: one of the land layouts, picked from the seed. Template: as the template places its water.',
		min: 0, max: WATER_SHAPES.length + 1, step: 1, default: WATER_SHAPES.length + 1,
		stops: [...WATER_SHAPES.map((s, i) => [i, s.label]), [WATER_SHAPES.length, 'Random'], [WATER_SHAPES.length + 1, 'Template']] },
	// the player, 2026-10-14, on the Archipelago picture: "islands should be way less strictly circular"; every rule a control
	{ key: 'islandShape', page: 'water', label: 'Island shape',
		help: 'How islands are drawn on Islands and Archipelago: 0 round; higher stretches, bends and lobes each island its own way, with ragged coasts, and a few stay near round.',
		min: 0, max: 1.5, step: 0.05 },
	// the player, 2026-10-15: the dragon dwellings on several small islands or all on one large one, varying by seed
	{ key: 'dragonIslandLayout', page: 'water', label: 'Dragon islands',
		help: 'On island maps, where the template\'s dragon dwellings go: Auto picks one of the two by seed (one large only on maps of 108 or more a side, and only where every start keeps a roomy island); Several small puts each dragon zone on an island of its own; One large puts them all on one island in the middle.',
		min: 0, max: 2, step: 1, stops: [[0, 'Auto'], [1, 'Several small'], [2, 'One large']] },
	{ key: 'waterAccess', page: 'water', label: 'Harbours',
		help: 'Where heroes can get a boat. Starts: a shipyard at each start on the shore. Towns: a shipyard in every biome with a town on the shore, as the game\'s own generator does. Every biome: a boat in every other biome on the shore too, and a biome that touches no water gets its harbour on the nearest shore beside it. Lakes under 25 tiles get none; on Islands and Archipelago every player still starts with a shipyard and a boat. From Starts up, a template\'s crossroads that the sea leaves alone in the middle is an island you sail to; at None a land strip joins it to the shore.',
		min: 0, max: 3, step: 1, stops: [[0, 'None'], [1, 'Starts'], [2, 'Towns'], [3, 'Every biome']] },
	{ key: 'waterTreasure', page: 'water', label: 'Treasure on the water',
		help: 'How much treasure lies on the water: flotsam, sea chests, survivors, shipwrecks and derelict ships. 1x is the usual amount, 0 none.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
	// the player (2026-09-27): a density lever for the buildings on the water, as the
	// land's biomes have theirs
	{ key: 'waterBuildings', page: 'water', label: 'Buildings on the water',
		help: 'How many sites a boat can visit: mermaids and buoys for luck and morale, sirens, and whirlpools, which come in pairs and throw a ship from one to the other. 1x is the usual number.',
		min: 0, max: 3, step: 0.1, unit: 'x' },
];

// defaults come from the generator itself; booleans read as 0/1
for (const k of KNOBS) {
	if (k.default === undefined) {
		const v = BIOME_DEFAULTS[k.key];
		k.default = typeof v === 'boolean' ? (v ? 1 : 0) : v;
	}
	if (k.default === undefined) throw new Error(`knob ${k.key} has no default`);
}

module.exports = { PAGES, KNOBS };
