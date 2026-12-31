/**
 * rulecheck-more.test.js - each rule of src/rulecheck/rules_more.js on a map drawn with its fault and on the same map without it (S781, the player, December 26th, 2026: "Why do we not have a universal flagging algorithm that triggers
 * whenever a map building rule is broken"). A rule that names nothing on a map known to be bad is no rule; one that names a sound map cries wolf. Every map is written as a file and read back.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { checkMap, RULES, NOT_ASKED } = require('../src/rulecheck'), { serializeVmap } = require('../src/exporter/vmapWriter'), { testTmp } = require('./_vcmi');

const N = 36, ALL = ['+++', '+-+', '+++'], SOUTH = ['---', '+-+', '+++'], ROAD = 'pc1-', RIVER = 'ri1-', T = (mask, visitableFrom = ALL, animation = 'none') => ({ animation, mask, visitableFrom });
/** Objects by a short name: [type, subtype, template, options]. */
const KIND = {
	town: ['town', 'castle', T(['VVVVVV', 'VVVVVV', 'VVVVVV', 'VVBBBV', 'VBBBBB', 'VBBABB'], SOUTH)], gold: ['mine', 'goldMine', T(['VBB', 'BAB'], SOUTH)], saw: ['mine', 'sawmill', T(['VBB', 'BAB'], SOUTH)], ore: ['mine', 'orePit', T(['VBB', 'BAB'], SOUTH)],
	mill: ['windmill', 'windmill', T(['BA'], SOUTH)], obelisk: ['obelisk', 'object', T(['A'])], mono: ['monolithTwoWay', 'monolith1', T(['VV', 'VA'], SOUTH)], gate: ['subterraneanGate', 'object', T(['VBAB'], SOUTH)], rock: ['rock', 'object', T(['B'], undefined)], wheel: ['waterWheel', 'waterWheel', T(['BBB', 'BBA'], SOUTH)],
	stack: ['monster', 'pikeman', T(['VA'])], wide: ['monster', 'champion', T(['VA'])], strong: ['monster', 'angel', T(['VA'])], chest: ['treasureChest', 'object', T(['A'])], relic: ['randomArtifactMajor', 'object', T(['A'])], prison: ['prison', 'prison', T(['VBA'], SOUTH), { experience: 90000 }], box: ['pandoraBox', 'object', T(['A']), { rewardable: { info: [{ reward: { heroExperience: 20000 } }] } }],
	delta: ['riverDelta', 'object', T(['VVV', 'VVV', 'VVV'], undefined)], reef: ['reef', 'object', T(['BB'], undefined)], tree: ['pineTrees', 'object', T(['B'], undefined, 'avlpntr1')], sign: ['schoolOfMagic', 'schoolOfMagic', T(['BA'], SOUTH)], tower: ['redwoodObservatory', 'redwoodObservatory', T(['A'])], home: ['creatureGeneratorCommon', 'guardhouse', T(['BA'], SOUTH)], golem: ['creatureGeneratorCommon', 'golemFactory', T(['BA'], SOUTH)],
	tent: ['keymasterTent', 'red', T(['A'])], bar: ['borderGuard', 'red', T(['A'])], hall: ['creatureGeneratorCommon', 'crystalCavern', T(['BA'], SOUTH)], buoy: ['buoy', 'object', T(['A'])],
};
const CREATURE = { pikeman: { level: 1, faction: 'castle' }, champion: { level: 6, faction: 'castle', doubleWide: true }, angel: { level: 7, faction: 'castle' } }, HOME = { guardhouse: { level: 1, faction: 'castle' }, golemFactory: { level: 3, faction: 'tower' }, crystalCavern: { level: 7, faction: 'neutral' } };
/** A line of one layer or ground: [x0, y0, x1, y1]. */
const run = (a, layer, t = {}) => { for (let y = a[1]; y <= a[3]; y++) for (let x = a[0]; x <= a[2]; x++) t[`${x},${y}`] = (t[`${x},${y}`] || '') + layer; return t; };
const box = (x0, y0, x1, y1) => { const o = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (x === x0 || x === x1 || y === y0 || y === y1) o.push(['rock', x, y]); return o; };
const HALF = Array.from({ length: N * N }, (_, i) => (i % N < 18 ? 0 : 1));
/** Checks one drawn map: o the objects [kind, x, y, level, more], up and down the tiles that are not grass, lands the land of each tile and their kinds, set the options, starts the players' towns. */
function broken(rule, { o = [], up = {}, down = null, lands = null, set = null, starts = [], ground = 'gr1_', low = 'gr1_', plan = null, soft = false }) {
	const level = (t, g) => Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => { const c = t[`${x},${y}`]; return c && /^(gr|wt|rc|sb|sn|lv)\d/.test(c) ? c : g + (c || ''); }));
	const objects = o.map(([k, x, y, l = 0, more = {}], i) => { const [type, subtype, template, options = {}] = KIND[k]; return { type, subtype, template, options, x, y, l, instanceName: `o${i}`, ...more }; }), players = Object.fromEntries(starts.map(([c, x, y, l = 0]) => [c, { mainTown: { x, y, l } }]));
	const file = path.join(testTmp(), `rulemore_${process.pid}_${Math.random().toString(36).slice(2)}.vmap`), tilesByLevel = { surface: level(up, ground), ...(down ? { underground: level(down, low) } : {}) };
	fs.writeFileSync(file, serializeVmap({ header: { players }, tilesByLevel, objects }));
	if (lands || set || plan) fs.writeFileSync(file + '.zones.json', JSON.stringify({ options: set || {}, plan, ...(lands ? { levels: [{ zone: lands.zone, templateTypes: lands.types }, ...(down ? [{ zone: lands.below || lands.zone, templateTypes: lands.types }] : [])] } : {}) }));
	try { const r = checkMap(file, { art: false, only: [rule], creature: id => CREATURE[String(id).replace(/^.*:/, '')] || null, dwelling: q => HOME[q.subtype] || null, levelOf: q => (HOME[q.subtype] || {}).level || null }), v = r.rules[rule]; assert.ok(v, `${rule} was not asked: ${JSON.stringify([...r.unjudged, ...r.apart])}`); return soft ? v.places : v.places - (v.soft || 0); } finally { for (const f of [file, file + '.zones.json']) fs.rmSync(f, { force: true }); }
}
const TWO = { zone: HALF, types: ['playerStart', 'treasure'] }, RED = [['red', 8, 10]], at = t => [['town', 10, 10], ...t], two = { lands: { zone: HALF, types: ['playerStart', 'playerStart'] }, starts: [['red', 8, 10], ['blue', 28, 10]] };
const many = (k, n) => Array.from({ length: n }, (_, i) => [k, 3 + 4 * (i % 8), 20 + 4 * ((i / 8) | 0)]);
const CAVE = run([5, 5, 30, 30], 'sb1_'), RK = { ground: 'gr1_', low: 'rc1_' };

