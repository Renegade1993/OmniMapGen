'use strict';
/**
 * bodies.js - the character of a planned map: ONE original's numbers together (S752, 2026-12-25). Every single measure of ours lay in the middle of the originals', and a reader still named every square: our maps differ from each other half as much as the originals do
 * (middling.py, character.py: 0.48 to 0.60 of their spread between maps). So a map draws one row of characters.json and follows it in everything: how much scenery and of what, how its woods stand (woodshape.js), roads, grounds, rivers, what lies and stands on it.
 */
const TABLE = require('./characters.json');
// Open Country is the land type: an original with a sea of a tenth of its map and more is followed again when the coast is built (S779, the lead 2026-12-27; 10 of the 35)
const LAND = TABLE.water.map((v, n) => (v < 10 ? n : -1)).filter(n => n >= 0);
// S907 (the player, December 30th, 2026, Open Country for his friends): six originals wait, their maps were not good enough yet (a start shut off or with nothing to take, places nobody can reach, more broken rules than 0.3.41's maps). A seed of one of them follows another; every other seed keeps its own
const OUT = new Set(['The_Battle_of_Daeyan_s_Ford', 'Dwarven_Tunnels', 'The_Great_Race', 'War_of_the_Mighty', 'Unexpected_Inheritance', 'Shadow_Valleys']), KEPT = LAND.filter(n => !OUT.has(TABLE.names[n]));
/** One original's row by the seed alone, each number under its key, with its mix of scenery (mix), how its woods stand (shape) and which row it is. A field nobody could read on that map takes the table's middle. */
/** The grounds of an original as one of the eight ways it can lie: mirrored, turned. Two maps that follow the same one are no copies of each other, nor of it (the player, 2026-12-30: "be sure not to follow the scenario too closely"). */
function turned(at, way) { if (!at) return at; const n = Math.round(Math.sqrt(at.length)); let s = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const a = way & 1 ? n - 1 - x : x, b = way & 2 ? n - 1 - y : y; s += way & 4 ? at[a * n + b] : at[b * n + a]; } return s; }
function drawCharacter(seed) {
	let h = (Math.imul((Number(seed) || 1) ^ 0x7c4a3, 0x9e3779b1)) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; h = (h ^ (h >>> 16)) >>> 0;
	// (VMAPGEN_PLAN_NEXT: a plan failed, and this map is planned from the next original of the pool; generate-cli.js)
	const first = LAND[h % LAND.length], mine = OUT.has(TABLE.names[first]) ? KEPT[(h >>> 8) % KEPT.length] : first;
	return characterOf(parseInt(process.env.VMAPGEN_PLAN_NEXT, 10) ? KEPT[(KEPT.indexOf(mine) + parseInt(process.env.VMAPGEN_PLAN_NEXT, 10)) % KEPT.length] : mine, h);
}
/** The character of row n of the table, h: the seed's own dice for what it leaves open. */
function characterOf(n, h = 0) {
	const row = TABLE.rows[n], mid = j => { const l = TABLE.rows.map(r => r[j]).filter(v => v !== null).sort((a, b) => a - b); return l[l.length >> 1]; };
	return { ...Object.fromEntries(TABLE.keys.map((k, j) => [k, row[j] === null ? mid(j) : row[j]])), mix: TABLE.mixes[n], shape: TABLE.shapes[n], runs: TABLE.runs[n], apart: TABLE.apart[n], stubs: TABLE.stubs[n], row: n, of: TABLE.names[n], bareTowns: TABLE.bareTowns[n], wide: TABLE.wide[n], border: TABLE.border[n], water: TABLE.water[n], seam: TABLE.seam[n], passes: TABLE.passes[n], arms: TABLE.arms[n], watch: TABLE.watch[n], free: TABLE.free[n], levels: TABLE.levels[n], gate: TABLE.gate[n], roadKind: TABLE.roadKind[n], groundAt: turned(TABLE.groundAt[n], ((h >>> 5) + 3) & 7), families: TABLE.families[n], stackAt: TABLE.stackAt[n], draw: h };
}

module.exports = { drawCharacter, characterOf, OUT };
