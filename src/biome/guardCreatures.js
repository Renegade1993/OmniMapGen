/**
 * guardCreatures.js - guards as the creatures they are.
 *
 * Every guard the planner posts is a randomMonsterLevelN placeholder, which
 * the engine turns into any creature of that level when the game starts
 * (GameRandomizer::rollCreature). Two passes turn placeholders into concrete
 * creatures, as the engine's own generator writes them
 * ({type "monster", subtype "<unscoped creature id>", template, options}):
 *
 *   concretizeGuards: a template-mode guard becomes the creature the
 *     engine's rule picked for it (content.js engineGuard, a copy of
 *     ObjectManager::chooseGuard), from the creatures the zone allows
 *     (allowedMonsters / bannedMonsters). The engine writes that creature;
 *     a placeholder would let any creature of the level stand there instead.
 *     The default since 2026-09-26 (VMAPGEN_CONCRETE_GUARDS=0 turns it off).
 *
 *   applyGuardTheme (--guardtheme <name>, guardThemes.json): a share of the
 *     guards become creatures of one family, every creature whose identifier
 *     contains one of the theme's terms, so a mod that adds a golem joins the
 *     golem theme without an edit here. A themed guard is at the
 *     placeholder's level, or one level either side, and stands for the
 *     strength the placeholder did; with no family member that close, the
 *     guard stays as it was.
 *
 * Each concrete creature carries the template the engine itself writes for
 * it (graphics.map and mapMask over the monster base, else the H3 template
 * OBJECTS.TXT gives its index; 368 of 368 corpus kinds reproduced), so the
 * sprite and the blocked tiles are the ones the game expects. A monster
 * blocks one tile, the one a hero attacks it on, and the planner checked
 * that tile. HotA's creatures (and the core ones HotA restyles) draw a
 * three-wide sprite over it, mask ["VVV","VAV"], so that tile is one left of
 * the anchor; the anchor moves right by one to keep it where it was. A
 * creature whose template blocks more than that one tile is not used, so no
 * pass can change the layout the planner checked.
 */
'use strict';

const THEMES = require('./guardThemes.json');
const CORE_VALUES = require('./creature_values.json');
const CORE_WIDE = new Set(require('./creature_wide.json').names);
const { OBJECT_TEMPLATES } = require('../stitch/zones');
const { blockingCells, visitableCells } = require('./content');

const PLACEHOLDER = /^randomMonsterLevel([1-7])$/;
const PLACEHOLDER_TPL = OBJECT_TEMPLATES.randomMonster;
// the monster type's base template (config/objects/moddables.json), which a
// creature's graphics.map and mapMask are laid over
const MONSTER_BASE = { mask: ['VV', 'VA'], visitableFrom: ['+++', '+-+', '+++'] };

const themeNames = () => Object.keys(THEMES).filter(k => !k.startsWith('_'));

const PLACEHOLDER_FROM = JSON.stringify(PLACEHOLDER_TPL.visitableFrom);

/**
 * How far right and down a template's anchor has to sit from the
 * placeholder's for the two to block and open the same single tile and be
 * approached from the same sides: {dx, dy}, or null when no move does it.
 * Read with the planner's own mask readers (content.js).
 */
function footprintShift(tpl) {
	if (!tpl || !Array.isArray(tpl.mask) || !tpl.mask.length) return null;
	if (JSON.stringify(tpl.visitableFrom) !== PLACEHOLDER_FROM) return null;
	const blocks = blockingCells(tpl, 0, 0), visits = visitableCells(tpl, 0, 0);
	if (blocks.length !== 1 || visits.length !== 1) return null;
	const [[bx, by]] = blocks, [[vx, vy]] = visits;
	if (bx !== vx || by !== vy) return null;
	return { dx: -bx || 0, dy: -by || 0 };
}

// the placeholder's own tile has to be where the planner put it
const PLACEHOLDER_SHIFT = footprintShift(PLACEHOLDER_TPL);
if (!PLACEHOLDER_SHIFT || PLACEHOLDER_SHIFT.dx || PLACEHOLDER_SHIFT.dy)
	throw new Error('guardCreatures: the monster placeholder no longer blocks just its anchor');

/**
 * Every creature a guard could be, keyed the way engineGuard names them: a
 * core creature by its bare id ("pikeman"), a mod's by its scoped one.
 *
 * useMods false: core alone, as the game's own data describes it
 * (creature_values.json from CRTRAITS.TXT, H3 templates), whatever the active
 * mods do to those creatures, because the map declares no mod to draw them
 * from.
 *
 * useMods true: core and every active mod, as the asset index merged them, a
 * mod's restyle of a core creature included; what a core entry leaves out
 * (its AI value, its stack range) comes from CRTRAITS, as in the engine.
 */
