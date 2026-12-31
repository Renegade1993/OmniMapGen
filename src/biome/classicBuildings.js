'use strict';
/**
 * classicBuildings.js - which buildings Classic places beside its own lists (S052, the player: "let's do a full scan for any buildings not placed on my map that should have been (vanilla and mods) and come up with a systemic
 * diagnosis"). The free layout drew its buildings that are no bank from fixed lists of the base game's kinds, so of the player's mods' 60 such buildings not one ever stood on a Classic map; stock's Nostalgia has 26 to 45 percent of
 * them from mods. How MANY buildings a map has stays Classic's own; only which kinds widens. Target and bars: 2026-12-22_S052-target-classic-buildings.md. The base game's own kinds that no list had are in special.js.
 *
 * Once a map, before any zone is filled, a hand of kinds is dealt out of the engine's own treasure pool (piles.js commonPool: every active mod's buildings, by the fields the engine goes by, no list of names), small on
 * an old-school map and large on a Nostalgia one (the feel's economy group, classicFeel.js). Then each building Classic draws gives its place to a kind of the hand with the chance SHARE x feel, by the engine's weights,
 * where the ground, the zone's worth and the limits a zone and a map allow it. A map with no mods, or of the oldest feel, keeps Classic's own kinds.
 */
const SHARE = 0.45;                 // stock Nostalgia 144 with the player's mods: 45 percent of the buildings that are no bank come from mods
const HAND = [4, 22];               // kinds in the hand from the oldest feel to the newest
const RICH = 20000;                 // from this value on only in a rich zone, and behind a guard
const GUARDED = 10000;              // from this value on behind a guard

const unscoped = s => String(s).slice(String(s).lastIndexOf(':') + 1).toLowerCase();
const stands = (e, ground) => !e.terrains || e.terrains.includes(ground);

/** The kinds a map's hand may be dealt from: the mods' buildings with a weight and a picture of their own; no bank, dwelling, mine, water kind, and nothing that is picked up or is worth a pickup and as common as one. */
function eligible(pool, bankKeys = new Set()) {
	return pool.filter(e => !e.core && e.water === 'never' && e.probability > 0 && e.handler !== 'dwelling' && !e.removable && !bankKeys.has(e.key) && !/^(creatureBank|dragonUtopia|crypt|derelictShip|shipwreck)$/.test(e.type)
		&& !/mine/i.test(e.type) && !(e.probability >= 200 && e.value <= 2000) && !!(e.tpls && e.tpls.length));
}

/** The hand of one map. pool: commonPool's list; grounds: the lowercase names of the grounds the map's zones have; feel: 0 (old school) to 1. */
function dealHand({ pool, grounds, feel, bankKeys, rng }) {
	const f = Math.max(0, Math.min(1, Number.isFinite(feel) ? feel : 0.5)), left = eligible(pool, bankKeys).filter(e => !e.terrains || [...grounds].some(g => stands(e, g)));
	const want = f > 0 ? Math.min(left.length, Math.round(HAND[0] + (HAND[1] - HAND[0]) * f)) : 0, hand = [];
	while (hand.length < want) {
		let roll = rng() * left.reduce((a, e) => a + e.probability, 0), i = 0;
		while (i < left.length - 1 && (roll -= left[i].probability) > 0) i++;
		hand.push(left.splice(i, 1)[0]);
	}
	return { hand, share: hand.length ? SHARE * f : 0, onMap: new Map() };
}

/** One zone's draws from the hand: swap() gives a kind of the hand for one building Classic was about to place, or null, Classic's own then. ground: its ground's lowercase name; maxValue: the richest thing its class may have. */
function zoneDraw(deal, { ground, maxValue, rich, rng }) {
	const inZone = new Map(), room = e => (e.zoneLimit === undefined || (inZone.get(e.key) || 0) < e.zoneLimit) && (e.mapLimit === undefined || (deal.onMap.get(e.key) || 0) < e.mapLimit);
	const fits = e => stands(e, ground) && e.value <= maxValue && (e.value < RICH || rich) && room(e);
	const make = e => {
		const named = e.tpls.filter(t => t.allowedTerrains && t.allowedTerrains.length && t.allowedTerrains.some(a => unscoped(a) === ground)), any = e.tpls.filter(t => !t.allowedTerrains || !t.allowedTerrains.length), from = named.length ? named : any;
		if (!from.length) return null;
		const t = from[(rng() * from.length) | 0];
		inZone.set(e.key, (inZone.get(e.key) || 0) + 1); deal.onMap.set(e.key, (deal.onMap.get(e.key) || 0) + 1);
		return { type: e.type, subtype: e.subtype, tpl: { animation: t.animation, mask: t.mask, visitableFrom: t.visitableFrom }, classic: true, ...(e.handler === 'configurable' ? { rewardable: true } : {}), ...(e.value >= GUARDED ? { guardAsk: true } : {}) };
	};
	return {
		swap() {
			if (!(deal.share > 0) || rng() >= deal.share) return null;
			const list = deal.hand.filter(fits); let roll = rng() * list.reduce((a, e) => a + e.probability, 0);
			for (const e of list) if ((roll -= e.probability) <= 0) return make(e);
			return list.length ? make(list[list.length - 1]) : null;
		},
	};
}

module.exports = { dealHand, zoneDraw, eligible, SHARE, HAND };
