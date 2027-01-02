// Icons of the post-match screen (§3.3): the winner's crown, and one per award (the HUD's own icons where one fits).
import { findFrame, iconKey, type IndexedImage } from '@fallpoint/shared/art/index';
import { P } from '@fallpoint/shared/data/palette';
import { getArt } from '../../assets/art';
import type { AwardId } from '../../game/postmatch';
import { stringImage } from '../../render/shapes';

/** 9×7, in the gold of the coins. */
export const CROWN: IndexedImage = stringImage('.k..k..k.|kakkakkak|kaakakaak|kabaaabak|kbbbbbbck|kbbbbcbck|.kkkkkkk.'.split('|'), { k: P.ink, a: P.paleYellow, b: P.yellow, c: P.amber });

/** 8×8: a wrecking ball on its chain. */
const WRECKING_BALL: IndexedImage = stringImage('......kk|.....kdk|....kdk.|..kkkk..|.kabbbk.|kabbbbck|kbbbbcck|.kkkkkk.'.split('|'), { k: P.ink, a: P.mist, b: P.lavGrey, c: P.slate, d: P.steel });

/** Names in the shared 8×8 icon sheet (art/ui.ts). */
const SHARED: Readonly<Record<Exclude<AwardId, 'razed'>, string>> = {
  comeback: 'upgrade',
  kills: 'aggressive',
  damage: 'fire',
  cash: 'cash',
  materials: 'mine',
  land: 'capture',
  taken: 'guard',
  apm: 'boost',
};

export function awardIcon(id: AwardId): IndexedImage | null {
  if (id === 'razed') return WRECKING_BALL;
  const sheet = getArt().sheet(iconKey(SHARED[id], 8));
  return (sheet && findFrame(sheet, Object.keys(sheet.anims)[0], 0, 0)?.img) ?? null;
}
