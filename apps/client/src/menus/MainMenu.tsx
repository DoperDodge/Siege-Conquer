// Main menu (§18.8): Play (online, M2) · Skirmish · Tutorial · Profile · Settings.
import { Button, C, Panel, PixelText } from './pixel';

export interface MainMenuProps {
  onSkirmish: () => void;
  onSettings: () => void;
}

export function MainMenu({ onSkirmish, onSettings }: MainMenuProps) {
  return (
    <div className="fp-screen fp-center">
      <div className="fp-title">
        <PixelText text="FALLPOINT" font="header" mul={3} color={C.accent} shadow={C.orange} />
        <PixelText text="Battle royale RTS" color={C.dim} />
      </div>
      <Panel className="fp-menu">
        <Button label="Play online" note="Coming in M2" disabled wide />
        <Button label="Skirmish" onClick={onSkirmish} primary wide autoFocus />
        <Button label="Tutorial" note="Coming soon" disabled wide />
        <Button label="Profile" note="Coming soon" disabled wide />
        <Button label="Settings" onClick={onSettings} wide />
      </Panel>
      <PixelText text="M1 offline sandbox" color={C.edge} className="fp-footer" />
    </div>
  );
}