/** Of each rule a map with its fault and one without. */
const CASES = {
	R4: [{ o: [['mill', 10, 10]], up: run([5, 10, 9, 10], ROAD) }, { o: [['mill', 10, 10]], up: run([10, 11, 20, 11], ROAD) }],
	R5: [{ o: [['mono', 10, 10]], up: run([5, 9, 15, 9], ROAD) }, { o: [['mono', 10, 10]], up: run([10, 10, 10, 20], ROAD) }],
	R6: [{ o: [['mono', 10, 10], ['mono', 30, 10]], up: run([10, 10, 10, 34], ROAD) }, { o: [['mono', 10, 10], ['mono', 30, 10]], up: run([10, 10, 10, 34], ROAD, run([30, 10, 30, 30], ROAD)) }],
	R8: [{ up: run([10, 10, 16, 10], ROAD, run([10, 16, 16, 16], ROAD, run([10, 11, 10, 15], ROAD, run([16, 11, 16, 15], ROAD)))) }, { o: [['mill', 13, 12], ['chest', 12, 14]], up: run([10, 10, 16, 10], ROAD, run([10, 16, 16, 16], ROAD, run([10, 11, 10, 15], ROAD, run([16, 11, 16, 15], ROAD)))) }],
	R9: [{ up: run([5, 10, 20, 10], ROAD, run([5, 13, 20, 13], ROAD)) }, { up: run([5, 10, 20, 10], ROAD, run([5, 16, 20, 16], ROAD)) }],
	R10: [{ up: run([5, 10, 23, 10], ROAD) }, { up: run([5, 10, 22, 10], ROAD) }],
	R13: [{ o: [['gold', 10, 10]], up: run([2, 13, 20, 13], ROAD) }, { o: [['gold', 10, 10]], up: run([2, 11, 20, 11], ROAD) }],
	R14: [{ o: [['town', 10, 10]], up: run([2, 20, 20, 20], ROAD) }, { o: [['town', 10, 10]], up: run([8, 11, 8, 25], ROAD) }],
	R15: [{ o: at(box(1, 1, 16, 20)), lands: TWO, starts: RED }, { o: at(box(1, 1, 16, 20).slice(1, -6)), lands: TWO, starts: RED }],
	R16: [{ set: { 'bio.roadNetwork': '0' }, up: { '4,4': ROAD } }, { set: { 'bio.roadNetwork': '0' } }],
	R23: [{ o: [['mill', 10, 10]], up: run([9, 0, 9, 35], RIVER) }, { o: [['mill', 10, 10]], up: run([12, 0, 12, 35], RIVER) }],
	R24: [{ o: [['wheel', 10, 10]] }, { o: [['wheel', 10, 10]], up: run([9, 10, 9, 35], RIVER) }],
	R25: [{ up: run([10, 0, 10, 19], RIVER, run([0, 20, 35, 35], 'wt1_')) }, { o: [['delta', 11, 21]], up: run([10, 0, 10, 19], RIVER, run([0, 20, 35, 35], 'wt1_')) }],
	R26: [{ set: { 'bio.waterContent': '1', 'bio.waterCoverage': '0.5' }, up: run([0, 0, 35, 5], 'wt1_') }, { set: { 'bio.waterContent': '1', 'bio.waterCoverage': '0.5' }, up: run([0, 0, 35, 17], 'wt1_') }],
	R28: [{ o: [['tree', 5, 5]], up: run([0, 0, 35, 17], 'wt1_') }, { o: [['tree', 5, 25], ['reef', 9, 9]], up: run([0, 0, 35, 17], 'wt1_') }],
	R29: [{ o: [['reef', 5, 18]], up: run([0, 0, 35, 17], 'wt1_') }, { o: [['reef', 5, 10]], up: run([0, 0, 35, 17], 'wt1_') }],
	R30: [{ o: [['buoy', 5, 5], ['buoy', 6, 5]], up: run([0, 0, 35, 17], 'wt1_') }, { o: [['buoy', 5, 5], ['buoy', 15, 5]], up: run([0, 0, 35, 17], 'wt1_') }],
	R31: [{ o: [['stack', 5, 5]], up: run([0, 0, 35, 17], 'wt1_') }, { o: [['stack', 5, 25]], up: run([0, 0, 35, 17], 'wt1_') }],
	R37: [{ up: run([0, 0, 35, 9], 'wt1_', run([10, 10, 11, 24], 'wt1_')) }, { up: run([0, 0, 35, 9], 'wt1_', run([10, 10, 11, 16], 'wt1_')) }],
	R38: [{ lands: { zone: HALF, types: ['treasure', 'treasure'] }, up: run([0, 0, 17, 35], 'wt1_') }, { lands: { zone: HALF, types: ['treasure', 'treasure'] } }],
	R39: [{ o: [['town', 10, 10], ['town', 30, 10]], up: run([14, 0, 20, 35], 'wt1_'), ...two }, { o: [['town', 10, 10], ['town', 30, 10]], ...two }],
	R42: [{ o: [['gold', 10, 10], ['stack', 9, 12], ['stack', 11, 12]] }, { o: [['gold', 10, 10], ['stack', 9, 11]] }],
	R43: [{ o: [['gold', 10, 10]] }, { o: [['gold', 10, 10], ['stack', 9, 11]] }],
	R44: [{ o: [['stack', 10, 10], ['stack', 11, 10]] }, { o: [['stack', 10, 10], ['stack', 13, 10]] }],
	R46: [{ o: many('stack', 32) }, { o: many('stack', 32).flatMap(([k, x, y]) => [[k, x, y], ['chest', x, y - 1], ['rock', x - 1, y - 2], ['rock', x, y - 2], ['rock', x + 1, y - 2]]) }],
	R47: [{ o: at([['stack', 26, 26], ...box(24, 24, 28, 28)]), starts: RED }, { o: at([['stack', 26, 26]]), starts: RED }],
	R48: [{ set: { 'bio.guardPortals': '0' }, o: [['mono', 10, 10], ['stack', 10, 11]] }, { set: { 'bio.guardPortals': '1' }, o: [['mono', 10, 10], ['stack', 10, 11]] }],
	R50: [{ o: [['wide', 17, 10]], up: run([17, 0, 17, 9], 'rc1_', run([17, 11, 17, 35], 'rc1_')) }, { o: [['stack', 17, 10]], up: run([17, 0, 17, 9], 'rc1_', run([17, 11, 17, 35], 'rc1_')) }],
	R52: [{ o: at([['box', 5, 25]]), lands: TWO, starts: RED }, { o: at([['box', 25, 25]]), lands: TWO, starts: RED }],
	R55: [{ o: at([['prison', 5, 25], ['stack', 5, 26]]), lands: TWO, starts: RED }, { o: at([['prison', 25, 25], ['stack', 25, 26]]), lands: TWO, starts: RED }],
	R56: [{ o: [['prison', 10, 10], ['prison', 15, 10]] }, { o: [['prison', 10, 10], ['prison', 20, 10]] }],
	R57: [{ o: at([['saw', 5, 25], ['ore', 12, 25], ...box(2, 22, 8, 28).filter(([, x, y]) => !(x === 5 && y === 28)), ['strong', 5, 28]]), lands: TWO, starts: RED }, { o: at([['saw', 5, 25], ['ore', 12, 25], ...box(2, 22, 8, 28).filter(([, x, y]) => !(x === 5 && y === 28)), ['stack', 5, 28]]), lands: TWO, starts: RED }],
	R59: [{ o: many('chest', 8).map(([k, x, y]) => [k, x % 17, y]), lands: TWO }, { o: [...many('chest', 8), ...many('chest', 8).map(([k, x, y]) => [k, x % 17, y + 8]), ...many('chest', 8).map(([k, x, y]) => [k, 19 + x % 16, y + 4])], lands: TWO }],
	R63: [{ o: at([['chest', 26, 26], ...box(24, 24, 28, 28)]), starts: RED }, { o: at([['chest', 26, 26]]), starts: RED }],
	R64: [{ o: at(box(22, 22, 32, 32)), starts: RED }, { o: at(box(22, 22, 25, 25)), starts: RED }],
	R65: [{ o: [['mono', 10, 0]] }, { o: [['mono', 10, 1]] }],
	R66: [{ o: [['saw', 10, 10], ['saw', 13, 12]] }, { o: [['saw', 10, 10], ['ore', 16, 10], ['saw', 26, 10]] }],
	R67: [{ set: {}, o: [['gold', 10, 10]] }, { set: {}, o: [['gold', 10, 10], ['gold', 30, 30]] }],
	R69: [{ o: [['hall', 10, 10]] }, { o: [['hall', 10, 10], ['stack', 10, 11]] }],
	R70: [{ o: at([['golem', 5, 25]]), lands: TWO, starts: RED }, { o: at([['home', 5, 25], ['golem', 25, 25]]), lands: TWO, starts: RED }],
	R72: [{ set: { template: "Coldshadow's Fantasy" } }, { set: { template: "Coldshadow's Fantasy" }, o: [['hall', 10, 10]] }],
	R73: [{ set: { template: "Coldshadow's Fantasy" }, o: [['hall', 3, 33]], up: run([0, 0, 35, 9], 'wt1_') }, { set: { template: "Coldshadow's Fantasy" }, o: [['hall', 18, 18]], up: run([0, 0, 35, 9], 'wt1_') }],
	R137: [{ o: [['town', 10, 10], ['town', 18, 10]], starts: [['red', 8, 10], ['blue', 16, 10]] }, { o: [['town', 10, 10], ['town', 32, 30]], starts: [['red', 8, 10], ['blue', 30, 30]] }],
	R76: [{ o: [['town', 10, 10], ['town', 30, 10], ['town', 30, 30]], ...two }, { o: [['town', 10, 10], ['town', 30, 10]], ...two }],
	R77: [{ set: {}, o: [['town', 10, 10], ['town', 18, 10]] }, { o: [['town', 10, 10], ['town', 32, 30]] }],
	R78: [{ set: { template: "Coldshadow's Fantasy" }, o: [['town', 10, 10], ['town', 30, 10]], ...two }, { set: { template: "Coldshadow's Fantasy" }, o: [['town', 10, 10], ['town', 30, 10], ['town', 10, 30], ['town', 30, 30]], ...two }],
	R79: [{ set: { template: 'Jebus Cross' }, o: at([]), lands: TWO, starts: RED }, { set: { template: 'Jebus Cross' }, o: at([['town', 10, 20], ['town', 10, 30]]), lands: TWO, starts: RED }],
	R80: [{ set: { template: 'Jebus Cross' }, o: at([]), lands: two.lands, starts: RED }, { set: { template: 'Jebus Cross' }, o: at([['town', 30, 20]]), lands: two.lands, starts: RED }],
	R82: [{ o: [['town', 10, 10]], up: run([6, 8, 11, 12], 'sn1_') }, { o: [['town', 10, 10]] }],
	R84: [{ ...two, o: [['town', 10, 10], ['town', 30, 10]], lands: { zone: Array.from({ length: N * N }, (_, i) => (i % N < 12 ? 0 : i % N < 24 && ((i / N) | 0) > 25 ? 2 : 1)), types: ['playerStart', 'playerStart', 'treasure'] }, up: run([12, 18, 12, 35], 'rc1_') }, { ...two, o: [['town', 10, 10], ['town', 30, 10]], lands: { zone: Array.from({ length: N * N }, (_, i) => (i % N < 12 ? 0 : i % N < 24 && ((i / N) | 0) > 25 ? 2 : 1)), types: ['playerStart', 'playerStart', 'treasure'] } }],
	R93: [{ set: { template: 'Jebus Cross' }, o: [['town', 10, 10, 1]], down: {}, starts: [['red', 8, 10, 1]] }, { set: { template: 'Jebus Cross' }, o: at([]), down: {}, starts: RED }],
	R94: [{ o: [['town', 10, 10], ['town', 10, 25]], lands: TWO, starts: [['red', 8, 10], ['blue', 8, 25]] }, { o: [['town', 10, 10], ['town', 30, 10]], ...two }],
	R95: [{ o: at([[6, 11], [10, 11], [6, 12], [7, 12], [8, 12], [9, 12], [10, 12]].map(([x, y]) => ['rock', x, y])), starts: RED }, { o: at([]), starts: RED }],
	R104: [{ set: {}, o: many('golem', 3) }, { set: {}, o: many('golem', 1) }],
	R105: [{ set: { template: 'Jebus Cross' }, o: [['tent', 10, 10]] }, { set: { template: 'Jebus Cross' } }],
	R106: [{ o: at([['bar', 25, 25]]), starts: RED }, { o: at([['bar', 25, 25], ['tent', 5, 25]]), starts: RED }],
	R107: [{ set: { 'bio.mirrorLevels': '1' }, down: { '5,5': 'sb1_' } }, { set: { 'bio.mirrorLevels': '1' }, down: {} }],
	R114: [{ set: { w: '72', h: '72' } }, { set: { w: '36', h: '36', underground: '0' } }],
	R116: [{ o: [['mono', 10, 10], ['mono', 15, 10]] }, { o: [['mono', 10, 10], ['mono', 30, 10]] }],
	R117: [{ o: [['gate', 10, 10], ['gate', 14, 10], ['gate', 10, 10, 1], ['gate', 14, 10, 1]], down: {} }, { o: [['gate', 10, 10], ['gate', 14, 10], ['gate', 10, 10, 1], ['gate', 14, 10, 1]], down: run([11, 0, 11, 35], 'rc1_') }],
	R118: [{ o: [['mono', 10, 10], ['gate', 13, 10]] }, { o: [['mono', 10, 10], ['gate', 20, 10]] }],
	R119: [{ ...RK, down: { ...CAVE, ...run([10, 31, 10, 34], 'sb1_') } }, { ...RK, down: { ...CAVE, ...run([10, 31, 11, 34], 'sb1_') } }],
	R121: [{ ...RK, down: Object.fromEntries(Object.entries(CAVE).filter(([k]) => k !== '15,15')) }, { ...RK, down: CAVE }],
	R122: [{ ...RK, o: [['tree', 3, 3, 1]], down: CAVE }, { ...RK, o: [['tree', 8, 8, 1]], down: CAVE }],
	R124: [{ o: [['mill', 10, 10], ['sign', 12, 10]] }, { o: [['mill', 10, 10], ['sign', 13, 10]] }],
	R128: [{ o: [4, 5, 6, 7, 8].map(x => ['tree', x, 10]) }, { o: [4, 6, 8, 10, 12].map(x => ['tree', x, 10]) }],
	R133: [{ set: { 'bio.specialMode': '0' }, o: [['chest', 9, 9, 0, { type: 'randomDwelling' }]] }, { set: { 'bio.specialMode': '0' } }],
	R136: [{ o: [['obelisk', 10, 10]], up: run([5, 10, 15, 10], ROAD) }, { o: [['obelisk', 10, 10]], up: run([5, 10, 10, 10], ROAD) }],
	// two starts joined by a road, and the same with two tiles of the road out of the middle
	R139: [{ plan: { of: 'Shadow_Valleys' }, o: [['town', 10, 10], ['town', 30, 10]], starts: [['red', 8, 10], ['blue', 28, 10]], up: run([8, 11, 17, 11], ROAD, run([20, 11, 28, 11], ROAD)) }, { plan: { of: 'Shadow_Valleys' }, o: [['town', 10, 10], ['town', 30, 10]], starts: [['red', 8, 10], ['blue', 28, 10]], up: run([8, 11, 28, 11], ROAD) }],
	// two starts with a wall of rock between them and one gap in it: open, then with a stack in the gap
	R140: [{ o: [['town', 10, 10], ['town', 30, 10], ...Array.from({ length: N }, (_, y) => ['rock', 19, y]).filter(([, , y]) => y !== 18)], starts: [['red', 8, 10], ['blue', 28, 10]] }, { o: [['town', 10, 10], ['town', 30, 10], ['stack', 19, 18], ...Array.from({ length: N }, (_, y) => ['rock', 19, y]).filter(([, , y]) => y !== 18)], starts: [['red', 8, 10], ['blue', 28, 10]] }],
	// the same wall and gap: a level 1 stack in the gap, then a level 7 one
	R141: [{ o: [['town', 10, 10], ['town', 30, 10], ['stack', 19, 18], ...Array.from({ length: N }, (_, y) => ['rock', 19, y]).filter(([, , y]) => y !== 18)], starts: [['red', 8, 10], ['blue', 28, 10]] }, { o: [['town', 10, 10], ['town', 30, 10], ['strong', 19, 18], ...Array.from({ length: N }, (_, y) => ['rock', 19, y]).filter(([, , y]) => y !== 18)], starts: [['red', 8, 10], ['blue', 28, 10]] }],
	// a strip of snow through the grass: two borders, bare and then lined with rock
	R138: [{ set: {}, up: run([12, 0, 23, 35], 'sn1_') }, { set: {}, up: run([12, 0, 23, 35], 'sn1_'), o: Array.from({ length: N }, (_, y) => [['rock', 11, y], ['rock', 24, y]]).flat() }],
};
/** Rules that read pictures or the tables of the game's own art: shown on real maps (the lane log, S781), or by the tests of the readers they call. */
const ELSEWHERE = new Set(['R53', 'R54', 'R68', 'R83', 'R123', 'R130', 'R132']), FIRST = new Set(['R1', 'R2', 'R3', 'R17', 'R19', 'R20', 'R21', 'R22', 'R40', 'R41', 'R62']);

