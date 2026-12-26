'use strict';
/**
 * The state of a lever when it reaches the generator (S358, K 2026-11-19: "the sliders always dominate and rule. The exception is "random" or
 * "Template" those defer, and allow the template to "lean"").
 *
 * A lever is in one of three states:
 *   set       a number inside its range (or a stop that is not Random or Template): the value is law, whatever the lean, the band or a template says;
 *   deferred  absent, the word "template", a number below the lever's range (the lobby sends one less than the range for Template), the stop labelled
 *             Template on a lever the lean draws (Starting levels), or "random" on a lever the lean draws: the choice goes to the map's lean
 *             (classicBands.js, classicFeel.js) on Classic, and to the template's own value on a named template;
 *   random    "random" on a lever the lean does not draw: rolled in its range from the map's seed (stockChoices.randomLever), then set.
 *
 * A fourth case is no choice at all (S358, S385, S484; the lead 2026-12-22): the lobby stores every number it writes, and its old Reset wrote the plain default of every
 * lever. K's lobby of November 21st held 58 numbers, 55 of them written so, and they kept Classic's bands and draws out: 30 areas on a 144x144 map where an empty lobby gives
 * 11. So a number equal to a plain default of a published version (mod/old-defaults.json) is taken as Template, on Classic and on the named templates, unless the options say
 * --settingsVersion 2 or more: a lobby that has cleared the old numbers, and there every number is law, one equal to an old default too.
 *
 * defer() takes the --bio options of a run and returns { opt, handed, rolls }: opt without the deferred levers, the names handed over, and the levers
 * left to roll (the caller rolls them, so the roll stays where it was), and stale, the levers whose old stored default was dropped.
 */
const fs = require('fs'), path = require('path');

const WORD = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/**
 * @param bio     { lever: value } as given on the command line (strings)
 * @param knobs   src/biome/knobs.js KNOBS
 * @param classic true when no named template is run (the open layout, or Random, which may land on it)
 * @param leaning the set of levers the lean draws (classicFeel.leaning())
 * @param old     { lever: [plain defaults of the published versions] }, null when the lobby has cleared them
 */
function defer(bio, knobs, classic, leaning, old = null) {
	const kept = {}, handed = [], rolls = [], stale = [];
	for (const [key, v] of Object.entries(bio)) {
		// before the lever is looked up: a slider that has gone since is stored all the same
		if (old && old[key] && old[key].some(d => Math.abs(d - parseFloat(v)) <= 1e-6 * Math.max(1, Math.abs(d)))) { stale.push(key); continue; }
		const knob = knobs.find(q => q.key === key && !q.cli);
		if (!knob) { kept[key] = v; continue; }
		const w = WORD(v), num = parseFloat(v);
		const leans = classic && leaning.has(key);
		const below = Number.isFinite(num) && Number.isFinite(Number(knob.min)) && num < Number(knob.min);
		const templateStop = Number.isFinite(num) && (knob.stops || []).some(([sv, label]) => /template/i.test(label) && Number(sv) === num);
		if (w === 'template' || below || (templateStop && (leans || key === 'waterContent'))) { handed.push(key); continue; }
		if (w === 'random') {
			if (leans) { handed.push(key); continue; }
			rolls.push(key);
		}
		kept[key] = v;
	}
	return { opt: kept, handed, rolls, stale };
}

/** The old defaults for a run: null when its options carry settingsVersion 2 or more, or the module has no list. VMAPGEN_OLD_DEFAULTS=0 takes every number as law. */
function oldDefaults(settingsVersion) {
	if (process.env.VMAPGEN_OLD_DEFAULTS === '0') return null;
	const f = path.join(path.dirname(require('../rmg/template').templateInfoFile()), 'old-defaults.json');
	if (!fs.existsSync(f)) return null;
	const j = JSON.parse(fs.readFileSync(f, 'utf8'));
	return Number(settingsVersion) >= j.settingsVersion ? null : j.params;
}

module.exports = { defer, oldDefaults };
