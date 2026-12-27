import { CITIES, DEFAULT_CITY_ID } from '../cities';
import {
  BUS_VARIANT_IDS,
  EV_VARIANT_IDS,
  GOLF_ENGINE_IDS,
  PACK_VEHICLE_IDS,
  VEHICLE_SPECS,
  type VehicleId,
  type VehicleClass,
} from '../vehicles/Vehicle';
import { CATALOG_CARS } from '../../data/cars';
import type { TransmissionMode } from '../vehicles/Transmission';
import { QUALITY, loadQualityLevel, saveQualityLevel, type QualityLevel } from '../visuals/Quality';
import { ASSIST_LABELS, loadAssistPrefs, saveAssistPrefs, type AssistPrefs } from './assistPrefs';
import { openDyno } from './Dyno';
import { CarPreview } from './CarPreview';
import { openCredits } from './CreditsScreen';
import { loadCarCredits } from '../vehicles/CarModels';
import { MODEL3_LR_AWD } from '../physics/specs/model3LrAwd';
import {
  activeGarage,
  createDriver,
  getActiveDriver,
  listDrivers,
  renameDriver,
  saveActiveGarage,
  switchDriver,
} from '../save/drivers';
import { stockGarageCar } from '../save/garage';
import { loadSettings, saveSettings } from '../save/settings';
import { cityCacheStatus, formatCityCache } from '../map/CityCache';
import type { CompoundId } from '../save/types';
import { carBuildFromGarage, type CarBuild } from '../tuning/CarBuild';
import { COMPOUND_ORDER, COMPOUNDS } from '../tuning/compounds';
import { geocode as overpassGeocode, nominatimSearch } from '../nav/overpassSearch';

export interface StartSelection {
  vehicle: VehicleId;
  cityId: string;
  transmission: TransmissionMode;
  quality: QualityLevel;
  /** v1.4.0: ABS / TCS / stability switches. */
  assists: AssistPrefs;
  /** v1.5.0b: compiled from the active driver's garage car (tyres/parts/setup). */
  build?: CarBuild;
  startMode?: 'city' | 'home' | 'slew';
  destQuery?: string;
  /** Download & cache the area's roads, terrain and scenery before the drive opens. */
  preloadScenery?: boolean;
  /** v1.7: Continue: start where the last drive ended. */
  at?: { lat: number; lon: number; headingDeg?: number };
}

const CLASS_VARIANTS: Record<VehicleClass, { ids: VehicleId[]; label: string; first: VehicleId }> = {
  golf: { ids: GOLF_ENGINE_IDS, label: 'Engine', first: 'golf_20aba' },
  ev: { ids: EV_VARIANT_IDS, label: 'Motor', first: 'model3_lr_awd' },
  bus: { ids: BUS_VARIANT_IDS, label: 'Powertrain', first: 'bus_diesel' },
  pack: {
    ids: PACK_VEHICLE_IDS,
    label: 'Car (make · year)',
    first: PACK_VEHICLE_IDS[0] ?? 'dodge-viper-gts-1996',
  },
};

export class StartMenu {
  private root: HTMLElement;
  private vehicleClass: VehicleClass = 'golf';
  private vehicle: VehicleId = 'golf_20aba';
  private cityId = DEFAULT_CITY_ID;
  private preloadScenery = loadSettings().preloadScenery === true;
  private transmission: TransmissionMode = 'auto';
  private quality: QualityLevel = loadQualityLevel();
  private assists: AssistPrefs = loadAssistPrefs();
  private compound: CompoundId = 'all_season';
  private preview = new CarPreview();
  private startMode: 'city' | 'home' | 'slew' | 'continue' = 'city';
  private onStart: (sel: StartSelection) => void;
  onTune: ((id: VehicleId) => void) | null = null;
  onOptions: (() => void) | null = null;
  onTutorial: (() => void) | null = null;
  onCareer: (() => void) | null = null;

