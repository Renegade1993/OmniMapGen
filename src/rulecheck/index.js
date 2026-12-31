'use strict';
/**
 * rulecheck - the one check of Kaylan's map rules on a finished map (S781). checkMap(file or model) returns { map, template, rules: { R1: { places, of, share, bar, broken } }, places: [{ r, l, x, y, what }], unjudged, ms }.
 * The generator runs it on every map it has written (generate.js: a line in the log for each broken rule, all of it in the sidecar), and the map stays as it is; tools/rulecheck/rulecheck.js is the command. The rules: rules.js.
 */
const sight = require('./sight');
const { RULES, NOT_ASKED, rivers, riverEnds } = require('./rules');
/** Of each share rule the share on VCMI's own maps, by template: { R40: { "Coldshadow's Fantasy": { share, maps } } }, written by tools/rulecheck/rulecheck.js --bars. */
const BARS = require('./bars.json');

/** The template a map was made by: from its sidecar, ours or the engine's; a map of ours with none named is Classic's. */
const templateOf = M => (M.zones && (M.zones.template || (M.zones.options && (M.zones.options.template || 'Classic')))) || null;

function checkMap(map, { only = null, roots = null, art = true, template = null, levelOf = null, creature = null, dwelling = null, names = undefined, measure = false } = {}) {
	const t0 = process.hrtime.bigint(), M = typeof map === 'string' ? sight.load(map) : map, res = { map: M.file, template: template || templateOf(M), rules: {}, places: [], unjudged: [], apart: [], ms: 0 };
	if (levelOf) M.levelOf = levelOf; if (creature) M.creature = creature; if (dwelling) M.dwelling = dwelling; if (names !== undefined) M.names = names; const tools = { roots, rivers, riverEnds };
	for (const rule of RULES) {
		if (only && !only.includes(rule.r)) continue; if (rule.art && !art) { res.unjudged.push({ r: rule.r, why: 'pictures not read in this run' }); continue; }
		const mine = []; let back;
		// a rule that fails on a map is not judged; the map is made all the same
		try { back = rule.check(M, (l, x, y, what, soft = false) => mine.push({ r: rule.r, l, x, y, what, ...(soft ? { soft: true } : {}) }), tools); } catch (e) { back = `the check failed: ${e.message}`; }
		if (typeof back === 'string') { res.unjudged.push({ r: rule.r, why: back }); continue; }
		if (back && back.na) { res.apart.push({ r: rule.r, why: back.na }); continue; }   // it does not concern this map
		// a place named softly (Kaylan's words leave room there) is written down and turns nothing red
		const hard = mine.filter(p => !p.soft), soft = mine.filter(p => p.soft), q = res.rules[rule.r] = { places: mine.length, broken: hard.length > 0, ...(soft.length ? { soft: soft.length } : {}), ...(back && back.of !== undefined ? { of: back.of } : {}) };
		if (rule.kind === 'share') {
			// a rule may count its own share (back.open; its places are then what to look at, not what was counted) and bring its own bar (back.bar: the figure of the original a planned map follows)
			const fixed = rule.bar !== undefined, b = back.bar !== undefined ? back.bar : fixed ? rule.bar : ((BARS[rule.r] || {})[res.template] || { share: null }).share, n = back.open !== undefined ? back.open : mine.length;
			if (back.open !== undefined) q.open = n; if (back.bar !== undefined) q.own = true;q.share = back.of ? n / back.of : 0; q.bar = b; q.broken = b !== null && (fixed ? q.share >= b : q.share > b);
			// a share with nothing to hold it against is no answer
			if (b === null && n && !measure) {delete res.rules[rule.r]; res.unjudged.push({ r: rule.r, why: `${n} of ${back.of}, and VCMI's own share is not measured for ${res.template || 'this template'}` }); continue; }
		}
		res.places.push(...hard, ...soft);
	}
	res.ms = Math.round(Number(process.hrtime.bigint() - t0) / 1e6); return res;
}

/** One line for each rule with a place named: broken, or named only (a share within its bar, or places the rule leaves room for); then one line for the rules nobody could answer, which are not kept. */
function linesOf(res, places = 6) {
	const pc = n => (100 * n).toFixed(1) + '%', L = RULES.filter(q => res.rules[q.r] && res.rules[q.r].places).map(q => {
		const v = res.rules[q.r], P = res.places.filter(p => p.r === q.r), against = q.kind !== 'share' ? (v.of ? ` of ${v.of}` : '') : ` of ${v.of}, ${pc(v.share)}, ${q.bar !== undefined ? 'red from' : v.own ? 'its original' : res.template === 'Classic' ? 'the originals' : 'VCMI\'s own'} ${v.bar === null ? 'not measured' : pc(v.bar)}`;
		return `${v.broken ? 'BROKEN' : 'named '} ${q.r} (${q.s}) ${q.say}: ${v.open !== undefined ? v.open : P.length}${against}${v.soft && v.broken ?`, ${v.soft} of them named only` : ''}: ${P.slice(0, places).map(p => `L${p.l} (${p.x},${p.y}) ${p.what}`).join('; ')}${P.length > places ? `; ${P.length - places} more` : ''}`;
	});
	if (res.unjudged.length) L.push(`NOT JUDGED ${res.unjudged.length} rule(s), so not known to be kept: ${res.unjudged.map(u => `${u.r} (${u.why})`).join('; ')}`);
	return L;
}

module.exports = { checkMap, linesOf, RULES, NOT_ASKED, BARS };
