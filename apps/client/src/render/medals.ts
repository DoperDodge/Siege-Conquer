// Medals as pictures (data/medals.ts, D-CLIENT-44): a disc of gold, silver or bronze with a 7×7 sign on it, hanging from a
// ribbon. The HUD and the shelf in the results show them whole, the list there only the disc.
import type { IndexedImage } from '@fallpoint/shared/art/index';
import { MEDALS, type MedalDef, type MedalId } from '@fallpoint/shared/data/medals';
import { P } from '@fallpoint/shared/data/palette';
import { stringImage } from './shapes';

export const MEDAL_W = 13;
/** The disc is as high as it is wide; the ribbon adds the rest. */
export const MEDAL_H = 20;
/** Steps of the glint that crosses the disc from its upper left to its lower right. */
export const MEDAL_GLINTS = 9;

const RIBBON = ['kkkkk...kkkkk', 'krsrk...krsrk', 'krsrk...krsrk', '.krsrk.krsrk.', '.krsrkkkrsrk.', '..krsrkrsrk..', '...krsrsrk...'];
const DISC = [
  '....kkkkk....',
  '..kkaaaaakk..',
  '.kaabbbbbbbk.',
  '.kabbbbbbbck.',
  'kabbbbbbbbbck',
  'kabbbbbbbbbck',
  'kabbbbbbbbbck',
  'kabbbbbbbbbck',
  'kabbbbbbbbbck',
  '.kabbbbbbbck.',
  '.kbbbbbbbcck.',
  '..kkccccckk..',
  '....kkkkk....',
];
/** Where the sign starts on the disc. */
const SIGN_AT = 3;

const SIGNS: Readonly<Record<MedalId, string>> = {
  conqueror: '#..#..#|#.###.#|#######|#######|#######|.......|#######',
  double_kill: '.####..|....##.|....##.|..###..|.##....|.##....|.#####.',
  payback: '..#....|.##....|######.|.##...#|..#...#|......#|..####.',
  giant_slayer: '...#...|..###..|..###..|..###..|#######|...#...|..###..',
  untouchable: '#######|#..#..#|#..#..#|#######|#..#..#|.#.#.#.|..###..',
  bounty_hunter: '..###..|.#.#.#.|#..#..#|###.###|#..#..#|.#.#.#.|..###..',
  base_breaker: '###.###|##..###|###..##|##.####|###.###|##..###|###.###',
  back_from_the_dead: '.#####.|#######|#..#..#|#..#..#|###.###|.#####.|.#.#.#.',
  close_call: '.##.##.|#######|#######|#######|.#####.|..###..|...#...',
  massacre: '#.....#|##...##|.##.##.|..###..|..###..|.##.##.|##...##',
  ace: '...#...|...#...|.#####.|#######|...#...|..###..|...#...',
  living_legend: '...#...|...#...|#######|.#####.|..###..|.##.##.|.#...#.',
  grave_robber: '.#####.|###.###|##...##|###.###|###.###|#######|#######',
  highwayman: '.......|#######|#..#..#|#..#..#|###.###|.......|.......',
  first_blood: '...#...|...#...|..###..|.#####.|#######|#######|.#####.',
};

const METAL: Readonly<Record<MedalDef['metal'], Record<string, number>>> = {
  gold: { a: P.paleYellow, b: P.yellow, c: P.amber, r: P.red, s: P.white },
  silver: { a: P.white, b: P.mist, c: P.steel, r: P.blue, s: P.white },
  bronze: { a: P.peach, b: P.orangeLight, c: P.copper, r: P.green, s: P.white },
};

/** The disc's rows; the metal in step `glint` of the glint shines white. */
function disc(id: MedalId, glint: number): string[] {
  const sign = SIGNS[id].split('|');
  const at = (ch: string, x: number, y: number): string => {
    if (sign[y - SIGN_AT]?.[x - SIGN_AT] === '#') return 'k';
    // Two diagonals at a time; the metal's first one is x + y = 4.
    return ch !== 'k' && ch !== '.' && (x + y - 4) >> 1 === glint ? 's' : ch;
  };
  return DISC.map((row, y) => [...row].map((ch, x) => at(ch, x, y)).join(''));
}

const colors = (id: MedalId) => ({ k: P.ink, ...METAL[MEDALS[id].metal] });

/** The whole medal, MEDAL_W × MEDAL_H; `glint` 0..MEDAL_GLINTS − 1, or −1 for none. */
export function medalImage(id: MedalId, glint = -1): IndexedImage {
  return stringImage([...RIBBON, ...disc(id, glint)], colors(id));
}

const kept = new Map<string, IndexedImage>();

/** For the results: the whole medal, or its disc alone (MEDAL_W square). The same image every time. */
export function medalPicture(id: MedalId, part: 'whole' | 'disc'): IndexedImage {
  const key = `${id} ${part}`;
  let img = kept.get(key);
  if (!img) kept.set(key, (img = part === 'whole' ? medalImage(id) : stringImage(disc(id, -1), colors(id))));
  return img;
}
