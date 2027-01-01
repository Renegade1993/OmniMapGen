# OmniMapGen

OmniMapGen makes random maps for Heroes of Might and Magic III inside Dead Man's Boots (DMB): choose it in the Random Map tab of New Game and the map is made when you press Begin. About sixty settings on eight pages set the size, players, levels, water, treasure, guards and roads, and the towns, creatures and dwellings of the mods you have turned on appear on its maps.

It offers six templates: Coldshadow's Fantasy, Classic, Classic Scenarios, Jebus Cross, Headquarters, and Random, which picks one for you. Classic Scenarios has a Subtemplate list: Random, Golems Aplenty and Open Country. Classic follows the map size: Large maps start from Mini Nostalgia's numbers and Huge ones from Nostalgia's. The current version is 0.3.46; what is not finished is listed under "Known problems and in construction" below.

## New in 0.3.46

- Starts are evened up: a start short of a mine gets one where there is room, and where there is none the others give up their extra one.
- Gold mines are not evened yet: one start can have more of them than another.
- Starts now have the same number of artifacts, with rare exceptions on crowded small maps.
- On small maps a start can still be short of a sawmill or an ore pit, most often with eight players at 36x36, and a mine can be guarded at one start and not at another. On about one larger map in twelve, one start can be a mine or two short.

## New in 0.3.45

- Classic Scenarios is new in the template list, with a Subtemplate list: Random, Golems Aplenty and Open Country. Golems Aplenty is under Classic Scenarios now. On beta 19.16 it is still in the old place as well.
- Classic is back to the kind of map it made before 0.3.43. In that version larger Classic maps were planned as countries with long lanes between the players; now every size and setting gives the same kind of Classic map.
- Roads stay off rock and the sea.
- Roads no longer run under portals and gates, and almost all of them end at a door.
- The small square rings in roads are gone, and hardly any road closes into a small loop now.
- Spots nobody could reach are opened.
- Creatures two tiles wide no longer stand on ways one tile wide, with rare exceptions.
- Once a game has started, Scenario Information tells you which template the map was made from (and whether Random picked it), its size, players, levels, water and map number.
- Each player's starting land now has their town's own ground, towns from mods included.
- A start shut in by monsters is now let out.
- Far more towns have open ground in front of their gates.
- It is far rarer for a portal with a road to lead to one without.
- Far more dwellings of level 4 and higher have their guard in front of them.
- Far fewer monsters stand in the open on Classic maps, guarding nothing.
- Some maps with two levels had a river with a gap in it that the game could not read. Those rivers are whole now.
- Mods installed as links to another folder are now picked up.
- The map previews in the lobby are drawn again.

## Known problems and in construction

Built is approximate: how much of the feature exists and has been seen working in a real game.

Templates:

| Template | Status | Built |
|---|---|---|
| Coldshadow's Fantasy | Partly built | 80% |
| Random (picks a template for you) | Working | 80% |
| Classic (the open layout) | Partly built | 70% |
| Jebus Cross | In construction | 50% |
| Classic Scenarios: Golems Aplenty | Partly built | not counted |
| Classic Scenarios: Open Country | Partly built | not counted |
| Headquarters | In construction | 40% |

Features:

| Feature | Status | Built |
|---|---|---|
| Towns, creatures and dwellings of the mods you have turned on | Working | 80% |
| About sixty settings on eight pages, in the lobby | Working | 80% |
| Map sizes, player counts, one or two levels | Working | 80% |
| Obelisks and the Grail as a setting | In construction | 10% |
| Start zones: ways out, fair walks, mines in reach | Partly built | 75% |
| Roads, including Road Network Off | Partly built | 70% |
| Guards in front of treasure, mines and dwellings | Partly built | 75% |
| Treasure: piles, chests, artifacts, and keeping it out from under pictures | Partly built | 65% |
| Water layouts: lakes, coast, continents, Mediterranean, Highland, islands, archipelago | Partly built | 60% |
| Underground levels, portals and gates | Partly built | 60% |
| Old-school buildings: trading posts, universities, sanctuaries, hill forts, cartographers, signs, one-way portals | Partly built | 50% |
| Template previews in the lobby | In construction | 50% |
| Rivers: where they begin and end, and how they meet the sea | Partly built | 50% |