function creatureRegistry(creatures, useMods) {
	const reg = new Map();
	if (!useMods || !creatures || !creatures.size) {
		for (const [name, c] of Object.entries(CORE_VALUES))
			reg.set(name, { id: name, name, scope: 'core', level: c.level, aiValue: c.aiValue,
				advMin: c.advMin, advMax: c.advMax, faction: c.faction, special: !!c.special,
				index: c.index, doubleWide: CORE_WIDE.has(name) });
		return reg;
	}
	const either = (v, old) => (v !== undefined ? v : old);
	for (const [key, c] of creatures) {
		const name = key.slice(key.lastIndexOf(':') + 1);
		const scope = c.scope || key.slice(0, key.lastIndexOf(':'));
		const core = scope === 'core' ? CORE_VALUES[name] || {} : {};
		const id = scope === 'core' ? name : key;
		reg.set(id, { id, name, scope,
			level: either(c.level, core.level),
			aiValue: c.aiValue || core.aiValue || 0,
			advMin: either(c.advMin, core.advMin), advMax: either(c.advMax, core.advMax),
			faction: either(c.faction, core.faction),
			special: !!either(c.special, core.special), noRandom: !!c.noRandom,
			index: either(c.index, core.index),
				doubleWide: c.doubleWide !== undefined ? !!c.doubleWide : (scope === 'core' && CORE_WIDE.has(name)),
			map: c.map, mapMask: c.mapMask, mapScope: c.mapScope });
	}
	return reg;
}

/**
 * engineGuard's pool: the creatures ObjectManager::chooseGuard considers (not
 * special, with an AI value), with a level to fall back on.
 */
function guardPool(registry) {
	const out = [];
	for (const c of registry.values())
		if (!c.special && c.aiValue > 0 && c.level >= 1)
			out.push({ id: c.id, level: c.level, aiValue: c.aiValue,
				advMin: c.advMin || 0, advMax: c.advMax || 0, faction: c.faction });
	return out;
}

/**
 * How the map writes a creature: {tpl, shift, mods}, or null when it cannot.
 *
 * A map names a monster by its unscoped identifier, and the engine resolves
 * that in the map scope ("game": every active mod plus core, ModScope.h) only
 * when exactly one creature has the name (CIdentifierStorage::
 * getIdentifierImpl), so a name two creatures share would make the map
 * unloadable and is never written. mods are the ones the map has to declare:
 * the creature's own, and the one whose sprite its template names.
 */
function creatureLook(rec, { h3, useMods, holders }) {
	if (!rec) return null;
	if (!useMods && rec.scope !== 'core') return null;
	if (holders && holders.get(rec.name.toLowerCase()) > 1) return null;
	const tpl = useMods && rec.map
		? { animation: String(rec.map).replace(/\.def$/i, ''),
			mask: rec.mapMask || MONSTER_BASE.mask, visitableFrom: MONSTER_BASE.visitableFrom }
		: (rec.index !== undefined && h3 ? h3.get(rec.index) : undefined);
	const shift = footprintShift(tpl);
	if (!shift) return null;
	const mods = new Set();
	if (useMods) {
		if (rec.scope !== 'core') mods.add(rec.scope);
		if (rec.map && rec.mapScope && rec.mapScope !== 'core') mods.add(rec.mapScope);
	}
	return { tpl, shift, mods: [...mods] };
}

/** How many creatures of the registry go by each (lower-cased) bare name. */
function nameHolders(registry) {
	const holders = new Map();
	for (const c of registry.values()) {
		const n = c.name.toLowerCase();
		holders.set(n, (holders.get(n) || 0) + 1);
	}
	return holders;
}

/** Make the placeholder `o` the concrete creature `name` with look {tpl, shift}. */
function becomeCreature(o, name, look, amount) {
	const options = { ...(o.options || {}), character: (o.options && o.options.character) || 'hostile' };
	if (amount !== null && amount !== undefined) options.amount = amount;
	else delete options.amount;
	o.type = 'monster';
	o.subtype = name;
	o.x += look.shift.dx;
	o.y += look.shift.dy;
	o.instanceName = `monster_${o.x}_${o.y}_${o.l}`;
	o.template = { animation: look.tpl.animation, editorAnimation: '', mask: look.tpl.mask,
		visitableFrom: look.tpl.visitableFrom };
	o.options = options;
}

/** A moved anchor has to stay on the map, as every object's does. */
const anchorFits = (o, shift, W, H) => o.x + shift.dx < W && o.y + shift.dy < H;

/**
 * Whether a creature's wider picture would lie under a crater drawn after it. A HotA-styled creature (mask ["VVV","VAV"]) moves its anchor
 * one right of the placeholder's, so its picture reaches a column the planner never checked; a crater blocking a tile there and drawn
 * after the stack (a lower row, or the same row further right) covers it. Craters only: any object drawn after it over that column is
 * 455 of 906 three-wide stacks on four maps of the player's settings (mountains 69, dirt hills 36, banks 30, craters 28: .tmpopus-seeingi4\
 * covertally.js), a stack beside a mountain or a tree is what every map with HotA's creatures shows, and the player named the crater; MapGen Dev's
 * guard-blocked check counts craters for the same reason (0.1 a thousand stacks on the engine's maps, 0.2 to 0.4 on ours). the player, 2026-10-14, his 144x144 Coldshadow map seed 2042393645:
 * "enchanter got placed behind a crater (decorative blocker) again", the Enchanter (20,46) under the crater (21,46), which blocks (20,46).
 * Built once from the objects; test(o, look) for a placeholder o and a look {tpl, shift}. VMAPGEN_GUARD_CRATER=0 never refuses a look.
 */
