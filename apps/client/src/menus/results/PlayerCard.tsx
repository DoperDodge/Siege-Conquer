// Everything about one player's match (§3.3): their best unit, what they were best at, and all their numbers.
import { FACTIONS } from '@fallpoint/shared';
import { CAMEO_NAME, CAMEO_W, cameoKey, cropImage, findFrame, type IndexedImage } from '@fallpoint/shared/art/index';
import { useMemo } from 'react';
import { getArt } from '../../assets/art';
import { fmtDistance, money, pct, peakOf, short } from '../../game/postmatch';
import { fmtClock, fmtInt } from '../../hud/model';
import { defName } from '../../hud/context';
import { C, PixelImage, PixelText, Swatch } from '../pixel';
import { awardIcon } from './icons';
import { fitName } from './layout';
import type { ResultsModel } from './model';

/** The unit's picture from the sidebar, without its name (which is often cut there): the plate's top row closes the frame. */
function cameoOf(def: string): IndexedImage | null {
  const sheet = getArt().sheet(cameoKey(def));
  const img = sheet && findFrame(sheet, Object.keys(sheet.anims)[0], 0, 0)?.img;
  return img ? cropImage(img, 0, 0, CAMEO_W, CAMEO_NAME.y + 1) : null;
}

/** `w`: width in art px. */
export function PlayerCard({ m, id, w }: { m: ResultsModel; id: number; w: number }) {
  const i = Math.max(0, m.rows.findIndex((r) => r.id === id));
  const r = m.rows[i];
  const s = r.s;
  const place = r.placement ? `#${r.placement}` : '';
  const awards = m.awards.filter((a) => a.player === r.id);
  const best = s.mvp?.def ?? '';
  const cameo = useMemo(() => (best ? cameoOf(best) : null), [best]);
  const rival = m.spots.find((q) => q.id === r.id)?.rival ?? null;
  const from = [FACTIONS[r.faction].name, m.teams ? `Team ${r.team + 1}` : '', r.bot ? 'Bot' : ''].filter(Boolean).join(', ');
  const more: [string, string][] = [
    ['Survived', fmtClock(s.survivedSec)],
    ['Cash earned', money(s.cashEarned / 1000)],
    ['Materials', fmtInt(s.materialsEarned / 1000)],
    ['Peak army', money(peakOf(m.series.army[i]))],
    ['Peak map', pct(peakOf(m.series.map[i]))],
    ['Actions/min', `${s.apm}`],
  ];
  return (
    <div className="fp-rcard">
      <div className="fp-rwho">
        <Swatch color={m.hex[i]} />
        <PixelText text={fitName(r.name, w - 10 - 18)} color={r.you ? C.accent : C.white} nowrap />
        <PixelText text={place} color={C.steel} className="fp-rend" nowrap />
      </div>
      <PixelText text={from} color={C.steel} maxW={w} />
      {s.mvp && (
        <div className="fp-rmvp">
          {cameo && <PixelImage img={cameo} ramp={m.ramps[r.id]} />}
          <div className="fp-rstack">
            <PixelText text="Best unit" color={C.steel} />
            <PixelText text={defName(s.mvp.def)} color={C.white} maxW={w - CAMEO_W - 4} />
            <PixelText text={`${fmtInt(s.mvp.kills)} ${s.mvp.kills === 1 ? 'kill' : 'kills'}`} color={C.text} />
          </div>
        </div>
      )}
      {awards.map((a) => {
        const icon = awardIcon(a.id);
        return (
          <div key={a.id} className="fp-raward">
            {icon && <PixelImage img={icon} />}
            <div className="fp-rstack">
              <PixelText text={a.title} color={C.accent} maxW={w - 12} />
              <PixelText text={a.why} color={C.text} maxW={w - 12} />
            </div>
          </div>
        );
      })}
      <table className="fp-rlosses">
        <thead>
          <tr>
            {['Losses', 'Enemy', 'Own'].map((h) => (
              <th key={h} scope="col">
                <PixelText text={h} color={C.steel} nowrap />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {([
            ['Units', fmtInt(s.kills), fmtInt(s.unitsLost)],
            ['Buildings', fmtInt(s.structuresKilled), fmtInt(s.structuresLost)],
            ['Damage', short(s.damageDealt), short(s.damageTaken)],
          ] as const).map(([k, foe, own]) => (
            <tr key={k}>
              <th scope="row">
                <PixelText text={k} color={C.text} nowrap />
              </th>
              <td>
                <PixelText text={foe} color={C.white} nowrap />
              </td>
              <td>
                <PixelText text={own} color={C.white} nowrap />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="fp-rkv">
        {more.map(([k, v]) => (
          <div key={k}>
            <dt>
              <PixelText text={k} color={C.text} nowrap />
            </dt>
            <dd>
              <PixelText text={v} color={C.white} nowrap />
            </dd>
          </div>
        ))}
      </dl>
      {rival && <PixelText text={`Landed ${fmtDistance(rival.dist)} from ${m.info.players[rival.id]?.name ?? '?'}`} color={C.steel} maxW={w} />}
    </div>
  );
}