for (const [r, [bad, good]] of Object.entries(CASES)) test(`${r}: ${RULES.find(q => q.r === r).say}`, () => {
	assert.ok(broken(r, bad) > 0, 'the fault is named'); assert.strictEqual(broken(r, good), 0, 'the sound map is left alone');
});

test('R138 leaves out a guarded road crossing and still counts one with no stack (S824, the lead, December 30th)', () => {
	// the snow strip again, both borders lined with rock but where a road crosses them
	const road = run([0, 18, 35, 18], ROAD, run([12, 0, 23, 35], 'sn1_')), lined = Array.from({ length: N }, (_, y) => y).filter(y => y !== 18).flatMap(y => [['rock', 11, y], ['rock', 24, y]]);
	assert.ok(broken('R138', { set: {}, up: road, o: lined }) > 0, 'an unguarded crossing counts');
	assert.strictEqual(broken('R138', { set: {}, up: road, o: [...lined, ['stack', 11, 18], ['stack', 24, 18]] }), 0, 'a guarded one does not');
	assert.ok(broken('R138', { set: {}, up: road, o: [...lined, ['stack', 11, 18]] }) > 0, 'the other one still does');
});

test('R50 sees a way that bends or runs aslant too', () => {
	const wall = (f) => { const t = {}; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (f(x, y)) t[`${x},${y}`] = 'rc1_'; return t; }; assert.strictEqual(broken('R50', { o: [['wide', 17, 17]], up: wall((x, y) => (y < 17 && x > 16) || (y > 17 && x < 18) || (y === 17 && x !== 17)) }), 1); assert.strictEqual(broken('R50', { o: [['wide', 17, 17]], up: wall((x, y) => (y < 17 && x > 17) || (y > 17 && x < 17)) }), 0, 'a wide bend');
});

