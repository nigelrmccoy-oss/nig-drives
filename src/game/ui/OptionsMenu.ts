import { cacheStats, clearMapCache, hasDiskCache, setDiskCapGb } from '../map/OverpassCache';
import { cityCacheStatus, clearCityCache, formatCityCache } from '../map/CityCache';
import { CITIES, DEFAULT_CITY_ID } from '../cities';
import { loadSettings, saveSettings } from '../save/settings';
import {
  ACTION_LABELS,
  DEFAULT_BINDINGS,
  flattenBindings,
  bindingsFromSettings,
  type InputAction,
} from '../input/bindings';
import {
  PAD_ACTIONS,
  PAD_ACTION_LABELS,
  DEFAULT_PAD_BINDINGS,
  assignPadBinding,
  padActionAcceptsButton,
  padBindingsFromSettings,
  padCapture,
  padInputLabel,
  type PadAction,
  type PadBindingsMap,
  type PadInput,
} from '../input/padBindings';
import type { QualityLevel } from '../visuals/Quality';
import { QUALITY, saveQualityLevel } from '../visuals/Quality';

const REBINDABLE: InputAction[] = [
  'throttle', 'brake', 'steer_left', 'steer_right', 'handbrake', 'clutch',
  'shift_up', 'shift_down', 'auto_selector', 'camera', 'weather', 'time',
  'time_pause', 'assists', 'telemetry', 'imagery', 'map', 'autopilot', 'autopilot_profile', 'pause',
  'sim_slower', 'sim_faster', 'slew', 'slew_up', 'slew_down', 'slew_slower', 'slew_faster',
];