const COVERS = /^crater$/;
function coverTest(objects) {
	const MON = /^(monster|randomMonster)/;
	const at = new Map();
	for (const q of objects) {
		if (!q.template || !Array.isArray(q.template.mask) || MON.test(q.type) || !COVERS.test(q.type)) continue;
		for (const [x, y] of blockingCells(q.template, q.x, q.y)) at.set(`${q.l || 0}:${x}:${y}`, q);
	}
	const picture = (tpl, ax, ay) => {
		const out = [], m = tpl.mask;
		for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++)
			if (/[VBA]/.test(m[i][j])) out.push([ax - (m[i].length - 1 - j), ay - (m.length - 1 - i)]);
		return out;
	};
	// a town's towers hide what stands north of them: the placer asked it of the random-monster stand-in, and the creature written in its place is a tile or two wider (5 percent behind the town as the stand-in, 68 as a gold golem; R83)
	const pics = require('./pictures'), roots = pics.spriteRoots(), towns = roots.length ? objects.filter(q => /^(town|randomTown)$/.test(q.type) && q.template).map(q => ({ q, cov: null })) : [];
	const townOver = (o, look, ax, ay) => {
		const by = towns.filter(({ q }) => (q.l || 0) === (o.l || 0) && q.y > ay && q.y - ay <= 9 && Math.abs(q.x - ax) <= 12); if (!by.length) return false;
		const s = pics.spriteOf(look.tpl.animation, roots) || pics.spriteOfInZip(look.tpl.animation, roots); if (!s) return false;
		let own = 0, hid = 0; for (const t of by) if (!t.cov) { const a = t.q.type === 'town' && (pics.spriteOf(t.q.template.animation, roots) || pics.spriteOfInZip(t.q.template.animation, roots)); t.cov = (a ? pics.coverage(t.q.x, t.q.y, a) : require('./declip').townCover(pics, t.q.x, t.q.y, roots)) || new Map(); }
		for (const [c, rows] of pics.coverage(ax, ay, s)) for (let i = 0; i < 32; i++) { own += pics.pop(rows[i]); let u = 0; for (const t of by) { const r = t.cov.get(c); if (r) u |= r[i]; } hid += pics.pop((rows[i] & u) >>> 0); }
		return own > 0 && hid >= own / 4;
	};
	return (o, look) => {
		if (look && towns.length && townOver(o, look, o.x + look.shift.dx, o.y + look.shift.dy)) return true;
		if (process.env.VMAPGEN_GUARD_CRATER === '0' || !look || (!look.shift.dx && !look.shift.dy)) return false;
		const l = o.l || 0, ax = o.x + look.shift.dx, ay = o.y + look.shift.dy;
		const was = new Set(picture(PLACEHOLDER_TPL, o.x, o.y).map(c => c.join()));
		for (const [x, y] of picture(look.tpl, ax, ay)) {
			if (was.has(`${x},${y}`)) continue;
			const q = at.get(`${l}:${x}:${y}`);
			if (q && (q.y > ay || (q.y === ay && q.x > ax))) return true;
		}
		return false;
	};
}

/**
 * Where a creature's FIGURE stands against the tile it blocks (the player, 2026-11-02, "SEVERE FAILURE": a Diamond Golem drawn in the water beside a
 * monolith on snow, seed 1320854187, the golem blocking (59,72) on land). The client draws a creature's picture with its bottom right on the
 * anchor tile and the creature blocks the mask's 'A' tile; for most HotA-styled creatures (mask ["VVV","VAV"]) the picture's feet land on the
 * 'A' tile, but a narrow sprite (a 64 or 32 wide one, e.g. RFGCA-L5U 64x48) puts them one tile east or west of it. Counted on the player's 48 maps
 * (13,722 stacks): -1 for 281, 0 for 11,074, +1 for 294; the blocked tile never stands on water, the figure did 16 times, on rock 16, and on
 * another object's blocked tile 289. Neither the mask (it is what the game writes: 368 of 368 corpus kinds) nor the shift (it keeps the blocked
 * tile where the planner checked it) is wrong, so a guard is written as a creature whose figure tile is land and free (this test), as the crater
 * test does for a picture under a crater.
 *
 * The figure test of a run: figure = { legal(x, y, l, self), roots, offsetOf(look) (optional, the sprite reader's answer; tests give their
 * own) }. legal says whether a creature's feet may stand on tile (x, y) of level l: on the map, not water, not rock, not another object's
 * blocked tile (self is the stack itself). The offset of a look is read from its sprite the way pictures.js places it; a sprite the archives
 * and mods do not hold is not judged (counted in .unread). VMAPGEN_GUARD_FIGURE=0 never refuses a look.
 */