What goes wrong today, in plain terms: on 36x36 maps of Coldshadow's Fantasy one start can be much poorer than the other, and starts can differ by two or three in the guard stacks they meet on the way to the middle. On some maps a hero can take a mine of the next land with no fight. A castle can hide a road, a pile or a stack behind its towers, some treasure is still partly hidden behind other pictures, and now and then a strong artifact lies open near a start. On a few small maps a guard can stand where no hero can walk to it. Some dwellings have an unguarded front. Now and then a land has no room for its neutral town, and the town is missing. With Guards at portals turned off, a few portals still have a monster beside them. Golems Aplenty does not have all the lands of the original scenario yet, and the middle zone of Jebus Cross has been reported as far too rich. Classic maps do not have all the variety of the original scenarios yet, and one made with Subterranean Like Overworld keeps a surface town on the first level, with only a Dungeon player starting below unless Starting levels says All Underground. Highland crossings are too narrow and too alike. On maps with water, roads often run along the beach, where the original maps keep off it, and few rivers reach the sea, because one does so only where its delta fits. On some small maps the top of River amount finds no room for more river, and a water wheel can stand without one. On Jebus Cross and Headquarters a road is sometimes dead straight for a long way. Now and then a strong dwelling stands without a guard. On Open Country with water a player who starts near an open shipyard can sail the whole lake in the first week, while others have to fight first. On two levels a cave way is sometimes one tile wide. Now and then a cave road comes in two pieces, and a neutral town deep in a cave can be without a road. Jebus Cross has fewer Tribal Totems than earlier versions. On 36x36 with 4 players and 72x72 with 8 a mine can stand close before a castle's gate. Now and then a scroll or a small artifact lies where a hero can take it without a fight. On a rare map a guarded mine or treasure can be reached from one side without the fight. On a rare map one start reaches the middle only through another player's land. Turning Portals up doesn't always give more portals. Some settings take longer in Open Country, and at the end the map can be Classic's own layout; the map's text says so. Passages with road, turned down, takes away some of the roads, on some maps none. The road that gives a start its way out can differ from the template's own. Large two-level maps can take several minutes to make. A Giant map can take many minutes, whatever the number of players. Controls that do nothing on a layout are greyed in the lobby; the list is not complete. The small map picture in the lobby (it shows with Dead Man's Boots beta 19.5 or newer) does not match the chosen template and water layout in every case yet.

## Installing it in the game

OmniMapGen is a mod for Dead Man's Boots. Install and enable it from the launcher like any other mod, or unzip `omnimapgen.zip` from the latest release into the `Mods` folder of DMB's user
folder and enable it there. It needs a current Dead Man's Boots beta. The launcher also turns on the VCMI Extras mod, whose lobby art the Random Map tab uses. The mod carries its own Node
runtime; nothing else needs installing.

In a game's lobby, the gold arrows at the top of the Random Map window switch between the game's own
random map and Omni Map Gen. In Omni Map Gen, eight page buttons open the settings: Map
(template, size, players, teams, mod content), Biomes, Borders, Treasure, Monsters, Underground,
Scenery and Water; every setting's help says what it does. Press Begin and the game makes the map
from those settings and every player's town and colour, as its own random map does. Reset puts
the settings back to their defaults, and your own presets save and load beside it.

## For developers

The rest of this page is for people who build or test the generator.

### What it is, in developer terms