  constructor(parent: HTMLElement, onStart: (sel: StartSelection) => void) {
    this.onStart = onStart;
    // Pull global settings (shared across drivers); migrate legacy keys once.
    const settings = loadSettings();
    this.quality = settings.quality;
    this.assists = { ...settings.assistsDefault };
    if (settings.lastCityId && CITIES.some((c) => c.id === settings.lastCityId)) this.cityId = settings.lastCityId;
    // Ensure Driver 1 (etc.) exists and garage is seeded.
    getActiveDriver();
    this.root = document.createElement('div');
    this.root.id = 'menu';
    parent.appendChild(this.root);
    this.render();
  }

  /** v1.9.0: compact cache-status badge for the selected city. */
  private cacheBadgeSeq = 0;
  private refreshCacheBadge(): void {
    const el = this.root.querySelector('#city-cache-badge');
    const city = CITIES.find((c) => c.id === this.cityId);
    if (!el || !city) return;
    const seq = ++this.cacheBadgeSeq;
    el.textContent = 'Checking ' + city.name + ' cache…';
    cityCacheStatus(city)
      .then((s) => {
        const now = this.root.querySelector('#city-cache-badge');
        if (now && seq === this.cacheBadgeSeq) now.textContent = formatCityCache(city, s);
      })
      .catch(() => {
        const now = this.root.querySelector('#city-cache-badge');
        if (now && seq === this.cacheBadgeSeq) now.textContent = city.name + ' cache: unavailable';
      });
  }

