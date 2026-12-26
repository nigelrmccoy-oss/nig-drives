import { mountHelp } from './helpPanel';
mountHelp({
  title: 'Nig Drives help',
  how: [
    'Free Drive is the sandbox: pick a car, city and start point, then drive anywhere on the map.',
    'Career is separate: win events, earn credits and buy cars. It does not change the Free Drive garage.',
    'New driver creates another save. Rename changes the active driver name.',
  ],
  controls: [
    'W/S or arrows: throttle and brake. A/D or arrows: steer.',
    'C: camera. Tab: Drive / Nav. O: autopilot. Esc: pause.',
    'H or ? Help (H): open this help.',
  ],
  glossary: [
    ['Free Drive', 'Open driving with the shared garage and no career credits.'],
    ['Career', 'Event mode with credits, owned cars and a separate save.'],
    ['Autopilot', 'Follows the navigation route when a destination is set.'],
  ],
});

import './style.css';
import { Raycaster, Vector3 } from 'three';
import { Game } from './game/Game';
import { StartMenu, type StartSelection } from './game/ui/StartMenu';
import { PauseMenu } from './game/ui/PauseMenu';
import { OptionsMenu } from './game/ui/OptionsMenu';
import { Tutorial } from './game/ui/Tutorial';
import { TunePanel } from './game/ui/TunePanel';
import { CareerMenu } from './game/ui/CareerMenu';
import { setDiskCapGb } from './game/map/OverpassCache';
import { loadSettings } from './game/save/settings';
import { getCityById } from './game/cities';
import { preloadScenery } from './game/map/SceneryPreload';

/** Preload overlay: resolves true when caching finished, false when the player chose Skip / Drive now. */
function runPreloadOverlay(sel: StartSelection): Promise<boolean> {
  const city = getCityById(sel.cityId);
  let lat = city.lat;
  let lon = city.lon;
  const at = sel.at ?? (sel.startMode === 'home' ? loadSettings().home : undefined);
  if (at && Number.isFinite(at.lat) && Number.isFinite(at.lon)) {
    lat = at.lat;
    lon = at.lon;
  }
  const ov = document.createElement('div');
  ov.id = 'preload-overlay';
  ov.setAttribute('role', 'status');
  ov.style.cssText = 'position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;background:#0b1220f2;color:#e8eefc;font-family:inherit';
  ov.innerHTML = '<div style="width:min(460px,90vw);padding:22px 24px;border:1px solid #3a4a6a;border-radius:12px;background:#111a2c">'
    + '<h2 style="margin:0 0 6px;font-size:1.2em">Preload &amp; cache scenery</h2>'
    + '<div id="preload-area" style="opacity:0.8;font-size:0.9em;margin-bottom:12px"></div>'
    + '<div id="preload-msg" style="margin-bottom:8px">Fetching roads…</div>'
    + '<div style="height:10px;border-radius:5px;background:#22304c;overflow:hidden"><div id="preload-bar" style="height:100%;width:0%;background:#5ad4ff;transition:width .2s"></div></div>'
    + '<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">'
    + '<button type="button" id="preload-skip" class="secondary-btn">Skip / Drive now</button></div></div>';
  document.body.appendChild(ov);
  ov.querySelector('#preload-area')!.textContent = (at ? 'Selected start' : city.name) + ' · ' + lat.toFixed(4) + ', ' + lon.toFixed(4);
  const msg = ov.querySelector('#preload-msg')!;
  const bar = ov.querySelector<HTMLElement>('#preload-bar')!;
  const skip = ov.querySelector<HTMLButtonElement>('#preload-skip')!;
  const ctrl = new AbortController();
  const weights = { roads: [0, 60], terrain: [60, 80], scenery: [80, 98], ready: [100, 100] } as const;
  return new Promise<boolean>((resolve) => {
    let finished = false;
    const done = (v: boolean) => {
      if (finished) return;
      finished = true;
      ov.remove();
      resolve(v);
    };
    skip.addEventListener('click', () => {
      ctrl.abort();
      done(false);
    });
    preloadScenery(
      lat,
      lon,
      (pr) => {
        if (finished) return;
        msg.textContent = pr.message;
        const [a, b] = weights[pr.stage];
        const f = pr.total > 0 ? pr.done / pr.total : 1;
        bar.style.width = Math.round(a + (b - a) * f) + '%';
      },
      ctrl.signal,
    )
      .then((res) => {
        if (finished) return;
        // Hold on "Ready" briefly so the player sees it; if roads failed, wait for Drive now.
        if (res.roadsFailed === 0) {
          skip.textContent = 'Drive now';
          setTimeout(() => done(true), 900);
        } else {
          skip.textContent = 'Drive now';
        }
      })
      .catch(() => {
        if (finished) return;
        msg.textContent = 'Scenery download failed — you can drive now';
        skip.textContent = 'Drive now';
      });
  });
}

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('#app missing');

const game = new Game(app);
void setDiskCapGb(loadSettings().mapCapGb ?? 16);
const menu = new StartMenu(app, async (sel) => {
  menu.hide();
  if (sel.preloadScenery) await runPreloadOverlay(sel);
  await game.start(sel);
});
const pause = new PauseMenu(app);
const options = new OptionsMenu(app);
const tutorial = new Tutorial(app);
const tune = new TunePanel(app);
const career = new CareerMenu(app);

menu.onTune = (id) => tune.open(id);
menu.onOptions = () => options.show();
menu.onTutorial = () => tutorial.maybeStart(true);
menu.onCareer = () => {
  menu.hide();
  career.show();
};
((career as unknown) as { onBack: () => void }).onBack = () => {
  career.hide();
  menu.show();
};
career.onDrive = async (vehicle, eventId) => {
  career.hide();
  menu.hide();
  const csel = { ...((menu as unknown) as { currentSelection: () => StartSelection }).currentSelection(), vehicle, careerEvent: eventId };
  if (csel.preloadScenery) await runPreloadOverlay(csel);
  await game.start(csel);
};
tune.onClose = () => {};

pause.onResume = () => {
  pause.hide();
  game.setPaused(false);
};
pause.onOptions = () => {
  options.show();
};
pause.onMainMenu = () => {
  pause.hide();
  game.returnToMenu();
  menu.show();
};
options.onClose = () => {
  /* stay paused or on menu */
};
options.onBindingsChanged = () => {
  game.reloadInputBindings();
};
tutorial.onDone = () => {
  /* return to menu */
};

game.onPauseRequest = () => {
  if (!menu.isHidden()) return;
  if (options.isVisible()) {
    options.hide();
    return;
  }
  if (pause.isVisible()) {
    pause.hide();
    game.setPaused(false);
  } else {
    game.setPaused(true);
    pause.show();
  }
};

// First-run tutorial after a short beat so the menu paints first
requestAnimationFrame(() => tutorial.maybeStart(false));

window.addEventListener(
  'keydown',
  (e) => {
    if (options.isVisible() && options.handleRebindKey(e.code)) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);

// QA hook
if (import.meta.env.DEV || new URLSearchParams(window.location.search).has('debug')) {
  (window as unknown as { __nig: unknown }).__nig = {
    game,
    menu,
    pause,
    options,
    tutorial,
    tune,
    THREE: { Raycaster, Vector3 },
    start: async (sel: StartSelection) => {
      menu.hide();
      await game.start(sel);
    },
    returnToMenu: () => {
      pause.hide();
      options.hide();
      game.returnToMenu();
      menu.show();
    },
  };
}