function figureTest(figure) {
	const off = !figure || typeof figure.legal !== 'function' || process.env.VMAPGEN_GUARD_FIGURE === '0';
	const memo = new Map();
	const t = { unread: 0, ok: null };
	const offsetOf = look => {
		const k = look.tpl && look.tpl.animation;
		if (memo.has(k)) return memo.get(k);
		let v = null;
		if (typeof figure.offsetOf === 'function') v = figure.offsetOf(look);
		else {
			const pics = require('./pictures'), rts = figure.roots || pics.spriteRoots();
			// a mod that ships its sprites in a content.zip (HotA's Bulwark, Pavilion, Preserve: 44 of 310 creatures a guard can be) is read there
			const s = pics.spriteOf(k, rts) || pics.spriteOfInZip(k, rts);
			if (!s) t.unread++;
			else {
				// the anchor stands at (100 + shift) when the 'A' tile is (100, 100); tiles are 32 px
				const f = pics.feetTile(s, 100 + look.shift.dx, 100 + look.shift.dy);
				if (f) v = { dx: f[0] - 100, dy: f[1] - 100 };
			}
		}
		memo.set(k, v);
		return v;
	};
	// o is a placeholder not yet written: its tile is the 'A' tile the creature will block
	// whether the look's figure was read (a sprite none of the archives, mods or zips hold is not): the swaps and rolls prefer a creature that was
	t.known = off ? () => true : look => !!look && offsetOf(look) !== null;
	t.ok = off ? () => true : (o, look) => {
		if (!look) return true;
		const v = offsetOf(look);
		if (!v || (!v.dx && !v.dy)) return true;
		// a figure more than one tile from the tile it blocks (Death Valley's Bone Hook and Flayer: a 64x81 figure in a 450x400 frame, 7 tiles west) is not
		// standing where a hero attacks it from: it fails by itself (the Opus Reviewer, 2026-11-06)
		if (Math.abs(v.dx) > 1 || Math.abs(v.dy) > 1) return false;
		return figure.legal(o.x + v.dx, o.y + v.dy, o.l || 0, o);
	};
	return t;
}

/**
 * Write each guard in `picked` (object -> creature id from engineGuard) as
 * that creature, in place, on a W x H map. A guard whose creature has no
 * writable template stays a placeholder of its level, as before. Returns
 * {placed, kept, mods, swapped, coveredLeft, figSwapped, figLeft}.
 */
function concretizeGuards(objects, picked, { registry, h3, useMods, W = Infinity, H = Infinity, poolAt = null, figure = null }) {
	const holders = nameHolders(registry);
	const looks = new Map();
	const lookOf = id => {
		if (!looks.has(id)) looks.set(id, creatureLook(registry.get(id), { h3, useMods, holders }));
		return looks.get(id);
	};
	const covered = coverTest(objects);
	const fig = figureTest(figure), figOk = fig.ok;
	const mods = new Set();
	let placed = 0, kept = 0, swapped = 0, coveredLeft = 0, figSwapped = 0, figLeft = 0, wideSwapped = 0, wideLeft = 0;
	for (const o of objects) {
		const id = picked.get(o);
		if (!id || !PLACEHOLDER.test(o.type)) continue;
		lookOf(id);
		let look = looks.get(id), rec = registry.get(id), amount = o.options && o.options.amount;
		if (!look || !anchorFits(o, look.shift, W, H)) { kept++; continue; }
		// a picture a crater drawn after it would cover, or a figure that would stand in the water, on rock or on another object's blocked tile:
		// another creature of its level whose picture is clear, of its faction where one is (HotA restyles a whole faction three wide, so mostly
		// another's), nearest in value, at the same strength
		const underCrater = covered(o, look), badFigure = !figOk(o, look);
		// S586 (the player, 2026-11-28: "no wide creature on a narrow one"): a doorway's guard on a way one tile wide is never a creature two hexes wide in battle:
		// another creature of its level, own faction first, nearest in value, at the same strength (its amount scaled by the values)
		const needNarrow = !!(o.doorway && figure && typeof figure.narrow === 'function' && figure.narrow(o)), wideBad = needNarrow && !!rec.doubleWide;
		if (underCrater || badFigure || wideBad) {
			// from the creatures the guard's zone allows when the caller says (poolAt: the zone's guard pool), else every creature
			const allowed = poolAt ? new Set(poolAt(o).map(c => c.id)) : null;
			const pool = [...registry.values()].filter(c => c !== rec && !c.special && !c.noRandom && c.level === rec.level && c.aiValue > 0 && (!allowed || allowed.has(c.id)) && !(needNarrow && c.doubleWide))
				.map(c => ({ c, look: lookOf(c.id) })).filter(a => a.look && anchorFits(o, a.look.shift, W, H));
			let alt = pool.filter(a => !covered(o, a.look) && figOk(o, a.look));
			// no look clear of both: a figure out of the water outranks a picture under a crater
			if (!alt.length && badFigure) alt = pool.filter(a => figOk(o, a.look));
			// a creature whose figure was read is judged; one that was not stays a last resort
			if (alt.some(a => fig.known(a.look))) alt = alt.filter(a => fig.known(a.look));
			// a stack that belongs to its building by kind (guardKin: the golems before a Golem Factory, S730) stays of that kind, whatever level the next one is
			if (o.guardKin) {
				const kin = [...registry.values()].filter(c => c !== rec && !c.special && c.aiValue > 0 && o.guardKin.test(c.name) && !(needNarrow && c.doubleWide)).map(c => ({ c, look: lookOf(c.id) }))
					.filter(a => a.look && anchorFits(o, a.look.shift, W, H) && fig.known(a.look) && !covered(o, a.look) && figOk(o, a.look));
				if (kin.length) alt = kin;
			}
			const own = alt.filter(a => a.c.faction === rec.faction);
			if (alt.length) {
				const a = (own.length ? own : alt).reduce((x, y) => (Math.abs(y.c.aiValue - rec.aiValue) < Math.abs(x.c.aiValue - rec.aiValue) ? y : x));
				if (amount && rec.aiValue > 0) amount = Math.max(1, Math.round(amount * rec.aiValue / a.c.aiValue));
				rec = a.c; look = a.look;
				if (wideBad && !badFigure && !underCrater) wideSwapped++; else if (badFigure) figSwapped++; else swapped++;
			} else if (wideBad && !badFigure && !underCrater) wideLeft++;
			else if (badFigure) figLeft++;
			else coveredLeft++;
		}
		becomeCreature(o, rec.name, look, amount);
		for (const m of look.mods) mods.add(m);
		placed++;
	}
	return { placed, kept, mods, swapped, coveredLeft, figSwapped, figLeft, wideSwapped, wideLeft, figUnread: fig.unread };
}