  private render(): void {
    const variantIds = CLASS_VARIANTS[this.vehicleClass].ids;
    const variantLabel = CLASS_VARIANTS[this.vehicleClass].label;
    const ev = this.vehicleClass === 'ev';

    this.root.innerHTML = `
      <div class="menu-card">
        <h1>Nig Drives <span class="ver">v1.9.0</span></h1>
        <p class="tagline">v1.6.0: persistent map cache · gamepad rebinding · sight lines · 41-car pack · driver profiles (separate garage saves) · accurate terrain &amp; roads · real tyre &amp; drivetrain physics · assists (F1) · Telemetry+ (F2) · Dyno.</p>

        <div class="section-label">Driver profile</div>
        <p class="hint-line">Each driver is a separate save (garage cars, upgrades, setups, nicknames). Graphics and assists defaults stay shared.</p>
        <div class="choice-row" id="driver-choices">
          ${listDrivers()
            .map((d) => {
              const selected = d.id === getActiveDriver().id ? 'selected' : '';
              return `
            <button type="button" class="choice ${selected}" data-driver="${d.id}">
              <strong>${d.name}</strong>
              <span>${d.id === getActiveDriver().id ? 'Active save' : 'Switch to this save'}</span>
            </button>`;
            })
            .join('')}
        </div>
        <div class="choice-row driver-actions">
          <button type="button" class="choice" id="driver-new">
            <strong>New driver</strong>
            <span>Creates Driver ${listDrivers().length + 1} with a fresh garage</span>
          </button>
          <button type="button" class="choice" id="driver-rename">
            <strong>Rename</strong>
            <span>Change ${getActiveDriver().name}'s name</span>
          </button>
        </div>

        <div class="section-label">Vehicle</div>
        <div class="choice-row" id="class-choices">
          <button type="button" class="choice ${this.vehicleClass === 'golf' ? 'selected' : ''}" data-class="golf">
            <strong>VW Golf</strong>
            <span>Hatchback · pick an engine below</span>
          </button>
          <button type="button" class="choice ${ev ? 'selected' : ''}" data-class="ev">
            <strong>Tesla Model 3</strong>
            <span>Electric · dual motor · 0–100 in 4.4 s</span>
          </button>
          <button type="button" class="choice ${this.vehicleClass === 'bus' ? 'selected' : ''}" data-class="bus">
            <strong>City Bus</strong>
            <span>New Flyer style · diesel or hybrid</span>
          </button>
          <button type="button" class="choice ${this.vehicleClass === 'pack' ? 'selected' : ''}" data-class="pack">
            <strong>Car pack</strong>
            <span>41 checked cars · real gears / redline · sorted make · year</span>
          </button>
        </div>

        <div class="section-label">${variantLabel}</div>
        <div class="choice-row variants ${this.vehicleClass === 'pack' ? 'pack-list' : ''}" id="variant-choices">
          ${variantIds
            .map((id) => {
              const s = VEHICLE_SPECS[id];
              const selected = id === this.vehicle ? 'selected' : '';
              return `
            <button type="button" class="choice ${selected}" data-vehicle="${id}">
              <strong>${s.variantLabel}</strong>
              <span>${variantHint(id)}</span>
            </button>`;
            })
            .join('')}
        </div>

        <canvas id="car-preview" style="display:block;width:100%;max-width:480px;height:200px;margin:6px 0"></canvas>
        <div class="section-label">Tyres (active driver)</div>
        <div class="choice-row variants pack-list" id="tyre-choices">
          ${COMPOUND_ORDER.map((id) => {
            const c = COMPOUNDS[id];
            const selected = id === this.compound ? 'selected' : '';
            return `
            <button type="button" class="choice ${selected}" data-compound="${id}">
              <strong>${c.label}</strong>
              <span>dry ${c.mu.toFixed(2)} · wet ${c.wet.toFixed(2)} · snow ${c.snow.toFixed(2)}</span>
            </button>`;
          }).join('')}
        </div>

        <div class="section-label">Transmission</div>
        ${
          ev
            ? `<div class="choice-row" id="trans-choices">
          <button type="button" class="choice selected" disabled>
            <strong>Single-speed</strong>
            <span>9.03:1 reduction · no gears · G cycles P/R/N/D</span>
          </button>
        </div>`
            : `<div class="choice-row" id="trans-choices">
          <button type="button" class="choice ${this.transmission === 'auto' ? 'selected' : ''}" data-trans="auto">
            <strong>Auto</strong>
            <span>P/R/N/D · G cycles · shift points</span>
          </button>
          <button type="button" class="choice ${this.transmission === 'stick_seq' ? 'selected' : ''}" data-trans="stick_seq">
            <strong>Stick · Sequential</strong>
            <span>Q/E · 1–5/6 + R · clutch optional</span>
          </button>
          <button type="button" class="choice ${this.transmission === 'stick_h' ? 'selected' : ''}" data-trans="stick_h">
            <strong>Stick · H-pattern</strong>
            <span>1–6 / N / B=R · Q/E also</span>
          </button>
        </div>`
        }

        <div class="section-label">Assists</div>
        <div class="choice-row" id="assist-choices">
          ${(Object.keys(ASSIST_LABELS) as (keyof AssistPrefs)[])
            .map(
              (k) => `
            <button type="button" class="choice toggle ${this.assists[k] ? 'selected' : ''}" data-assist="${k}" aria-pressed="${this.assists[k]}">
              <strong>${ASSIST_LABELS[k].name}: ${this.assists[k] ? 'On' : 'Off'}</strong>
              <span>${ASSIST_LABELS[k].hint}</span>
            </button>`,
            )
            .join('')}
        </div>

        <div class="section-label">Graphics</div>
        <div class="choice-row" id="quality-choices">
          ${(['low', 'medium', 'high', 'ultra'] as QualityLevel[])
            .map(
              (q) => `
            <button type="button" class="choice ${q === this.quality ? 'selected' : ''}" data-quality="${q}">
              <strong>${QUALITY[q].label}</strong>
              <span>${qualityHint(q)}</span>
            </button>`,
            )
            .join('')}
        </div>

        <div class="section-label">Start city</div>
        <div class="city-default-note" style="font-size:0.8em;opacity:0.8;margin:-2px 0 6px">Default: Kitchener–Waterloo, Ontario</div>
        <div class="choice-row cities" id="city-choices">
          ${CITIES.map(
            (c) => `
            <button type="button" class="choice ${c.id === this.cityId ? 'selected' : ''}" data-city="${c.id}" aria-pressed="${c.id === this.cityId}">
              <strong>${c.name}${c.id === DEFAULT_CITY_ID ? ' · default' : ''}</strong>
              <span>${c.region}</span>
            </button>`,
          ).join('')}
        </div>

        <p id="model-credit" hidden style="margin:2px 0 6px;font-size:0.75em;opacity:0.5"></p>
        <div class="section-label">Start from</div>
        <div class="choice-row" id="start-choices">
          <button type="button" class="choice ${this.startMode === 'city' ? 'selected' : ''}" data-start="city">
            <strong>City</strong>
            <span>Start at the city centre</span>
          </button>
          <button type="button" class="choice ${this.startMode === 'home' ? 'selected' : ''}" data-start="home" ${loadSettings().home ? '' : 'disabled title="Set a home address first"'}>
            <strong>Home</strong>
            <span>Start at your saved home address</span>
          </button>
          <button type="button" class="choice ${this.startMode === 'continue' ? 'selected' : ''}" data-start="continue" ${loadSettings().lastDrive ? '' : 'disabled title="No saved drive yet"'}>
            <strong>Continue</strong>
            <span>${loadSettings().lastDrive ? 'Near ' + loadSettings().lastDrive!.label : 'Where your last drive ended'}</span>
          </button>
          <button type="button" class="choice ${this.startMode === 'slew' ? 'selected' : ''}" data-start="slew">
            <strong>Pick with slew</strong>
            <span>Fly to any spot on the map</span>
          </button>
        </div>
        <div class="input-row">
          <input type="text" id="home-input" placeholder="Home address" value="${loadSettings().home?.label ?? ''}">
          <button type="button" id="home-save">Save home</button>
        </div>
        <div class="input-row">
          <input type="text" id="dest-input" placeholder="Destination address (optional)">
        </div>
        <div id="dest-suggest" class="suggest-list" hidden></div>

        <div class="section-label">Scenery</div>
        <label class="preload-option" id="preload-option" style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid #3a4a6a;border-radius:8px;cursor:pointer;margin-bottom:8px">
          <input type="checkbox" id="preload-toggle" ${this.preloadScenery ? 'checked' : ''} style="margin-top:3px;width:18px;height:18px">
          <span><strong>Download &amp; cache scenery before driving</strong><br>
          <span style="font-size:0.82em;opacity:0.8">Waits until the selected area's roads, terrain and Ontario aerial imagery are saved to the local map cache, then opens the drive. You can skip if the map servers are slow.</span></span>
        </label>
        <p class="hint-line cache-badge" id="city-cache-badge" role="status" aria-live="polite" style="display:inline-block;margin:0 0 10px;padding:3px 10px;border:1px solid #3a4a6a;border-radius:999px;font-size:0.82em;opacity:0.9">Checking city cache…</p>

        <div class="menu-actions">
          <button type="button" id="start-btn">
            <strong>Free drive</strong><br>
            <small>Drive any car anywhere in Ontario</small>
          </button>
          <button type="button" id="tune-btn" class="secondary-btn">Tune / upgrades</button>
          <button type="button" id="options-btn" class="secondary-btn">Options</button>
          <button type="button" id="tut-btn" class="secondary-btn">Tutorial</button>
          <button type="button" id="career-btn" class="secondary-btn">
            <strong>Career</strong><br>
            <small>Win events, earn credits, buy cars <span style="opacity:0.6">(early, in progress)</span></small>
          </button>
          <button type="button" id="dyno-btn" class="secondary-btn">Dyno: ${VEHICLE_SPECS[this.vehicle].variantLabel}</button>
        </div>

        <p class="attribution">
          Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors (Overpass).
          Elevation: AWS Open Data Terrarium DEM. Not affiliated with Google — no Google Maps/Earth road data.
          Vehicles: CC 3D models where available, generated bodies otherwise; not affiliated with the makers named in the pack, Volkswagen, Tesla, New Flyer, or Grand River Transit. <button type="button" id="credits-link" style="background:none;border:0;padding:0;margin:0;color:inherit;font:inherit;font-size:0.8em;opacity:0.5;text-decoration:underline;cursor:pointer">Credits</button>
        </p>
        <p class="attribution" id="nominatim-attribution" hidden>
          Address search also uses Nominatim (OSMF policy: not for autocomplete).
        </p>
      </div>
    `;

    this.root.querySelectorAll('[data-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.vehicleClass = (btn as HTMLElement).dataset.class as VehicleClass;
        this.vehicle = CLASS_VARIANTS[this.vehicleClass].first;
        this.render();
      });
    });

    this.root.querySelectorAll('[data-driver]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).dataset.driver!;
        switchDriver(id);
        this.render();
      });
    });
    this.root.querySelector('#driver-new')?.addEventListener('click', () => {
      const suggested = `Driver ${listDrivers().length + 1}`;
      const name = window.prompt('Name for the new driver', suggested);
      if (name == null) return;
      const res = createDriver(name.trim() || suggested);
      if (!res.ok) window.alert(res.error || 'Could not create driver');
      this.render();
    });
    this.root.querySelector('#driver-rename')?.addEventListener('click', () => {
      const cur = getActiveDriver();
      const name = window.prompt('Rename driver', cur.name);
      if (name == null) return;
      const res = renameDriver(cur.id, name);
      if (!res.ok) window.alert(res.error || 'Could not rename');
      this.render();
    });

    this.root.querySelectorAll('[data-compound]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.compound = (btn as HTMLElement).dataset.compound as CompoundId;
        this.root.querySelectorAll('[data-compound]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });

    this.root.querySelectorAll('[data-vehicle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.vehicle = (btn as HTMLElement).dataset.vehicle as VehicleId;
        this.root.querySelectorAll('[data-vehicle]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        this.root.querySelector('#dyno-btn')!.textContent = `Dyno: ${VEHICLE_SPECS[this.vehicle].variantLabel}`;
        this.showPreview();
        this.showModelCredit();
      });
    });

    this.root.querySelectorAll('[data-assist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = (btn as HTMLElement).dataset.assist as keyof AssistPrefs;
        this.assists = { ...this.assists, [k]: !this.assists[k] };
        saveAssistPrefs(this.assists);
        saveSettings({ assistsDefault: { ...this.assists } });
        btn.classList.toggle('selected', this.assists[k]);
        btn.setAttribute('aria-pressed', String(this.assists[k]));
        btn.querySelector('strong')!.textContent = `${ASSIST_LABELS[k].name}: ${this.assists[k] ? 'On' : 'Off'}`;
      });
    });

    this.root.querySelectorAll('[data-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if ((btn as HTMLButtonElement).disabled) return;
        this.startMode = (btn as HTMLElement).dataset.start as 'city' | 'home' | 'slew' | 'continue';
        this.root.querySelectorAll('[data-start]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });
    this.root.querySelector('#dyno-btn')!.addEventListener('click', () => {
      openDyno(this.root, this.vehicle);
    });
    this.root.querySelector('#tune-btn')?.addEventListener('click', () => {
      this.persistBuildForVehicle(this.vehicle);
      this.onTune?.(this.vehicle);
    });
    this.root.querySelector('#options-btn')?.addEventListener('click', () => this.onOptions?.());
    this.root.querySelector('#tut-btn')?.addEventListener('click', () => this.onTutorial?.());
    this.root.querySelector('#career-btn')?.addEventListener('click', () => this.onCareer?.());
    this.showPreview();
    this.showModelCredit();
    this.root.querySelector('#credits-link')?.addEventListener('click', () => openCredits(this.root));

    this.root.querySelectorAll('[data-trans]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.transmission = (btn as HTMLElement).dataset.trans as TransmissionMode;
        this.root.querySelectorAll('[data-trans]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });

    this.root.querySelectorAll('[data-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.quality = (btn as HTMLElement).dataset.quality as QualityLevel;
        saveQualityLevel(this.quality);
        saveSettings({ quality: this.quality });
        this.root.querySelectorAll('[data-quality]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });

    this.refreshCacheBadge();
    this.root.querySelectorAll('[data-city]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cityId = (btn as HTMLElement).dataset.city!;
        saveSettings({ lastCityId: this.cityId });
        this.refreshCacheBadge();
        this.root.querySelectorAll('[data-city]').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });

    this.root.querySelector('#preload-toggle')?.addEventListener('change', (e) => {
      this.preloadScenery = (e.target as HTMLInputElement).checked;
      saveSettings({ preloadScenery: this.preloadScenery });
    });

    this.root.querySelector('#start-btn')!.addEventListener('click', () => {
      saveSettings({ quality: this.quality, assistsDefault: { ...this.assists }, lastCityId: this.cityId, preloadScenery: this.preloadScenery });
      const build = this.persistBuildForVehicle(this.vehicle);
      const destInput = this.root.querySelector('#dest-input') as HTMLInputElement;
      this.onStart({
        vehicle: this.vehicle,
        cityId: this.cityId,
        transmission: this.vehicleClass === 'ev' ? 'auto' : this.transmission,
        quality: this.quality,
        assists: { ...this.assists },
        build,
        startMode: this.startMode === 'continue' ? 'city' : this.startMode,
        at: this.startMode === 'continue' ? loadSettings().lastDrive : undefined,
        destQuery: destInput.value.trim() || undefined,
        preloadScenery: this.preloadScenery,
      });
    });

    const destInput = this.root.querySelector('#dest-input') as HTMLInputElement;
    const suggestList = this.root.querySelector('#dest-suggest') as HTMLDivElement | null;
    let debounceTimer: number | null = null;
    let blurTimer: number | null = null;

    destInput.addEventListener('input', () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(async () => {
        const text = destInput.value.trim();
        if (text.length < 3 || !suggestList) {
          if (suggestList) suggestList.hidden = true;
          return;
        }

        const city = CITIES.find((c) => c.id === this.cityId);
        const near = city ? { lat: city.lat, lon: city.lon } : undefined;

        try {
          if (!suggestList) return;
          const hits = await overpassGeocode(text, near);
          suggestList.innerHTML = '';
          if (hits.length === 0) {
            suggestList.hidden = true;
            return;
          }

          for (let i = 0; i < Math.min(5, hits.length); i++) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'suggest-item';
            item.textContent = hits[i].label;
            item.addEventListener('click', () => {
              destInput.value = hits[i].label;
              suggestList.hidden = true;
            });
            suggestList.appendChild(item);
          }
          suggestList.hidden = false;
        } catch {
          if (!suggestList) return;
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'suggest-item';
          item.disabled = true;
          item.textContent = 'Address not found';
          suggestList.appendChild(item);
          suggestList.hidden = false;
        }
      }, 400);
    });

    destInput.addEventListener('blur', () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (suggestList) suggestList.hidden = true;
      }, 150);
    });

    destInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && suggestList) {
        suggestList.hidden = true;
      }
    });

    this.root.querySelector('#home-save')?.addEventListener('click', async () => {
      const input = this.root.querySelector('#home-input') as HTMLInputElement;
      const text = input.value.trim();
      if (!text) return;

      const btn = this.root.querySelector('#home-save') as HTMLButtonElement;
      const nominatimAttribution = this.root.querySelector('#nominatim-attribution') as HTMLElement;
      try {
        const near = CITIES.find((c) => c.id === this.cityId) ?? undefined;
        const hits = await overpassGeocode(text, near);
        if (hits.length === 0) {
          const nominatimHits = await nominatimSearch(text);
          if (nominatimHits.length === 0) {
            btn.title = 'Address not found';
            return;
          }
          const hit = nominatimHits[0];
          saveSettings({ home: { lat: hit.lat, lon: hit.lon, label: hit.label } });
          input.value = hit.label;
          (this.root.querySelector('[data-start="home"]') as HTMLButtonElement).removeAttribute('disabled');
          btn.title = '';
          if (nominatimAttribution) nominatimAttribution.hidden = false;
          return;
        }
        const hit = hits[0];
        saveSettings({ home: { lat: hit.lat, lon: hit.lon, label: hit.label } });
        input.value = hit.label;
        (this.root.querySelector('[data-start="home"]') as HTMLButtonElement).removeAttribute('disabled');
        btn.title = '';
      } catch {
        // No crash, no console output
      }
    });
  }

  /** Write compound (and assists/trans) onto the active driver's garage car for this model. */
  private persistBuildForVehicle(modelId: VehicleId): CarBuild {
    let garage = activeGarage();
    let car = garage.cars.find((c) => c.modelId === modelId);
    if (!car) {
      car = stockGarageCar(modelId, this.assists);
      garage = { ...garage, cars: [...garage.cars, car], activeId: car.id };
    }
    car = {
      ...car,
      tyres: { front: this.compound, rear: this.compound },
      assists: { ...this.assists },
      transmission: this.vehicleClass === 'ev' ? 'auto' : this.transmission,
      updatedAt: new Date().toISOString(),
    };
    garage = {
      ...garage,
      cars: garage.cars.map((c) => (c.modelId === modelId ? car! : c)),
      activeId: car.id,
    };
    saveActiveGarage(garage);
    return carBuildFromGarage(car);
  }

  private showModelCredit(): void {
    const el = this.root.querySelector<HTMLElement>('#model-credit');
    if (!el) return;
    const id = this.vehicle;
    el.hidden = true;
    el.textContent = '';
    void loadCarCredits().then((list) => {
      if (id !== this.vehicle) return;
      const c = list.find((x) => x.id === id);
      if (!c) return;
      const lic = /cc0/i.test(c.licence) ? 'CC0' : /by/i.test(c.licence) ? 'CC BY' : c.licence;
      el.textContent = `Model by ${c.author} · ${lic}`;
      el.hidden = false;
    });
  }

  hide(): void {
    this.root.classList.add('hidden');
    this.preview.dispose();
  }

  show(): void {
    this.root.classList.remove('hidden');
    this.showPreview();
    this.refreshCacheBadge();
  }

  isHidden(): boolean {
    return this.root.classList.contains('hidden');
  }

  currentSelection(): StartSelection {
    const destInput = this.root.querySelector('#dest-input') as HTMLInputElement;
    return {
      vehicle: this.vehicle,
      cityId: this.cityId,
      transmission: this.vehicleClass === 'ev' ? 'auto' : this.transmission,
      quality: this.quality,
      assists: { ...this.assists },
      build: this.persistBuildForVehicle(this.vehicle),
      startMode: this.startMode === 'continue' ? 'city' : this.startMode,
      at: this.startMode === 'continue' ? loadSettings().lastDrive : undefined,
      destQuery: destInput.value.trim() || undefined,
      preloadScenery: this.preloadScenery,
    };
  }

  private showPreview(): void {
    const c = this.root.querySelector<HTMLCanvasElement>('#car-preview');
    if (c && !this.isHidden()) this.preview.show(c, this.vehicle);
  }
}