test('named only, never red: sight buildings ("should generally be"), gates twelve tiles apart, mines eight apart, a wagon beside a house, a stack with loot near it', () => {
	const both = (rule, m) => [broken(rule, m), broken(rule, { ...m, soft: true })];
	assert.deepStrictEqual(both('R132', { o: [['tower', 5, 5], ['tower', 15, 5]] }), [0, 1]); assert.deepStrictEqual(both('R117', { o: [['gate', 10, 10], ['gate', 20, 10], ['gate', 10, 10, 1], ['gate', 20, 10, 1]], down: {} }), [0, 1]); assert.deepStrictEqual(both('R66', { o: [['saw', 10, 10], ['saw', 17, 10]] }), [0, 1]);
	assert.deepStrictEqual(both('R124', { o: [['mill', 10, 10], ['chest', 11, 10, 0, { type: 'wagon' }]] }), [0, 1]); assert.deepStrictEqual(both('R46', { o: [['stack', 15, 15], ['chest', 17, 15]] }), [0, 1]); assert.deepStrictEqual(both('R46', { o: [['stack', 15, 15]] }), [1, 1]);
});

test('R140 names, and does not turn red, a way the player asked for by switching the guards off (S358); a portal setting excuses only a way through a portal', () => {
	const open = CASES.R140[0];
	assert.deepStrictEqual([broken('R140', { ...open, set: { 'bio.guardBottlenecks': '0' } }), broken('R140', { ...open, set: { 'bio.guardBottlenecks': '0' }, soft: true })], [0, 1]);
	assert.strictEqual(broken('R140', { ...open, set: { 'bio.guardPortals': '0' } }), 1, 'a way on foot is not excused by the portals');
});

