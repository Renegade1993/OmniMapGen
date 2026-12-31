/**
 * lendguard.js - whether the guards at a place are written as the creatures they are (S824).
 *
 * On a template map every guard is a creature of its zone, and one posted late takes that of the nearest guard. The free layout keeps the
 * level rule; there only a stack raised for a Pandora's box has a creature of its own (plan.js ensureBoxGuards), and it lent that to every
 * guard posted after it: 33 stacks of 25 water elementals on one map of three players (seed 649725916, 2026-12-27).
 */
'use strict';

/** writesCreatures(plan, c): the zone of tile c is a template's, with creatures of its own. */
const writesCreatures = (plan, c) => {
	const meta = plan.zoneMeta && plan.zone && plan.zoneMeta[plan.zone[c]];
	return !!(meta && meta.spec);
};

module.exports = { writesCreatures };