A random map generator for [VCMI](https://vcmi.eu), the open-source Heroes of Might and Magic III
engine. It writes `.vmap` files the game loads directly. Dead Man's Boots (DMB), a VCMI fork, runs it
as a mode of the lobby's Random Map window (single-player, hotseat and multiplayer; in a multiplayer lobby
the host picks it and the players who join see the host's settings); it also runs on its own from the
command line.

It reads the game's configuration and every active mod from the VCMI install it is given, the way
the engine loads them (submods at any depth, and each mod's patches to the objects it names), so mod
towns, creatures, dwellings, banks and spells reach the maps as the engine would place them. It
generates two ways:

- Free layout: terrain by wave function collapse over parallel chunks, zones sized and classed from
  the player's settings, content placed by the engine's own value and guard rules.
- Template: any RMG template the install offers (the engine's, HotA's, a mod's), with its zones,
  links, towns, mines, treasure bands and guards followed the engine's way.

Its output is measured against maps VCMI's own generator made with the same templates, sizes and
mods: towns, mines, guards by level, treasure, creature banks and dwellings per map.

### Building the mod from this repository

To build the mod from this repository and play it straight away: `node tools/make_mod.js
--install --trust-unlisted`. It builds the mod into `dist/` (the official Node runtime is
downloaded once and checked against nodejs.org's checksum list), copies it into the `Mods` folder
of DMB's user folder (`Documents\My Games\Dead Man's Boots`; name another with `--install <folder>`), and
enables it. DMB runs a mod's code only when its mod catalog pins that code, and a build of your
own is pinned by no catalog: `--trust-unlisted` turns on DMB's developer switch for it
(`"mods": { "allowUnlistedCode": true }` in the user folder's `config/settings.json`). Plain
`node tools/make_mod.js` only builds. `--classic --atbegin --api4` builds the tab this release
ships (the game's own look, the map made at Begin, DMB's addon API 4) into
`dist-classic-atbegin-api4/`.

### Running it from the command line

Node 24 or newer; no packages are needed.

    node src/main/generate-cli.js --w 72 --h 72 --players 4 --seed 7 --out map.vmap \
      --vcmiroot "<VCMI install>" --vcmiuserdir "<VCMI user folder>"

Add `--template "Jebus Cross"` for a template map, `--declaremods 1` to use the mods active in the
user folder, `--underground 1` for a second level. `--listtemplates 1` lists what the install
offers and `--listknobs 1` the settings. The generator never guesses where VCMI lives: name the
install and user folder, or set `VCMI_ROOT` and `VCMI_USER_DIR`.

The installed mod's `generator` folder holds the same program: `generate.cmd` runs it on the
bundled Node.

### Tests

    node --test "test/*.test.js"

The suite generates against DMB's test install of VCMI (`VCMI\dmbtest` in the project's layout: the MapGen tab,
the engine's own templates, DMB's Golem Foundry). Beside the main checkout it is found as `..\VCMI\dmbtest`. From a
git archive, a worktree or any other folder name it with `VMAPGEN_TEST_ROOT`, or the suite stops at the first test
file and says so:

    export VMAPGEN_TEST_ROOT="/path/to/VCMI/dmbtest"
    node --test "test/*.test.js"

`VMAPGEN_TEST_USER_DIR` names a user folder with mods; by default none is read, so the suite gives the same maps on any
machine. Run no generation while the suite runs: its timeouts are tight (a 144x144 test took 90 s under load).

#### Playtest checks (the grid)

    node tools/harness/playtest_checks.js <map.vmap or folder> [--only name,name]
    node tools/harness/k_cases.js [--seeds 3] [--nomods]

playtest_checks.js measures a map for what the player found in play on October 6th (towns per start, road on every town front tile, dwelling
reach, guard clusters, dragon dwellings in the middle of a one-level water map, straight water slots, bare areas of a biome); its limits
come from the engine maps. k_cases.js regenerates the player's four playtest maps from their recorded options with this checkout (his own seed gives his
map again) and prints the checks for his map and for the new ones. A fix has landed when the checks his words name pass on every seed.

### Layout

| Folder | What is in it |
|---|---|
| `src/main` | the command line and the map pipeline |
| `src/parser` | the install and mod reader, the asset index |
| `src/rmg` | templates: loading, zone plans, start placement |
| `src/biome` | zones, terrain classes, content, guards, towns, water |
| `src/wfc`, `src/stitch` | the terrain solver and chunk stitching |
| `src/exporter` | the `.vmap` writer |
| `src/preview` | a PNG preview of a map, and a `.vmap` reader |
| `mod` | the mod as it installs, less the generator's code and Node: `mod.json`, the tab's pages and texts (`Content/config`, written by `tools/gen_vcmi_ui.js`), three templates of its own, `generator/generate.cmd` |
| `tools` | packages the mod (`make_mod.js`); builds the tab's configs from the generator's settings; a settings fuzzer; an extractor for the game's own object templates |

## License

MIT, see [LICENSE](LICENSE). Heroes of Might and Magic III and its art belong to their owners; the
generator ships none of it and reads what your own install has.