test('R141 holds a map to its reference\'s weakest way: below the lowest of VCMI\'s maps is red, and a reference with a level 1 way of its own keeps that bar', () => {
	const [weak] = CASES.R141;
	const at = (set, plan) => ({ ...weak, ...(plan ? { plan } : {}), ...(set ? { set } : {}) });
	assert.strictEqual(broken('R141', at({ template: 'Headquarters' })), 1, 'a few pikemen against Headquarters');
	assert.strictEqual(broken('R141', at(null, { of: 'For_Sale' })), 0, 'For Sale has level 1 ways of its own and a low worth');
});

test('R141 counts the way whose hardest stack is easiest, and only names it where the player turned monsters down (S358)', () => {
	const [weak, strong] = CASES.R141, two = { ...strong, o: strong.o.filter(([k, x, y]) => !(k === 'rock' && x === 19 && y === 4)).concat([['stack', 19, 4]]) };
	assert.strictEqual(broken('R141', two), 1, 'a second, weak gap beside the strong one is the way counted');
	assert.deepStrictEqual([broken('R141', { ...weak, set: { 'bio.monsterStrength': '-1' } }), broken('R141', { ...weak, set: { 'bio.monsterStrength': '-1' }, soft: true })], [0, 1]);
});

test('R14 as the lead ruled: a start always, a road that stops short of a gate, any town where the road plan is ours; on a planned map a town without a road is named up to the originals\' share', () => {
	const far = run([2, 30, 34, 30], ROAD), T = [['town', 10, 10], ['town', 30, 10], ['town', 30, 22], ['town', 10, 22]], ok = run([8, 11, 8, 30], ROAD, run([28, 11, 28, 30], ROAD, run([2, 30, 34, 30], ROAD)));
	assert.strictEqual(broken('R14', { o: T.slice(0, 1), up: far, starts: RED, plan: {} }), 1, 'a start, planned or not'); assert.strictEqual(broken('R14', { o: T, up: far }), 4);
	assert.strictEqual(broken('R14', { o: T.slice(0, 1), up: run([8, 13, 8, 30], ROAD), plan: {} }), 1, 'the road stops three steps from the gate');
	assert.strictEqual(broken('R14', { o: T.slice(0, 2).concat([['town', 34, 10], ['town', 16, 10]]), up: ok, plan: {} }), 2, 'half of them, the originals 29 percent'); assert.strictEqual(broken('R14', { o: [...T, ['town', 18, 10]], up: run([28, 11, 28, 30], ROAD, run([8, 11, 8, 30], ROAD, run([2, 30, 34, 30], ROAD))), plan: {} }), 0, 'one of five');
	const isle = { zone: HALF, types: ['playerStart', 'treasure'] }; assert.strictEqual(broken('R14', { o: at([...box(1, 1, 16, 20), ['mono', 5, 17], ['mono', 30, 17]]), up: far, lands: isle, starts: RED, plan: {} }), 0, 'its only way out is a portal');
});

