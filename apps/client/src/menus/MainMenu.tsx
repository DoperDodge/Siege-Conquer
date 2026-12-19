// Main menu (§18.8): Play online (Quick Play · Browse Lobbies · Create Lobby · Join by Code) · Skirmish ·
// Tutorial · Profile · Settings, and the Rejoin match banner when a seat can be taken back (§22.4).
import type { OnlineService, OnlineState } from '../net/online';
import { RejoinBanner } from './onlineWidgets';
import { Button, C, Panel, PixelText, useArtView } from './pixel';

export interface MainMenuProps {
  svc: OnlineService;
  st: OnlineState;
  onPlayOnline: () => void;
  onSkirmish: () => void;
  onSettings: () => void;
}

export function MainMenu({ svc, st, onPlayOnline, onSkirmish, onSettings }: MainMenuProps) {
  const view = useArtView();
  // The logo is 3× on desktop; phones (narrow portrait, short landscape) get 2× so it fits beside the menu.
  const logo = view.w >= 250 && view.h >= 200 ? 3 : 2;
  return (
    <div className="fp-screen fp-center">
      <div className="fp-title">
        <PixelText text="FALLPOINT" font="header" mul={logo} color={C.accent} shadow={C.orange} nowrap />
        <PixelText text="Battle royale RTS" color={C.dim} />
      </div>
      <RejoinBanner svc={svc} st={st} />
      <Panel className="fp-menu">
        <Button label="Play online" note="Quick Play, lobbies, codes" onClick={onPlayOnline} primary wide autoFocus />
        <Button label="Skirmish" note="Versus AI" onClick={onSkirmish} wide />
        <Button label="Tutorial" note="Coming soon" disabled wide />
        <Button label="Profile" note="Coming soon" disabled wide />
        <Button label="Settings" onClick={onSettings} wide />
      </Panel>
      <PixelText text="Alpha" color={C.edge} className="fp-footer" />
    </div>
  );
}
