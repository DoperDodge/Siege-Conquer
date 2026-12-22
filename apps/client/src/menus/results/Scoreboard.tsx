// The post-match scoreboard (§3.3): everyone from first to last. A press picks a player for the rest of the screen: their
// line, their pin and their card. The last column belongs to the graph under it and is its legend and its list of
// values: everyone's best, or what they had at the moment the graph and the map show.
import { measureLine } from '@fallpoint/shared/art/index';
import { METRIC_TEXT, metricValue, peakOf, short, valueAt, type Metric, type ResultRow } from '../../game/postmatch';
import { fmtClock, fmtInt } from '../../hud/model';
import { C, PixelImage, PixelText, Swatch, useScale } from '../pixel';
import type { MatchClock } from './clock';
import { CROWN, awardIcon } from './icons';
import { COLUMN_GAP, ROW_PAD, columnsFor, fitName, type ColumnId } from './layout';
import type { ResultsModel } from './model';
import { useClock } from './parts';

/** Column headings, and what they mean when that isn't plain. */
const HEADS: Readonly<Record<Exclude<ColumnId, 'metric'>, { text: string; title: string }>> = {
  place: { text: '#', title: 'Place' },
  name: { text: 'Player', title: 'Player' },
  team: { text: 'Team', title: 'Team' },
  kills: { text: 'Kills', title: 'Units destroyed' },
  lost: { text: 'Lost', title: 'Units lost' },
  razed: { text: 'Razed', title: 'Structures destroyed' },
  damage: { text: 'Damage', title: 'Damage dealt' },
  earned: { text: 'Earned', title: 'Cash earned' },
  apm: { text: 'APM', title: 'Actions per minute' },
  time: { text: 'Time', title: 'Time survived' },
};

/** The square in front of a name, with its gap. */
const SQUARE = 7;
const SQUARE_GAP = 3;

/** What each player had at a moment on screen, or at their best; null once they fell. */
export function metricCells(m: ResultsModel, metric: Metric, clock: MatchClock, stop: number): (number | null)[] {
  return m.series[metric].map((s) => (stop < 0 ? peakOf(s) : valueAt(s, clock.stops[stop])));
}

export function metricHead(metric: Metric, clock: MatchClock, stop: number): string {
  return stop < 0 ? METRIC_TEXT[metric].peak : `At ${fmtClock(clock.stops[stop])}`;
}

export interface ScoreboardProps {
  m: ResultsModel;
  clock: MatchClock;
  /** Width in art px. */
  w: number;
  rowH: number;
  /** Shown by the graph beside it; null = no such column. */
  metric: Metric | null;
  /** The picked player. */
  focus: number;
  onPick: (id: number) => void;
}

export function Scoreboard({ m, clock, w, rowH, metric, focus, onPick }: ScoreboardProps) {
  const s = useScale();
  const stop = useClock(clock, (c) => c.stop);
  const cols = columnsFor(w, { teams: m.teams, metric: metric !== null });
  const cells = metric ? metricCells(m, metric, clock, stop) : [];
  const text = (r: ResultRow, i: number, id: ColumnId): string => {
    switch (id) {
      case 'team':
        return `${r.team + 1}`;
      case 'kills':
        return fmtInt(r.s.kills);
      case 'lost':
        return fmtInt(r.s.unitsLost);
      case 'razed':
        return fmtInt(r.s.structuresKilled);
      case 'damage':
        return short(r.s.damageDealt);
      case 'earned':
        return `$${short(r.s.cashEarned / 1000)}`;
      case 'apm':
        return `${r.s.apm}`;
      case 'time':
        return fmtClock(r.s.survivedSec);
      case 'metric':
        return cells[i] === null ? '-' : metricValue(metric!, cells[i]);
      default:
        return r.placement ? `${r.placement}` : '-';
    }
  };
  return (
    <table className="fp-rtable" aria-label="Scoreboard" style={{ width: w * s }}>
      <colgroup>
        {cols.map((c, k) => (
          <col key={c.id} style={{ width: (c.w + (k < cols.length - 1 ? COLUMN_GAP : ROW_PAD) + (k ? 0 : ROW_PAD)) * s }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {cols.map((c) => {
            const h = c.id === 'metric' ? { text: metricHead(metric!, clock, stop), title: METRIC_TEXT[metric!].title } : HEADS[c.id];
            return (
              <th key={c.id} scope="col" title={h.title} className={c.id === 'name' ? 'fp-rleft' : undefined}>
                <PixelText text={h.text} color={c.id === 'metric' ? C.accent : C.steel} nowrap />
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {m.rows.map((r, i) => {
          const on = r.id === focus;
          const ink = on || r.you ? C.white : C.text;
          return (
            <tr key={r.id} className={on ? 'fp-rrow fp-rrow-on' : 'fp-rrow'} style={{ height: rowH * s }} onClick={() => onPick(r.id)}>
              {cols.map((c) => {
                if (c.id === 'name') return <NameCell key={c.id} m={m} r={r} color={m.hex[i]} w={c.w} h={rowH} on={on} />;
                if (c.id === 'place' && r.won) {
                  return (
                    <td key={c.id}>
                      <PixelImage img={CROWN} label="Winner" />
                    </td>
                  );
                }
                const v = text(r, i, c.id);
                return (
                  <td key={c.id}>
                    <PixelText text={v} color={v === '-' ? C.dim : ink} nowrap />
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Colour, name (yours in gold), and an icon for each award as far as they fit. */
function NameCell({ m, r, color, w, h, on }: { m: ResultsModel; r: ResultRow; color: string; w: number; h: number; on: boolean }) {
  const s = useScale();
  const name = fitName(r.name, w - SQUARE - SQUARE_GAP);
  const room = w - SQUARE - SQUARE_GAP - measureLine(name) - SQUARE_GAP;
  const own = m.awards.filter((a) => a.player === r.id).slice(0, Math.max(0, Math.floor((room + 1) / 9)));
  return (
    <td className="fp-rleft">
      <button type="button" className="fp-rname" aria-pressed={on} aria-label={r.name} style={{ height: h * s }}>
        <Swatch color={color} size={SQUARE} />
        <PixelText text={name} color={r.you ? C.accent : on ? C.white : C.text} nowrap />
        {own.length > 0 && (
          <span className="fp-ricons">
            {own.map((a) => {
              const img = awardIcon(a.id);
              return img ? <PixelImage key={a.id} img={img} label={a.title} /> : null;
            })}
          </span>
        )}
      </button>
    </td>
  );
}
