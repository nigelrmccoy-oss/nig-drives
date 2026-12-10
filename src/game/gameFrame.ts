import type { Input } from './input/Input';
import type { HUD } from './ui/HUD';
import type { DrivePanel } from './ui/DrivePanel';
import { nav } from './nav/route';

export interface GameFrameHost {
  input: Input;
  hud: HUD;
  drivePanel: DrivePanel;
  autopilotOn: boolean;
  simSpeed: number;
  toggleAutopilot(): void;
  cycleAutopilotProfile(): void;
}

export function handlePanelKeys(g: GameFrameHost): void {
  if (g.input.consumePanelToggle()) g.drivePanel.toggle();
  if (g.input.consumeAutopilotToggle()) {
    g.toggleAutopilot();
    if (!g.autopilotOn) g.simSpeed = Math.min(g.simSpeed, 16);
  }
  if (g.input.consumeAutopilotProfile()) g.cycleAutopilotProfile();
}

export function handleSimSpeedKeys(g: GameFrameHost): void {
  if (g.input.consumeSimFaster()) {
    g.simSpeed = Math.min(g.simSpeed * 2, g.autopilotOn && nav.active ? 64 : 16);
    g.hud.setStatus(`Sim speed ${g.simSpeed}×`);
  }
  if (g.input.consumeSimSlower()) {
    g.simSpeed = Math.max(g.simSpeed / 2, 1);
    if (g.simSpeed > 16 && !g.autopilotOn && !nav.active) g.simSpeed = 16;
    g.hud.setStatus(`Sim speed ${g.simSpeed}×`);
  }
}