/**
 * The placeholders no rule picked a creature for (the free layout's guards,
 * and any a template zone's rule left), written as the creature the game
 * itself rolls for them when the map loads (CCreatureHandler::
 * pickRandomMonster: any creature of that level that is neither special nor
 * kept out of random rolls, each as likely), so the map holds concrete guards
 * as every corpus map does and declares the mods they come from. The stack
 * stays as placed. A level with no creature the map can draw keeps its
 * placeholders.
 */
function rollPlaceholders(objects, picked, { registry, h3, useMods, W = Infinity, H = Infinity, rng, figure = null }) {
	const holders = nameHolders(registry);
	const looks = new Map();
	const lookOf = id => {
		if (!looks.has(id)) looks.set(id, creatureLook(registry.get(id), { h3, useMods, holders }));
		return looks.get(id);
	};
	const covered = coverTest(objects);
	const fig = figureTest(figure), figOk = fig.ok;
	// per level, the creatures the roll can land on whose art the map can use
	const byLevel = new Map();
	for (const c of registry.values()) {
		if (c.special || c.noRandom || !(c.level >= 1 && c.level <= 7) || !lookOf(c.id)) continue;
		if (!byLevel.has(c.level)) byLevel.set(c.level, []);
		byLevel.get(c.level).push(c.id);
	}
	const mods = new Set();
	let placed = 0, kept = 0, figRestricted = 0, figLeft = 0, wideRestricted = 0, wideLeft = 0;
	for (const o of objects) {
		const m = PLACEHOLDER.exec(o.type);
		if (!m || (picked && picked.has(o))) continue;
		const fit = (byLevel.get(Number(m[1])) || []).filter(id => anchorFits(o, lookOf(id).shift, W, H));
		// the draw is the 0.3.30 one (a look a crater drawn after the stack would cover only when every look of the level is covered), and it stands unless its figure is
		// off free land (figureTest): then the same random number picks again among the creatures whose figure stands on free land, one whose figure was read first,
		// so a stack changes only where the rule demands it and the random stream is untouched
		const clear0 = fit.filter(id => !covered(o, lookOf(id)));
		const base = clear0.length ? clear0 : fit;
		if (!base.length) { kept++; continue; }
		const u = rng();
		let id = base[(u * base.length) | 0];
		if (!figOk(o, lookOf(id))) {
			const legal = fit.filter(c => figOk(o, lookOf(c)));
			let ids = legal.filter(c => !covered(o, lookOf(c)));
			if (!ids.length) ids = legal;
			if (ids.some(c => fig.known(lookOf(c)))) ids = ids.filter(c => fig.known(lookOf(c)));
			if (ids.length) { id = ids[(u * ids.length) | 0]; figRestricted++; } else figLeft++;
		}
		// S586 (the player, 2026-11-28: "no wide creature on a narrow one"): a doorway's guard on a way one tile wide is never two hexes wide in battle; the same
		// random number picks again among the other creatures of its level (the stream is untouched)
		if (o.doorway && figure && typeof figure.narrow === 'function' && registry.get(id).doubleWide && figure.narrow(o)) {
			const ok = fit.filter(c => !registry.get(c).doubleWide && figOk(o, lookOf(c)));
			const clear = ok.filter(c => !covered(o, lookOf(c)));
			const ids = clear.length ? clear : ok;
			if (ids.length) { id = ids[(u * ids.length) | 0]; wideRestricted++; } else wideLeft++;
		}
		const look = lookOf(id);
		becomeCreature(o, registry.get(id).name, look, o.options && o.options.amount);
		for (const mod of look.mods) mods.add(mod);
		placed++;
	}
	return { placed, kept, mods, figRestricted, figLeft, wideRestricted, wideLeft, figUnread: fig.unread };
}

