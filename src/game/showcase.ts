import { BUILDING } from '../sim/data/buildings';
import { LINKS } from '../sim/data/items';
import { rebuildGrids } from '../sim/power';
import { loadFromString } from '../sim/save';
import { addBuildingRaw, createState, newBuilding, type GameState } from '../sim/state';
import type { ItemId, LinkKind } from '../sim/types';

/**
 * The base behind the title screen for players without a save: the layout of an Era IV autoplay run
 * (type,x,y and from>to:item). It only poses; `pose` keeps goods moving without running the simulation.
 */
const SEED = 20261119;
const BUILDINGS = 'hq,63,63 battery,60,67 quarry,69,66 drill,66,69 solar,61,61 furnace,66,64 smelter,64,66 solar,63,61 quarry,58,64 solar,65,61 drill,68,71 pole,64,69 smelter,66,66 solar,61,63 drill,65,71 furnace,59,62 smelter,62,66 depot,68,64 battery,60,65 battery,58,66 quarry,71,65 pole,67,63 drill,65,73 pump,70,55 pole,68,60 pole,70,56 fab,67,57 solar,59,59 solar,61,59 smelter,62,68 solar,63,59 drill,67,73 smelter,63,70 pump,70,57 battery,59,69 furnace,68,62 solar,65,59 quarry,71,67 pole,73,67 battery,57,68 furnace,70,62 solar,68,68 lab,57,57 rack,58,55 pole,59,57 solar,60,57 battery,57,70 rack,57,54 solar,62,57 rack,58,54 rack,59,54 solar,64,57 rack,57,55 rack,59,55 solar,57,59 cooler,60,53 service,63,72 fab,72,62 rack,57,56 substation,53,63 gateway,51,53 gridbat,54,68 rack,58,56 rack,59,56 rack,56,53 cooler,61,55 service,65,55 gridbat,54,70 gas,69,73 gas,71,71 trainer,76,72 pole,75,72 gateway,47,53 pole,55,58 pole,49,54 gas,71,73 hall,49,55 chiller,73,69 gas,67,75 solar,69,60 hall,73,76 solar,57,61 chiller,74,67 solar,56,63 service,47,55 solar,56,65 solar,70,69 solar,61,70 solar,55,55 solar,63,55 solar,67,55 solar,55,59 hall,73,73 wind,53,53 service,71,75 fab,75,62 gateway,43,53 hall,44,55 chiller,75,69 switch,73,71 switch,74,71 wind,51,51';
const LAYOUT_LINKS = '5>0:silicon 2>5:quartz 6>0:metal 3>6:ore 8>5:quartz 10>6:ore 12>0:metal 10>12:ore 14>6:ore 15>0:silicon 8>15:quartz 16>0:metal 14>16:ore 20>5:quartz 22>6:ore 26>17:chips 5>26:silicon 12>26:metal 23>26:water 29>17:metal 22>29:ore 31>12:ore 32>0:metal 31>32:ore 33>26:water 35>17:silicon 20>35:quartz 37>5:quartz 40>26:silicon 37>40:quartz 43>42:compute 47>42:compute 49>42:compute 50>42:compute 52>42:compute 53>42:compute 55>50:coolant 23>55:water 55>43:coolant 55>47:coolant 55>49:coolant 55>52:coolant 55>53:coolant 57>0:chips 35>57:silicon 6>57:metal 33>57:water 58>42:compute 55>58:coolant 62>60:compute 55>62:coolant 63>42:compute 55>63:coolant 64>60:compute 55>64:coolant 65>53:coolant 23>65:water 76>72:compute 55>76:coolant 80>70:compute 77>80:coolant 82>80:coolant 92>70:compute 77>92:coolant 95>17:chips 17>95:silicon 16>95:metal 33>95:water 97>96:compute 55>97:coolant 98>92:coolant 99>70:compute 100>99:compute 100>70:compute';

const KIND: Partial<Record<ItemId, LinkKind>> = { compute: 'fiber', water: 'pipe', coolant: 'pipe' };

function showcaseState(): GameState {
  const s = createState(SEED);
  s.era = 4;
  s.techs = ['fiber'];
  const ids: number[] = [];
  for (const part of BUILDINGS.split(' ')) {
    const [type, x, y] = part.split(',');
    if (type === 'hq') { ids.push(s.buildings[0].id); continue; }
    const b = newBuilding(s.nextId++, type, Number(x), Number(y), 0);
    b.activity = 1; b.status = 'ok'; b.charge = (BUILDING[type].battery?.capacity ?? 0) * 0.8;
    addBuildingRaw(s, b);
    ids.push(b.id);
  }
  for (const part of LAYOUT_LINKS.split(' ')) {
    const [ends, item] = part.split(':') as [string, ItemId];
    const [from, to] = ends.split('>').map((i) => ids[Number(i)]);
    const kind = KIND[item] ?? 'conveyor';
    s.links.push({ id: s.nextLinkId++, from, to, item, kind, length: 4, capacity: LINKS[kind].capacity, moved: 0, rate: LINKS[kind].capacity * 0.6, state: 'ok', total: 0 });
  }
  rebuildGrids(s);
  return s;
}

/** What the title screen shows: the player's own base from the autosave once it is worth looking at, else the showcase. */
export function titleState(autosave: string | null): GameState {
  try {
    if (autosave) {
      const s = loadFromString(autosave);
      if (s.buildings.length >= 25) { rebuildGrids(s); return s; }
    }
  } catch { /* unreadable save: show the showcase */ }
  return showcaseState();
}

/** goods keep moving on the title screen; nothing is produced or used */
export function pose(s: GameState, dt: number) {
  for (const l of s.links) l.total += l.rate * dt;
}
