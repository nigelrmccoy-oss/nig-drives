export interface DrivePanelActions {
  planRoute(query: string): void;
  clearRoute(): void;
  toggleAutopilot(): void;
  cycleProfile(): void;
  setMinimapSize(px: number): void;
  simSpeed(dir: 1 | -1): void;
}

export class DrivePanel {
  private root: HTMLDivElement;
  private navEl: HTMLDivElement;
  private statsEl: HTMLDivElement;
  private apBtn: HTMLButtonElement;
  private profileBtn: HTMLButtonElement;
  private destInput: HTMLInputElement;
  private open = false;

  constructor(parent: HTMLElement, actions: DrivePanelActions, minimapSize: number) {
    this.root = document.createElement('div');
    this.root.id = 'drive-panel';
    this.root.style.position = 'fixed';
    this.root.style.left = '14px';
    this.root.style.top = '50%';
    this.root.style.transform = 'translateY(-50%)';
    this.root.style.width = '300px';
    this.root.style.maxHeight = '80vh';
    this.root.style.overflow = 'auto';
    this.root.style.background = 'rgba(10,12,16,0.9)';
    this.root.style.color = '#e8d5b0';
    this.root.style.border = '1px solid rgba(201,163,106,0.55)';
    this.root.style.borderRadius = '6px';
    this.root.style.padding = '10px 12px';
    this.root.style.font = '13px system-ui,sans-serif';
    this.root.style.zIndex = '60';
    this.root.style.display = 'none';

    this.root.addEventListener('click', (e) => e.stopPropagation());
    this.root.addEventListener('mousedown', (e) => e.stopPropagation());
    this.root.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

    // Header
    const header = document.createElement('div');
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.marginBottom = '8px';

    const title = document.createElement('div');
    title.textContent = 'Drive panel (Tab)';
    title.style.fontWeight = '600';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.style.margin = '0';
    closeBtn.style.padding = '3px 8px';
    closeBtn.style.cursor = 'pointer';
    closeBtn.addEventListener('click', () => this.setVisible(false));

    header.append(title, closeBtn);
    this.root.append(header);

    // Navigation section
    const navSection = document.createElement('div');
    const navTitle = document.createElement('div');
    navTitle.textContent = 'Navigation';
    navTitle.style.marginTop = '8px';
    navTitle.style.fontWeight = '600';
    navTitle.style.color = '#c9a36a';

    this.destInput = document.createElement('input');
    this.destInput.type = 'text';
    this.destInput.placeholder = 'Destination: address or place';
    this.destInput.style.width = '100%';
    this.destInput.style.marginBottom = '4px';
    this.destInput.style.padding = '4px';
    this.destInput.style.background = 'rgba(20,22,26,0.7)';
    this.destInput.style.color = '#e8d5b0';
    this.destInput.style.border = '1px solid rgba(201,163,106,0.55)';
    this.destInput.style.borderRadius = '3px';

    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.textContent = 'Go';
    goBtn.style.margin = '4px 6px 0 0';
    goBtn.style.padding = '3px 8px';
    goBtn.style.cursor = 'pointer';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.textContent = 'Clear route';
    clearBtn.style.margin = '4px 6px 0 0';
    clearBtn.style.padding = '3px 8px';
    clearBtn.style.cursor = 'pointer';

    this.navEl = document.createElement('div');
    this.navEl.textContent = 'No route';
    this.navEl.style.marginTop = '4px';
    this.navEl.style.fontSize = '12px';

    goBtn.addEventListener('click', () => {
      const q = this.destInput.value.trim();
      if (q) {
        actions.planRoute(q);
        this.destInput.blur();
      }
    });

    clearBtn.addEventListener('click', () => actions.clearRoute());

    this.destInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = this.destInput.value.trim();
        if (q) {
          actions.planRoute(q);
          this.destInput.blur();
        }
      } else if (e.key === 'Escape') {
        this.destInput.blur();
      }
    });

    navSection.append(navTitle, this.destInput, goBtn, clearBtn, this.navEl);
    this.root.append(navSection);

    // Autopilot section
    const apSection = document.createElement('div');
    const apTitle = document.createElement('div');
    apTitle.textContent = 'Autopilot';
    apTitle.style.marginTop = '8px';
    apTitle.style.fontWeight = '600';
    apTitle.style.color = '#c9a36a';

    this.apBtn = document.createElement('button');
    this.apBtn.type = 'button';
    this.apBtn.style.margin = '4px 6px 0 0';
    this.apBtn.style.padding = '3px 8px';
    this.apBtn.style.cursor = 'pointer';

    this.profileBtn = document.createElement('button');
    this.profileBtn.type = 'button';
    this.profileBtn.style.margin = '4px 6px 0 0';
    this.profileBtn.style.padding = '3px 8px';
    this.profileBtn.style.cursor = 'pointer';

    this.apBtn.addEventListener('click', () => actions.toggleAutopilot());
    this.profileBtn.addEventListener('click', () => actions.cycleProfile());

    apSection.append(apTitle, this.apBtn, this.profileBtn);
    this.root.append(apSection);

    // Car section
    const carSection = document.createElement('div');
    const carTitle = document.createElement('div');
    carTitle.textContent = 'Car';
    carTitle.style.marginTop = '8px';
    carTitle.style.fontWeight = '600';
    carTitle.style.color = '#c9a36a';

    this.statsEl = document.createElement('div');
    this.statsEl.style.marginTop = '4px';
    this.statsEl.style.fontSize = '12px';

    carSection.append(carTitle, this.statsEl);
    this.root.append(carSection);

    // Map section
    const mapSection = document.createElement('div');
    const mapTitle = document.createElement('div');
    mapTitle.textContent = 'Map';
    mapTitle.style.marginTop = '8px';
    mapTitle.style.fontWeight = '600';
    mapTitle.style.color = '#c9a36a';

    const sizeLabel = document.createElement('div');
    sizeLabel.textContent = 'Minimap size';
    sizeLabel.style.marginBottom = '4px';

    const range = document.createElement('input');
    range.type = 'range';
    range.min = '96';
    range.max = '360';
    range.step = '12';
    range.value = String(minimapSize);
    range.style.width = '100%';
    range.style.marginBottom = '4px';

    range.addEventListener('input', () => {
      actions.setMinimapSize(Number(range.value));
    });

    mapSection.append(mapTitle, sizeLabel, range);
    this.root.append(mapSection);

    // Sim speed section
    const speedSection = document.createElement('div');
    const speedTitle = document.createElement('div');
    speedTitle.textContent = 'Sim speed';
    speedTitle.style.marginTop = '8px';
    speedTitle.style.fontWeight = '600';
    speedTitle.style.color = '#c9a36a';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.textContent = '−';
    minusBtn.style.margin = '4px 6px 0 0';
    minusBtn.style.padding = '3px 8px';
    minusBtn.style.cursor = 'pointer';

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.textContent = '+';
    plusBtn.style.margin = '4px 6px 0 0';
    plusBtn.style.padding = '3px 8px';
    plusBtn.style.cursor = 'pointer';

    const fastFwdBtn = document.createElement('button');
    fastFwdBtn.type = 'button';
    fastFwdBtn.textContent = 'Fast forward (long drive)';
    fastFwdBtn.style.margin = '4px 6px 0 0';
    fastFwdBtn.style.padding = '3px 8px';
    fastFwdBtn.style.cursor = 'pointer';
    fastFwdBtn.style.width = '100%';

    minusBtn.addEventListener('click', () => actions.simSpeed(-1));
    plusBtn.addEventListener('click', () => actions.simSpeed(1));
    fastFwdBtn.addEventListener('click', () => actions.simSpeed(1));

    speedSection.append(speedTitle, minusBtn, plusBtn, fastFwdBtn);
    this.root.append(speedSection);

    parent.append(this.root);
  }

  toggle(): void {
    this.setVisible(!this.open);
  }

  isOpen(): boolean {
    return this.open;
  }

  setVisible(v: boolean): void {
    this.open = v;
    this.root.style.display = v ? 'block' : 'none';
    if (!v) {
      this.destInput.blur();
    }
  }

  update(info: { stats: string[]; navText: string; autopilotOn: boolean; profileLabel: string }): void {
    if (!this.open) return;
    this.navEl.textContent = info.navText;
    this.statsEl.replaceChildren();
    for (const line of info.stats) {
      const div = document.createElement('div');
      div.textContent = line;
      this.statsEl.append(div);
    }
    this.apBtn.textContent = 'Autopilot: ' + (info.autopilotOn ? 'on' : 'off') + ' (O)';
    this.profileBtn.textContent = 'Profile: ' + info.profileLabel + ' (K)';
  }

  dispose(): void {
    this.root.remove();
  }
}
