import { loadCarCredits, type CarCredit } from '../vehicles/CarModels';

export function openCredits(parent: HTMLElement): void {
  // Remove any existing overlay
  const existing = parent.querySelector('.credits-overlay');
  if (existing) existing.remove();

  const el = document.createElement('div');
  el.className = 'credits-overlay';
  el.style.position = 'fixed';
  el.style.inset = '0';
  el.style.zIndex = '60';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.background = 'rgba(0,0,0,0.45)';

  el.innerHTML = `
    <div class="credits-card" role="dialog" aria-label="Credits" style="max-width:520px;width:90%;max-height:60vh;overflow:auto;background:rgba(14,20,32,0.96);color:#c9d1e0;font-size:11px;line-height:1.45;padding:10px 12px;border-radius:6px">
      <div style="opacity:0.6;margin-bottom:6px">Credits · Esc or click to close</div>
      <div style="font-weight:600">Car models</div>
      <ul class="credits-models" style="margin:2px 0 8px;padding-left:16px">
        <li>Loading…</li>
      </ul>
      <div style="font-weight:600">Map, imagery and data</div>
      <ul style="margin:2px 0 0;padding-left:16px">
        <li>Map data © OpenStreetMap contributors, ODbL (<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" style="color:inherit">link</a>), via the Overpass API</li>
        <li>Ontario aerial imagery: contains information licensed under the Open Government Licence – Ontario (<a href="https://www.ontario.ca/page/open-government-licence-ontario" target="_blank" rel="noopener" style="color:inherit">link</a>)</li>
        <li>Aerial imagery elsewhere: © Microsoft Bing Maps, through Cesium ion (<a href="https://cesium.com/legal/terms-of-service/" target="_blank" rel="noopener" style="color:inherit">link</a>)</li>
        <li>Elevation: Terrain Tiles on AWS Open Data (<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener" style="color:inherit">link</a>)</li>
        <li>Address search and routing: © TomTom (<a href="https://www.tomtom.com/" target="_blank" rel="noopener" style="color:inherit">link</a>)</li>
        <li>Sky lighting: Poly Haven HDRI, CC0 (<a href="https://polyhaven.com/" target="_blank" rel="noopener" style="color:inherit">link</a>)</li>
      </ul>
    </div>
  `;

  parent.appendChild(el);

  function fill(list: CarCredit[]) {
    const ul = el.querySelector('.credits-models');
    if (!ul) return;
    ul.innerHTML = '';
    if (list.length === 0) {
      const li = document.createElement('li');
      li.textContent = 'None yet.';
      ul.appendChild(li);
      return;
    }
    for (const c of list) {
      const li = document.createElement('li');
      li.textContent = `${c.title} by ${c.author} (${c.licence})`;
      if (c.url && /^https:\/\//.test(c.url)) {
        const a = document.createElement('a');
        a.textContent = ' source';
        a.href = c.url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.style.color = 'inherit';
        li.appendChild(a);
      }
      if (c.changes) {
        li.textContent += ` — changes: ${c.changes}`;
      }
      ul.appendChild(li);
    }
  }

  loadCarCredits().then(fill);

  const close = () => el.remove();
  window.addEventListener('keydown', (e) => e.code === 'Escape' && close(), { once: true });
  el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) return;
    close();
  }, { once: true });
}
