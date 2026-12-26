// Everything the post-match screen's parts share, worked out once from the match summary (game/postmatch.ts).
import { PLAYER_RAMPS, paletteHex, type RampDef } from '@fallpoint/shared/data/palette';
import type { MatchInfo, MatchSummary } from '@fallpoint/shared/net/index';
import {
  METRICS,
  awards,
  basesOf,
  conquestOf,
  dropSpots,
  matchSeconds,
  metricSeries,
  resultRows,
  type Award,
  type BaseSpot,
  type Conquest,
  type DropSpot,
  type Metric,
  type ResultRow,
  type Series,
} from '../../game/postmatch';
import { lineColor } from './graph';
import { groundOf, type Ground } from './maps';

export interface ResultsModel {
  info: MatchInfo;
  sum: MatchSummary;
  /** Best place first; every list below that isn't by id follows this order. */
  rows: ResultRow[];
  /** Length of the match (s). */
  sec: number;
  /** Teams of more than one. */
  teams: boolean;
  series: Record<Metric, Series[]>;
  /** Colour of each player's line and square, by row: palette index and '#rrggbb'. */
  colors: number[];
  hex: string[];
  /** By player id. */
  ramps: RampDef[];
  places: number[];
  awards: Award[];
  spots: DropSpot[];
  conquest: Conquest;
  bases: BaseSpot[][];
  ground: Ground;
}

export function buildResults(sum: MatchSummary, info: MatchInfo): ResultsModel {
  const rows = resultRows(sum, info);
  const spots = dropSpots(rows);
  const conquest = conquestOf(sum);
  const colors = rows.map((r) => lineColor(r.color));
  const places: number[] = [];
  for (const r of rows) places[r.id] = r.placement;
  const { cell, w, h } = sum.timelapse;
  return {
    info,
    sum,
    rows,
    sec: matchSeconds(sum),
    teams: info.settings.teams !== 'ffa',
    series: Object.fromEntries(METRICS.map((k) => [k, metricSeries(rows, k, sum)])) as Record<Metric, Series[]>,
    colors,
    hex: colors.map(paletteHex),
    ramps: info.players.map((p) => PLAYER_RAMPS[p.color % PLAYER_RAMPS.length]),
    places,
    awards: awards(rows, sum),
    spots,
    conquest,
    bases: basesOf(conquest, spots),
    ground: groundOf(info, Math.max(1, cell), w, h),
  };
}