/**
 * Another creature of a stack's level and strength, on the map as it stands at the end: swapper(objects, ctx) returns swap(o, x, y, good, { narrow }), which writes the first that good(template, anchorX, anchorY) takes, its own faction
 * first and then the nearest in value, at the same strength, and returns { mods } or null. x, y: the tile the stack stands on. A creature two hexes wide only for one that is; narrow: none that is.
 */
function swapper(objects, { registry, h3, useMods, W, H, poolAt = null, figure = null }) {
	const holders = nameHolders(registry), looks = new Map(), lookOf = c => { if (!looks.has(c.id)) looks.set(c.id, creatureLook(c, { h3, useMods, holders })); return looks.get(c.id); };
	const byName = new Map(); for (const c of registry.values()) byName.set(c.name, byName.has(c.name) ? null : c);
	const fig = figureTest(figure), covered = coverTest(objects), recOf = o => (o.type === 'monster' && byName.get(String(o.subtype).replace(/^.*:/, ''))) || null;
	const swap = (o, x, y, good = null, { narrow = false } = {}) => {
		const rec = recOf(o); if (!rec) return null; const at = { x, y, l: o.l || 0 }, allowed = poolAt ? new Set(poolAt(o).map(c => c.id)) : null;
		// a land that takes few kinds of creature (Headquarters) may have none of the level that will do: then one a level or two off, as many as make up its strength
		const rank = c => 8 * Math.abs(c.level - rec.level) + (covered(at, lookOf(c)) ? 4 : 0) + (fig.known(lookOf(c)) ? 0 : 2) + (c.faction === rec.faction ? 0 : 1);
		const pick = (off, anyLand) => [...registry.values()].filter(c => c !== rec && !(c.doubleWide && (narrow || !rec.doubleWide)) && !c.special && !c.noRandom && (c.level === rec.level || (off && Math.abs(c.level - rec.level) <= 2)) && c.aiValue > 0 && (anyLand || !allowed || allowed.has(c.id)))
			.filter(c => lookOf(c) && anchorFits(at, lookOf(c).shift, W, H) && fig.ok(at, lookOf(c))).sort((a, b) => rank(a) - rank(b) || Math.abs(a.aiValue - rec.aiValue) - Math.abs(b.aiValue - rec.aiValue)).find(c => !good || good(lookOf(c).tpl, x + lookOf(c).shift.dx, y + lookOf(c).shift.dy));
		// on a way one tile wide no wide creature stays (the player, December 31st 2026, S974): where its level has no narrow one, a level or two off serves, and then one of a kind the land does not list
		const n = o.options && o.options.amount, to = pick(!!n, false) || (narrow && (pick(true, false) || pick(true, true))); if (!to) return null;
		o.x = x; o.y = y; becomeCreature(o, to.name, lookOf(to), n && rec.aiValue > 0 ? Math.max(1, Math.round(n * rec.aiValue / to.aiValue)) : n); return { mods: lookOf(to).mods };
	};
	/** The stack `o`, whose creature is written by name, as a creature of another level: of its own faction where that has one, scale times what the game would put there (stacksown.js). null where the map can write none. */
	const toLevel = (o, level, scale, rng) => {
		const rec = recOf(o); if (!rec) return null; const [x, y] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y], at = { x, y, l: o.l || 0 }, allowed = poolAt ? new Set(poolAt(o).map(c => c.id)) : null;
		const pool = [...registry.values()].filter(c => !c.special && !c.noRandom && c.level === level && c.aiValue > 0 && !(c.doubleWide && !rec.doubleWide) && (!allowed || allowed.has(c.id))).filter(c => lookOf(c) && anchorFits(at, lookOf(c).shift, W, H) && !covered(at, lookOf(c)) && fig.ok(at, lookOf(c)));
		if (!pool.length) return null; const own = pool.filter(c => c.faction === rec.faction), l = own.length && rng() < 0.5 ? own : pool, to = l[(rng() * l.length) | 0], n = Math.max(1, Math.round(((to.advMin || 1) + (to.advMax || 1)) / 2 * scale)); o.x = x; o.y = y; becomeCreature(o, to.name, lookOf(to), n); return { mods: lookOf(to).mods };
	};
	return { swap, recOf, toLevel };
}