function variantHint(id: VehicleId): string {
  switch (id) {
    case 'golf_18carb':
      return 'Light · mild · soft top end';
    case 'golf_20aba':
      return 'Balanced classic 8V feel';
    case 'golf_19tdi':
      return 'Low-end torque · diesel note';
    case 'golf_28vr6':
      return 'Strong · heavier · higher pitch';
    case 'bus_diesel':
      return 'Heavy · low growl · stack';
    case 'bus_hybrid':
      return 'Lighter · regen brake · roof pack';
    case 'model3_lr_awd':
      return `${Math.round(MODEL3_LR_AWD.ev!.systemPowerW / 1000)} kW · front + rear motors · one-pedal regen`; // v1.4.1: from the sim spec
    default: {
      const car = CATALOG_CARS[id];
      if (!car) return '';
      const est = car.redline_estimated ? ' · redline estimated' : '';
      return `${car.make} ${car.model} · ${Math.round(car.peak_power_kw)} kW · ${car.redline_rpm} rpm${est}`;
    }
  }
}

function qualityHint(q: QualityLevel): string {
  switch (q) {
    case 'low':
      return 'Older iGPUs · 1.0× res · no normal maps';
    case 'medium':
      return 'Default · laptop iGPU · 1.25× res';
    case 'high':
      return 'Discrete GPU · RX 580 1080p · SSAO + 3-split CSM';
    case 'ultra':
      return 'RX 580 high-end · 4-split CSM · SSAO · AgX · max anisotropy';
  }
}
