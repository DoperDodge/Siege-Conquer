// LOADING (§3): covers the match until its clock runs, so that nobody gets to study the map before the others. Shows who
// is in and whom the start still waits for, with a tip meanwhile. An offline match only waits for its own first frame.
import type { MatchInfo } from '@fallpoint/shared/net/view';
import type { OnlineService } from '../net/online';
import { useOnline } from '../net/onlineClient';
import { loadingRows, loadingStatus, loadingTip, type LoadingRow } from './loading';
import { modeName } from './lobbyText';
import { MapThumb } from './MapThumb';
import { C, FORM_TEXT_W, PixelText, Swatch, useArtView } from './pixel';

export interface LoadingScreenProps {
  /** Null until MATCH_INIT arrives. */
  info: MatchInfo | null;
  /** The online match's service; null offline. */
  svc: OnlineService | null;
  /** This screen has drawn the match. */
  drawn: boolean;
}

export function LoadingScreen({ info, svc, drawn }: LoadingScreenProps) {
  return svc ? <OnlineLoading info={info} svc={svc} drawn={drawn} /> : drawn ? null : <Cover info={info} waiting={info ? [info.you] : []} joining="Deploying..." />;
}

function OnlineLoading({ info, svc, drawn }: { info: MatchInfo | null; svc: OnlineService; drawn: boolean }) {
  const { loading } = useOnline(svc);
  if (drawn && !loading) return null;
  // Back in a match that runs already: nobody waits for this screen.
  return <Cover info={loading ? info : null} waiting={loading ?? []} joining="Joining the match..." />;
}

function Cover({ info, waiting, joining }: { info: MatchInfo | null; waiting: readonly number[]; joining: string }) {
  const { h } = useArtView();
  if (!info) {
    return (
      <div className="fp-loading fp-center" role="status">
        <PixelText text={joining} font="header" color={C.accent} />
      </div>
    );
  }
  return (
    <div className="fp-loading fp-center">
      <div className="fp-loadbox">
        <div className="fp-maprow">
          <MapThumb mapId={info.mapId} size={h < 220 ? 32 : 56} />
          <div className="fp-col">
            <PixelText text={info.mapName} font="header" color={C.accent} />
            <PixelText text={`${modeName(info.settings.mode)}  ${info.players.length} players`} color={C.text} />
          </div>
        </div>
        <div className="fp-loadrows">
          {loadingRows(info, waiting).map((r) => (
            <Row key={r.id} r={r} />
          ))}
        </div>
        <div role="status">
          <PixelText text={loadingStatus(info, waiting)} color={C.white} />
        </div>
        <PixelText text={loadingTip(info)} color={C.dim} maxW={FORM_TEXT_W} />
      </div>
    </div>
  );
}

const STATE: Record<LoadingRow['state'], { text: string; color: string }> = {
  bot: { text: 'Bot', color: C.dim },
  ready: { text: 'Ready', color: C.green },
  loading: { text: 'Loading', color: C.accent },
};

function Row({ r }: { r: LoadingRow }) {
  const s = STATE[r.state];
  return (
    <div className={`fp-slot${r.you ? ' fp-slot-me' : ''}`}>
      <Swatch color={r.color} />
      <span className="fp-slot-name">
        <PixelText text={r.name.slice(0, 20)} color={r.you ? C.accent : C.white} />
        <PixelText text={r.team ? `${r.team}  ${r.faction}` : r.faction} color={C.dim} />
      </span>
      <span className="fp-slot-state">
        <PixelText text={s.text} color={s.color} />
      </span>
    </div>
  );
}