/**
 * the player's "no wide creature on a narrow one" (S586, his picture S578: "2-tile creature placed on 1-tile pathway") on the map as it stands at the end. The two picks above ask it of a doorway between two lands alone, and
 * the way inside a land, at a pile, a bank or a portal, was never asked: 26 stacks on 21 Classic maps (rulecheck R50, 2026-12-27). A stack two hexes wide in battle whose tile is a way one tile wide becomes another creature of its level: of its faction first, nearest in value, at the same strength. walk(l, x, y): whether a hero can stand there once stacks and pickups are gone.
 * Such a way, straight, bent or aslant (the Reviewer, the same day: 20 of 37 were no straight ones): the open tiles round the stack's fall into two groups or more that do not touch, and two of them lead to 30 tiles or more without it.
 * stand(o): the tile a stack stands on. Nothing else of the map changes, and no random number is drawn.
 */
function narrowWays(objects, { W, H, walk, stand, swapper: S }) {
	const open = (l, x, y) => x >= 0 && y >= 0 && x < W && y < H && walk(l, x, y), mods = new Set(); let swapped = 0, left = 0;
	const far = (l, x, y, own) => { const seen = new Set([y * W + x]), q = [[x, y]]; for (let k = 0; k < q.length && seen.size < 30; k++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = q[k][0] + dx, v = q[k][1] + dy, c = v * W + u; if (c !== own && open(l, u, v) && !seen.has(c)) { seen.add(c); q.push([u, v]); } } return seen.size >= 30; };
	for (const o of objects) {
		const rec = S.recOf(o); if (!rec || !rec.doubleWide) continue; const [x, y] = stand(o), l = o.l || 0, own = y * W + x;
		const ring = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([dx, dy]) => [x + dx, y + dy]).filter(([u, v]) => open(l, u, v)), groups = [];
		while (ring.length) { const g = [ring.pop()]; for (let k = 0; k < g.length; k++) for (let i = ring.length - 1; i >= 0; i--) if (Math.max(Math.abs(ring[i][0] - g[k][0]), Math.abs(ring[i][1] - g[k][1])) <= 1) g.push(...ring.splice(i, 1)); groups.push(g); }
		if (groups.length < 2 || groups.filter(g => far(l, ...g[0], own)).length < 2) continue;
		const r = S.swap(o, x, y, null, { narrow: true }); if (r) { swapped++; for (const m of r.mods) mods.add(m); } else left++;
	}
	return { swapped, left, mods };
}

/**
 * The strength a placeholder of each level stands for. The engine rolls any
 * creature of that level, so it is the mean over them, taken over core the
 * way engineGuard sizes its stacks: per creature (for a stack given an
 * amount) and per typical stack (for one the engine sizes itself, from the
 * creature's own adventure-map range).
 */
function levelStrengths() {
	const sum = new Map();
	for (const c of Object.values(CORE_VALUES)) {
		if (c.special || !(c.aiValue > 0) || !(c.level >= 1 && c.level <= 7)) continue;
		const s = sum.get(c.level) || { n: 0, ai: 0, stack: 0 };
		s.n++;
		s.ai += c.aiValue;
		s.stack += c.aiValue * (c.advMin + c.advMax) / 2;
		sum.set(c.level, s);
	}
	const out = new Map();
	for (const [level, s] of sum) out.set(level, { perCreature: s.ai / s.n, perStack: s.stack / s.n });
	return out;
}

/**
 * The creatures a theme can place: the registry's (see creatureRegistry for
 * what useMods changes) whose bare id contains one of the theme's terms and
 * that the map can write. A creature a mod keeps out of the engine's own
 * random rolls (excludeFromRandomization) stays out of a theme too.
 *
 * Each entry: {name, level, aiValue, advMax, tpl, shift, mods}.
 */
/** Whether a creature id (scoped or bare) belongs to the theme's family. */
function themeMatcher(themeName) {
	const theme = THEMES[themeName];
	if (!theme || themeName.startsWith('_'))
		throw new Error(`unknown guard theme "${themeName}"; themes: ${themeNames().join(', ')}`);
	const terms = theme.match.map(t => String(t).toLowerCase());
	return id => {
		const n = String(id).toLowerCase().replace(/^.*:/, '');
		return terms.some(t => n.includes(t));
	};
}

/**
 * The dwellings a theme can place: core's (DWELLING_POOL, their creatures
 * read from the index's config objects) and the mod dwellings generate.js
 * pooled, whose creatures include one of the family. content.js draws `share`
 * of a map's dwellings from these, nearest the level it wanted.
 */
