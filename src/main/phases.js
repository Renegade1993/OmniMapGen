/**
 * phases.js - the generator's real stages, in the order it goes through them,
 * with the words the game's load screen shows for each.
 *
 * the player (2026-09-27): the load screen's bar can sit still long enough to look
 * broken while a map is made; he wants flavour text that follows the real
 * work, one line per stage ("Founding Towns", "Sculpting Erathia",
 * "Engineering Roads", "Discovering Resources"). As the generator enters a
 * stage it writes `[phase] <n>/<total> <id>` to stderr (phase below). The
 * mod's translations carry each text as vcmi.mapGen.phase.<id>
 * (tools/gen_vcmi_ui.js), and DMB's load screen shows it and sets its bar to
 * n/total. Each stage is written once and in this order, so the bar never
 * goes back: a stage a map does not have (no water, one level) is skipped,
 * and a second level's run through the same stages stays on the first's.
 */
'use strict';

const PHASES = [
	['lore', 'Gathering the Lore of the Realm'],     // the mods read and indexed
	['charter', 'Consulting the Cartographers'],     // the template and its zones
	['seas', 'Filling the Seas'],                    // where the water goes
	['sculpt', 'Sculpting Erathia'],                 // the zones laid out
	['lands', 'Painting the Lands'],                 // each zone's terrain
	['borders', 'Raising the Borders'],              // zone walls and the passages through them
	['capitals', 'Founding the Capitals'],           // the players' own towns
	['towns', 'Founding Towns'],                     // every other town
	['harbours', 'Building the Harbours'],           // shipyards and boats
	['monoliths', 'Binding the Monoliths'],          // portal pairs
	['roads', 'Engineering Roads'],
	['mountains', 'Heaving Up the Mountains'],       // the walls turned to scenery
	['valleys', 'Carving the Valleys'],              // the packs of scenery inside the zones
	['ridges', 'Raising the Ridges'],                // the interior masses, grown as the engine grows them
	// the lower level's own run through the long stages (a stage is announced once, and level 1 meets them after
	// level 0 has passed, so each has a twin that only level 1 announces: phase() below). One line of them names the underground, the
	// rest do not (the player, 2026-10-24: "too many mentions of the depths in the load screens"); a one-level map announces none of them.
	['sculptBelow', 'Sculpting the Underworld'],
	['landsBelow', 'Staining the Stone'],
	['bordersBelow', 'Setting the Boundary Stones'],
	['mountainsBelow', 'Raising the Crags'],
	['valleysBelow', 'Hollowing the Halls'],
	['ridgesBelow', 'Shoring Up the Pillars'],
	['underworld', 'Opening the Gates'],        // the gates between levels
	['resources', 'Discovering Resources'],          // mines, treasure, dwellings, banks, guards
	['resourcesBelow', 'Filling the Hoards'],   // the same on the lower level
	['edges', 'Sealing the Edge of the World'],      // the map's rim
	['paths', 'Walking Every Path'],                 // every start, town and pile reachable
	['forests', 'Planting the Forests'],             // the scenery's art chosen
	['weave', 'Weaving the Terrain'],                // the terrain tiles solved
	['guards', 'Mustering the Guards'],              // each guard's creature
	['shores', 'Smoothing the Shores'],              // terrain edges the art can draw
	['rivers', 'Carving the Rivers'],
	['ink', 'Inking the Map'],                       // the map file written
];

let reached = -1;
let level = 0;

/** The level being planned: on level 1 and below a stage is announced as its `Below` twin, or not at all. */
function setPhaseLevel(l) {
	level = l;
}

/** Enter stage `id`: write its line once, and never one before it. */
function phase(id) {
	let key = id;
	if (level > 0) {
		key = id + 'Below';
		if (!PHASES.some(p => p[0] === key)) return;
	}
	const i = PHASES.findIndex(p => p[0] === key);
	if (i <= reached) return;
	reached = i;
	process.stderr.write(`[phase] ${i + 1}/${PHASES.length} ${key}
`);
}

/** Start a new run's count (a process that makes more than one map). */
function resetPhases() {
	reached = -1;
	level = 0;
}

module.exports = { PHASES, phase, resetPhases, setPhaseLevel };