test('a border guard is a door once its tent can be reached: what lies behind it is no land out of reach', () => {
	const shut = box(24, 24, 28, 28).filter(([, x, y]) => !(x === 26 && y === 28)), room = tent => ({ o: at([['chest', 26, 26], ['bar', 26, 28], ...shut, ...(tent ? [['tent', 5, 25]] : [])]), starts: RED }); assert.strictEqual(broken('R63', room(true)), 0); assert.strictEqual(broken('R63', room(false)), 1, 'the chest: no tent on the map');
});

test('R55: a prison walled in behind loot with the stack at the way in is guarded; not where a way stays open, where the loot before it lies free, or where nobody comes to it', () => {
	const NOOK = [...box(23, 23, 27, 27), ...[[24, 24], [25, 24], [26, 24], [26, 25], [24, 26], [26, 26]].map(([x, y]) => ['rock', x, y])], but = (...gone) => NOOK.filter(([, x, y]) => !gone.some(([a, b]) => a === x && b === y)), go = (walls, stack) => broken('R55', { o: at([['prison', 25, 25], ['chest', 25, 26], ...walls, ...(stack ? [['stack', ...stack]] : [])]), lands: TWO, starts: RED });
	assert.strictEqual(go(but([25, 27]), [25, 28]), 0, 'the stack stands at the way in, three tiles off'); assert.strictEqual(go(but([25, 27], [26, 25], [27, 25]), [25, 28]), 1, 'a second way in lies open');
	assert.strictEqual(go(but([25, 27]), [25, 31]), 1, 'the chest before it is taken without a fight'); assert.strictEqual(go(NOOK, [25, 30]), 1, 'shut in on every side is no guard');
});