function themeDwellingPool(themeName, corePool, modPool, objects, share) {
	const inTheme = themeMatcher(themeName);
	const creaturesOf = d => {
		const o = objects.get(`core:${d.type}.${d.subtype}`);
		return (o && (o.creatures || (o.creature ? [o.creature] : []))) || [];
	};
	return {
		pool: [...corePool.filter(d => creaturesOf(d).some(inTheme)),
			...(modPool || []).filter(d => (d.creatures || []).some(inTheme))],
		share,
	};
}

/**
 * The creature banks a theme can place: core's (CORE_BANKS) and the mod banks
 * generate.js pooled, whose guards or rewards include one of the family (the
 * index's bankCreatures). content.js draws `share` of a map's banks from these.
 */
function themeBankPool(themeName, corePool, modPool, objects, share) {
	const inTheme = themeMatcher(themeName);
	const creaturesOf = b => {
		const o = objects.get(`core:${b.type || 'creatureBank'}.${b.subtype}`);
		return (o && o.bankCreatures) || [];
	};
	return {
		pool: [...corePool.filter(b => creaturesOf(b).some(inTheme)),
			...(modPool || []).filter(b => (b.creatures || []).some(inTheme))],
		share,
	};
}

function themePool(themeName, { creatures = new Map(), h3 = new Map(), useMods = false } = {}) {
	const inTheme = themeMatcher(themeName);
	const registry = creatureRegistry(creatures, useMods);
	const holders = nameHolders(registry);
	const pool = [];
	for (const c of registry.values()) {
		if (!inTheme(c.name)) continue;
		if (c.special || c.noRandom || !(c.aiValue > 0) || !(c.level >= 1 && c.level <= 7)) continue;
		const look = creatureLook(c, { h3, useMods, holders });
		if (!look) continue;
		pool.push({ name: c.name, level: c.level, aiValue: c.aiValue, advMax: c.advMax, ...look });
	}
	return pool;
}

/**
 * Swap a share of the guard placeholders in `objects` for themed creatures,
 * in place, on a W x H map. Returns {themed, placeholders, mods}: how many
 * were swapped, how many there were, and the mods the swapped ones need
 * declared.
 */
function applyGuardTheme(objects, { pool, share = 1, rng, W = Infinity, H = Infinity, figure = null }) {
	const strength = levelStrengths();
	const mods = new Set();
	let themed = 0, placeholders = 0, figLeft = 0;
	// a look a crater drawn after the stack would cover only when every look that fits is covered (coverTest), as rollPlaceholders; a look
	// whose figure would stand in the water, on rock or on another object's blocked tile likewise (figureTest)
	const covered = coverTest(objects);
	const ft = figureTest(figure), figOk = ft.ok;
	const nearest = (level, o) => {
		for (const gap of [0, 1]) {
			const hits = pool.filter(c => Math.abs(c.level - level) === gap && anchorFits(o, c.shift, W, H));
			const clear = hits.filter(c => !covered(o, c));
			const base = clear.length ? clear : hits;
			if (!base.length) continue;
			const u = rng(), first = base[(u * base.length) | 0];
			if (figOk(o, first)) return first;
			// its figure is off free land: the same number picks again among the creatures whose figure stands on free land (one whose figure was read first)
			const legal = hits.filter(c => figOk(o, c));
			let ids = legal.filter(c => !covered(o, c));
			if (!ids.length) ids = legal;
			if (ids.some(c => ft.known(c))) ids = ids.filter(c => ft.known(c));
			if (!ids.length) { figLeft++; return first; }
			return ids[(u * ids.length) | 0];
		}
		return null;
	};
	for (const o of objects) {
		const m = PLACEHOLDER.exec(o.type);
		if (!m) continue;
		placeholders++;
		if (!(rng() < share)) continue;
		const level = Number(m[1]);
		const c = nearest(level, o);
		if (!c) continue;
		const s = strength.get(level);
		const given = o.options && Number.isFinite(o.options.amount) ? o.options.amount : null;
		let amount = null;
		if (given !== null) {
			amount = Math.max(1, Math.round(given * s.perCreature / c.aiValue));
		} else if (c.level !== level || !(c.advMax > 0)) {
			// the engine would size a stack of this creature for its own level
			// (or not at all, with no range); size it for the placeholder's,
			// varied the way engineGuard varies a stack
			amount = Math.max(1, Math.round(s.perStack / c.aiValue));
			if (amount >= 4) amount = Math.max(1, Math.round(amount * (0.75 + rng() * 0.5)));
		}
		// otherwise the engine rolls the amount from the creature's own range,
		// as it would have had it picked this creature itself
		// (CGCreature.cpp:296-298)
		becomeCreature(o, c.name, c, amount);
		for (const mod of c.mods) mods.add(mod);
		themed++;
	}
	return { themed, placeholders, mods, figLeft };
}

module.exports = { swapper, narrowWays, themeNames, themePool, applyGuardTheme, concretizeGuards, rollPlaceholders, creatureRegistry,
	guardPool, creatureLook, footprintShift, levelStrengths, themeMatcher, themeDwellingPool,
	themeBankPool, figureTest };