export class OptionsMenu {
  private root: HTMLElement;
  private visible = false;
  private listening: InputAction | null = null;
  private flat: Record<string, string>;
  /** v1.5.0c gamepad rebinding state. */
  private padMap: PadBindingsMap;
  private padListening: PadAction | null = null;
  private padPhase: 'listen' | 'release' = 'listen';
  private padBase: { axes: number[]; buttons: boolean[] } | null = null;
  private padRaf = 0;
  private padReleaseUntil = 0;
  private padNote = '';
  onClose: (() => void) | null = null;
  onBindingsChanged: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    const s = loadSettings();
    this.flat = { ...flattenBindings(bindingsFromSettings(s.bindings)), ...(s.bindings || {}) };
    this.padMap = padBindingsFromSettings(s.padBindings);
    this.root = document.createElement('div');
    this.root.id = 'options-menu';
    this.root.className = 'overlay-menu hidden';
    parent.appendChild(this.root);
  }

  show(): void {
    this.visible = true;
    this.padMap = padBindingsFromSettings(loadSettings().padBindings);
    this.padNote = '';
    this.root.classList.remove('hidden');
    this.render();
  }
  hide(): void {
    this.visible = false;
    this.listening = null;
    this.stopPadListen();
    this.root.classList.add('hidden');
  }
  isVisible(): boolean {
    return this.visible;
  }

  private render(): void {
    const scrollTop = this.root.querySelector('.options-card')?.scrollTop ?? 0;
    const s = loadSettings();
    const timeMode = s.timeMode === 'real' || s.timeMode === 'set' ? s.timeMode : 'cycle';
    this.root.innerHTML = `
      <div class="menu-card options-card">
        <h2>Options</h2>
        <nav class="options-sections" aria-label="Options sections">
          ${['Graphics', 'Units', 'Audio', 'Map', 'Keyboard', 'Gamepad'].map((name) => `<button type="button" data-section="${name.toLowerCase()}">${name}</button>`).join('')}
        </nav>
        <p class="hint-line">Global — shared across all drivers. Xbox pad + keyboard defaults unchanged until you rebind.</p>

        <div class="section-label" id="opt-section-graphics" tabindex="-1">Graphics</div>
        <div class="choice-row" id="opt-quality">
          ${(['low', 'medium', 'high', 'ultra'] as QualityLevel[]).map((q) => `
            <button type="button" class="choice ${s.quality===q?'selected':''}" data-quality="${q}"><strong>${QUALITY[q].label}</strong></button>`).join('')}
        </div>

        <div class="section-label" id="opt-section-time">Time &amp; weather</div>
        <div class="choice-row" id="opt-time-mode">
          ${([['cycle', 'Cycle', "Today's day/night cycle"], ['real', 'Real time', 'Clock time where you drive'], ['set', 'Set time', 'Pick a clock time']] as const).map(([mode, label, note]) => `
            <button type="button" class="choice ${timeMode === mode ? 'selected' : ''}" data-time-mode="${mode}"><strong>${label}</strong><span>${note}</span></button>`).join('')}
        </div>
        ${timeMode === 'set' ? `<div class="choice-row" style="grid-template-columns:1fr"><label class="opt-slider">Clock time <input type="time" id="opt-set-time" value="${minutesToTime(s.setTimeMinutes ?? 720)}"/></label></div>` : ''}
        <div class="choice-row" id="opt-live-weather">
          <label class="opt-slider"><input type="checkbox" id="opt-live-weather-cb" ${s.useLiveWeather ? 'checked' : ''}/> Live weather</label>
        </div>
        <p class="hint-line">Live weather (off by default) uses Environment Canada GeoMet / api.weather.gov.</p>

        <div class="section-label" id="opt-section-units" tabindex="-1">Units</div>
        <div class="choice-row">
          <button type="button" class="choice ${s.units.speed==='kmh'?'selected':''}" data-speed="kmh"><strong>km/h</strong></button>
          <button type="button" class="choice ${s.units.speed==='mph'?'selected':''}" data-speed="mph"><strong>mph</strong></button>
          <button type="button" class="choice ${s.units.temp==='c'?'selected':''}" data-temp="c"><strong>°C</strong></button>
          <button type="button" class="choice ${s.units.temp==='f'?'selected':''}" data-temp="f"><strong>°F</strong></button>
        </div>

        <div class="section-label" id="opt-section-audio" tabindex="-1">Audio (0–100)</div>
        <div class="choice-row" style="grid-template-columns:1fr">
          <label class="opt-slider">Master <input type="range" min="0" max="100" value="${Math.round(s.audio.master*100)}" data-audio="master"/></label>
          <label class="opt-slider">Engine <input type="range" min="0" max="100" value="${Math.round(s.audio.engine*100)}" data-audio="engine"/></label>
          <label class="opt-slider">UI <input type="range" min="0" max="100" value="${Math.round(s.audio.ui*100)}" data-audio="ui"/></label>
        </div>

        <div class="section-label" id="opt-section-map" tabindex="-1">Self-growing map</div>
        <p id="opt-cache-info">Reading cached map…</p>
        <p class="hint-line">Real OSM roads and open elevation stay until you clear them. Browser quota applies. Imagery uses HTTP caching only.</p>
        <div class="choice-row"><button type="button" class="choice ${s.aerialOnStart ? 'selected' : ''}" data-aerial="1"><strong>Aerial on at start</strong><span>Ontario imagery or Bing via Cesium ion</span></button><button type="button" class="choice ${s.aerialOnStart ? '' : 'selected'}" data-aerial="0"><strong>Aerial off at start</strong><span>I toggles it while driving</span></button></div>
        <button type="button" id="opt-clear-map">Clear map cache…</button>
        <p class="hint-line" id="opt-city-cache">Checking selected city cache…</p>
        <button type="button" id="opt-clear-city" class="secondary-btn">Clear city cache…</button>
        <div class="choice-row"><button type="button" class="choice ${s.realisticFuel ? 'selected' : ''}" data-realistic-fuel="1"><strong>Realistic fuel/charge</strong><span>Tank or battery from real specs (ESTIMATE if unsourced); running out stops the car; refuel/recharge at mapped stations.</span></button><button type="button" class="choice ${s.realisticFuel ? '' : 'selected'}" data-realistic-fuel="0"><strong>Unlimited fuel</strong><span>Never run out</span></button></div>
        ${hasDiskCache() ? `<div class="choice-row" id="opt-map-cap">${[8, 16, 32, 64, 0].map((gb) => `<button type="button" class="choice ${(s.mapCapGb ?? 16) === gb ? 'selected' : ''}" data-mapcap="${gb}"><strong>${gb === 0 ? 'Unlimited' : gb + ' GB'}</strong><span>Disk limit</span></button>`).join('')}</div>` : ''}
        <div class="section-label" id="opt-section-keyboard" tabindex="-1">Key binds (click, then press a key)</div>
        <div class="choice-row variants pack-list" id="opt-binds">
          ${REBINDABLE.map((a) => {
            const code = this.flat[a] || DEFAULT_BINDINGS[a].keys[0];
            const listening = this.listening === a ? 'selected' : '';
            return `<button type="button" class="choice ${listening}" data-bind="${a}">
              <strong>${ACTION_LABELS[a]}</strong>
              <span>${this.listening===a ? 'Press a key…' : code}</span>
            </button>`;
          }).join('')}
        </div>
        <div class="choice-row">
          <button type="button" class="choice" id="opt-reset-binds"><strong>Reset binds</strong><span>Restore keyboard defaults</span></button>
        </div>

        <div class="section-label" id="opt-section-gamepad" tabindex="-1">Gamepad binds (click, then press a button or move a stick / trigger)</div>
        <p class="hint-line" id="opt-pad-status">${this.padStatusLine()}</p>
        <div class="choice-row" id="opt-pad-pick">${this.padPickButtons()}</div>
        <div class="choice-row" style="grid-template-columns:1fr"><label class="opt-slider">Steer deadzone <input type="range" min="0" max="30" value="${Math.round((s.steerDeadzone ?? 0.08) * 100)}" data-steer="steerDeadzone"/></label><label class="opt-slider">Steer sensitivity <input type="range" min="50" max="200" value="${Math.round((s.steerSensitivity ?? 1) * 100)}" data-steer="steerSensitivity"/></label></div>
        <div class="choice-row variants pack-list" id="opt-pad-binds">
          ${PAD_ACTIONS.map((a) => {
            const on = this.padListening === a;
            const prompt = a === 'steer' ? 'Push the stick LEFT…' : 'Press a button / move an axis…';
            return `<button type="button" class="choice ${on ? 'selected' : ''}" data-padbind="${a}">
              <strong>${PAD_ACTION_LABELS[a]}</strong>
              <span>${on ? prompt : padInputLabel(this.padMap[a], a)}</span>
            </button>`;
          }).join('')}
        </div>
        <div class="choice-row">
          <button type="button" class="choice" id="opt-reset-pad"><strong>Reset gamepad</strong><span>Restore Xbox standard layout</span></button>
          <button type="button" class="choice selected" id="opt-close"><strong>Done</strong><span>Save &amp; close</span></button>
        </div>
      </div>`;

    void cacheStats().then(s => {
      const label = this.root.querySelector('#opt-cache-info');
      if (label) label.textContent = `${s.count} tiles / records · ${(s.bytes / 1048576).toFixed(1)} MiB · ${s.notice || 'saved permanently (subject to browser storage policy)'}`;
    }).catch(() => { const label = this.root.querySelector('#opt-cache-info'); if (label) label.textContent = 'Map storage unavailable'; });
    const cityId = loadSettings().lastCityId;
    const city = CITIES.find((c) => c.id === cityId) ?? CITIES.find((c) => c.id === DEFAULT_CITY_ID)!;
    const showCity = () => cityCacheStatus(city).then((st) => {
      const label = this.root.querySelector('#opt-city-cache');
      if (label) label.textContent = formatCityCache(city, st) + ' (within 6 km of the spawn)';
    }).catch(() => { const label = this.root.querySelector('#opt-city-cache'); if (label) label.textContent = 'City cache unavailable'; });
    void showCity();
    this.root.querySelector('#opt-clear-city')?.addEventListener('click', () => {
      if (!confirm('Clear cached roads, terrain and imagery for ' + city.name + ' only? Other cities stay cached.')) return;
      void clearCityCache(city).then((n) => {
        const label = this.root.querySelector('#opt-city-cache');
        if (label) label.textContent = 'Removed ' + n + ' cached tiles for ' + city.name;
        void cacheStats().then((s) => {
          const info = this.root.querySelector('#opt-cache-info');
          if (info) info.textContent = s.count + ' tiles / records · ' + (s.bytes / 1048576).toFixed(1) + ' MiB · ' + (s.notice || 'saved permanently (subject to browser storage policy)');
        });
        window.setTimeout(() => void showCity(), 1500);
      });
    });
    this.root.querySelector('#opt-clear-map')?.addEventListener('click', () => {
      if (confirm('Clear ALL saved roads and elevation? Offline areas will need downloading again.')) void clearMapCache().then(() => this.render());
    });
    this.root.querySelectorAll('[data-mapcap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gb = Number((btn as HTMLElement).dataset.mapcap);
        saveSettings({ mapCapGb: gb });
        void setDiskCapGb(gb);
        this.render();
      });
    });
    this.root.querySelectorAll('[data-aerial]').forEach((btn) => {
      btn.addEventListener('click', () => {
        saveSettings({ aerialOnStart: (btn as HTMLElement).dataset.aerial === '1' });
        this.render();
      });
    });
    this.root.querySelectorAll('[data-time-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.timeMode;
        if (mode === 'cycle' || mode === 'real' || mode === 'set') saveSettings({ timeMode: mode });
        this.render();
      });
    });
    this.root.querySelector('#opt-set-time')?.addEventListener('change', (ev) => {
      const v = (ev.target as HTMLInputElement).value;
      const m = /^(\d{1,2}):(\d{2})$/.exec(v);
      if (!m) return;
      const mins = Math.min(1439, Math.max(0, Number(m[1]) * 60 + Number(m[2])));
      saveSettings({ setTimeMinutes: mins });
    });
    this.root.querySelector('#opt-live-weather-cb')?.addEventListener('change', (ev) => {
      saveSettings({ useLiveWeather: (ev.target as HTMLInputElement).checked });
    });
    this.root.querySelectorAll('[data-realistic-fuel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        saveSettings({ realisticFuel: (btn as HTMLElement).dataset.realisticFuel === '1' });
        this.render();
      });
    });
    const card = this.root.querySelector<HTMLElement>('.options-card');
    if (card) card.scrollTop = scrollTop;
    this.root.querySelectorAll<HTMLButtonElement>('[data-section]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const section = this.root.querySelector<HTMLElement>(`#opt-section-${btn.dataset.section}`);
        section?.scrollIntoView({ block: 'start' });
        section?.focus({ preventScroll: true });
      });
    });
    this.root.querySelectorAll('[data-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = (btn as HTMLElement).dataset.quality as QualityLevel;
        saveQualityLevel(q);
        saveSettings({ quality: q });
        this.render();
      });
    });
    this.root.querySelectorAll('[data-speed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const speed = (btn as HTMLElement).dataset.speed as 'kmh' | 'mph';
        saveSettings({ units: { ...loadSettings().units, speed } });
        this.render();
      });
    });
    this.root.querySelectorAll('[data-temp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const temp = (btn as HTMLElement).dataset.temp as 'c' | 'f';
        saveSettings({ units: { ...loadSettings().units, temp } });
        this.render();
      });
    });
    this.root.querySelectorAll('[data-audio]').forEach((el) => {
      el.addEventListener('input', () => {
        const key = (el as HTMLInputElement).dataset.audio as 'master' | 'engine' | 'ui';
        const v = Number((el as HTMLInputElement).value) / 100;
        const audio = { ...loadSettings().audio, [key]: v };
        saveSettings({ audio });
      });
    });
    this.root.querySelectorAll('[data-padpick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        saveSettings({ padIndex: Number((btn as HTMLElement).dataset.padpick) });
        this.render();
      });
    });
    this.root.querySelectorAll('[data-padbind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = (btn as HTMLElement).dataset.padbind as PadAction;
        if (this.padListening === a) this.stopPadListen();
        else this.startPadListen(a);
        this.render();
      });
    });
    this.root.querySelectorAll('[data-steer]').forEach((el) => {
      el.addEventListener('input', () => {
        const v = Number((el as HTMLInputElement).value) / 100;
        if ((el as HTMLInputElement).dataset.steer === 'steerDeadzone') saveSettings({ steerDeadzone: v });
        else saveSettings({ steerSensitivity: v });
      });
    });
    this.root.querySelector('#opt-reset-pad')?.addEventListener('click', () => {
      this.stopPadListen();
      this.padMap = structuredClone(DEFAULT_PAD_BINDINGS);
      saveSettings({ padBindings: undefined });
      this.padNote = 'Gamepad reset to the Xbox standard layout.';
      this.onBindingsChanged?.();
      this.render();
    });
    this.root.querySelectorAll('[data-bind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stopPadListen();
        this.listening = (btn as HTMLElement).dataset.bind as InputAction;
        this.render();
      });
    });
    this.root.querySelector('#opt-reset-binds')?.addEventListener('click', () => {
      this.flat = flattenBindings(structuredClone(DEFAULT_BINDINGS));
      saveSettings({ bindings: this.flat });
      this.onBindingsChanged?.();
      this.render();
    });
    this.root.querySelector('#opt-close')?.addEventListener('click', () => {
      saveSettings({ bindings: this.flat });
      this.onBindingsChanged?.();
      this.hide();
      this.onClose?.();
    });
  }

  /** Call from a capturing keydown while listening. */
  handleRebindKey(code: string): boolean {
    if (this.padListening && this.padPhase === 'listen' && code === 'Escape') {
      this.stopPadListen();
      this.render();
      return true;
    }
    if (!this.listening) return false;
    if (code === 'Escape') {
      this.listening = null;
      this.render();
      return true;
    }
    this.flat[this.listening] = code;
    this.listening = null;
    saveSettings({ bindings: this.flat });
    this.onBindingsChanged?.();
    this.render();
    return true;
  }

  private padPickButtons(): string {
    const want = loadSettings().padIndex ?? -1;
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? [...navigator.getGamepads()].filter((p): p is Gamepad => !!p && p.connected) : [];
    const auto = `<button type="button" class="choice ${want < 0 ? 'selected' : ''}" data-padpick="-1"><strong>Auto</strong><span>First connected pad</span></button>`;
    return auto + pads.map((p) => `<button type="button" class="choice ${want === p.index ? 'selected' : ''}" data-padpick="${p.index}"><strong>Pad ${p.index + 1}</strong><span>${escapeHtml(p.id.slice(0, 40))}</span></button>`).join('');
  }

  private padStatusLine(): string {
    const pad = firstPad();
    const who = pad ? `Pad: ${escapeHtml(pad.id.slice(0, 60))}${pad.mapping === 'standard' ? '' : ' (non-standard mapping)'}` : 'No gamepad detected — press any pad button to wake it.';
    return `${who}${this.padNote ? ' · ' + escapeHtml(this.padNote) : ''} · Global, all drivers. Esc cancels.`;
  }

  private startPadListen(a: PadAction): void {
    this.listening = null;
    this.padListening = a;
    this.padPhase = 'listen';
    this.padBase = null;
    this.padNote = '';
    padCapture.active = true;
    cancelAnimationFrame(this.padRaf);
    this.padRaf = requestAnimationFrame(this.padFrame);
  }

  private stopPadListen(): void {
    this.padListening = null;
    this.padPhase = 'listen';
    this.padBase = null;
    padCapture.active = false;
    cancelAnimationFrame(this.padRaf);
    this.padRaf = 0;
  }

  private snapshot(pad: Gamepad): { axes: number[]; buttons: boolean[] } {
    return { axes: [...pad.axes], buttons: pad.buttons.map((b) => b.pressed || b.value > 0.5) };
  }

  /** Capture loop: only runs while a pad row is listening (or waiting for the captured input to be let go). */
  private padFrame = (): void => {
    const pad = firstPad();
    const now = performance.now();
    if (this.padPhase === 'release') {
      const base = this.padBase;
      const settled =
        !pad || !base ||
        (pad.buttons.every((b, i) => !(b.pressed || b.value > 0.5) || base.buttons[i]) &&
          pad.axes.every((v, i) => Math.abs(v - (base.axes[i] ?? 0)) < 0.25));
      if (settled || now > this.padReleaseUntil) {
        this.stopPadListen();
        return;
      }
      this.padRaf = requestAnimationFrame(this.padFrame);
      return;
    }
    const action = this.padListening;
    if (!action) return this.stopPadListen();
    if (!pad) {
      this.padRaf = requestAnimationFrame(this.padFrame);
      return;
    }
    if (!this.padBase) {
      this.padBase = this.snapshot(pad);
      this.padRaf = requestAnimationFrame(this.padFrame);
      return;
    }
    const base = this.padBase;
    let got: PadInput | null = null;
    if (padActionAcceptsButton(action)) {
      for (let i = 0; i < pad.buttons.length; i++) {
        const b = pad.buttons[i];
        if ((b.pressed || b.value > 0.5) && !base.buttons[i]) {
          got = { kind: 'button', index: i };
          break;
        }
      }
    }
    if (!got) {
      for (let i = 0; i < pad.axes.length; i++) {
        const d = pad.axes[i] - (base.axes[i] ?? 0);
        if (Math.abs(d) > 0.5) {
          const dir: 1 | -1 = d > 0 ? 1 : -1;
          const full = action !== 'steer' && Math.abs(base.axes[i] ?? 0) > 0.8 && Math.sign(base.axes[i]) === -dir;
          got = full ? { kind: 'axis', index: i, dir, full: true } : { kind: 'axis', index: i, dir };
          break;
        }
      }
    }
    if (!got) {
      this.padRaf = requestAnimationFrame(this.padFrame);
      return;
    }
    const cleared = assignPadBinding(this.padMap, action, got);
    saveSettings({ padBindings: { ...this.padMap } });
    this.padNote = cleared.length
      ? `${PAD_ACTION_LABELS[action]} → ${padInputLabel(got, action)}; cleared ${cleared.map((c) => PAD_ACTION_LABELS[c]).join(', ')} (was on the same input)`
      : `${PAD_ACTION_LABELS[action]} → ${padInputLabel(got, action)}`;
    this.onBindingsChanged?.();
    // Keep the game's pad reader muted until the captured control is let go, so it doesn't fire on resume.
    this.padListening = null;
    this.padPhase = 'release';
    this.padReleaseUntil = now + 2000;
    this.render();
    this.padRaf = requestAnimationFrame(this.padFrame);
  };
}

function firstPad(): Gamepad | null {
  const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
  const want = loadSettings().padIndex ?? -1;
  for (const p of pads) if (p && p.connected && (want < 0 || p.index === want)) return p;
  for (const p of pads) if (p && p.connected) return p;
  return null;
}

function escapeHtml(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function minutesToTime(mins: number): string {
  const m = Math.min(1439, Math.max(0, Math.round(Number.isFinite(mins) ? mins : 720)));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}