test('a rule nobody could judge is never kept: the command ends with 3 and says so', () => {
	const { spawnSync } = require('child_process'), f = path.join(testTmp(), `rulemore_blind_${process.pid}.vmap`), level = Array.from({ length: N }, () => Array(N).fill('gr1_')); fs.writeFileSync(f, serializeVmap({ header: { players: {} }, tilesByLevel: { surface: level }, objects: [] }));
	try { const r = spawnSync(process.execPath, [path.join(__dirname, '../tools/rulecheck/rulecheck.js'), '--only', 'R59,R3', f], { encoding: 'utf8', windowsHide: true }); assert.strictEqual(r.status, 3, r.stdout); assert.match(r.stdout, /NOT JUDGED 1 rule\(s\), so not known to be kept: R59/); } finally { fs.rmSync(f, { force: true }); }
});

test('every rule of the list has a check with a map that breaks it, or a word on why one map cannot answer it', () => {
	for (let k = 1; k <= 137; k++) { const r = 'R' + k, asked = RULES.some(q => q.r === r); assert.ok(asked !== !!NOT_ASKED[r], `${r} is either asked or told apart`); if (asked) assert.ok(CASES[r] || ELSEWHERE.has(r) || FIRST.has(r), `${r} has no map that breaks it`); }
});
