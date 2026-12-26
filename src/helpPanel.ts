export type HelpContent = {
  title: string;
  how: string[];
  controls: string[];
  glossary: [string, string][];
};

export function mountHelp(content: HelpContent): void {
  if (document.getElementById('nig-help-btn')) return;
  const btn = document.createElement('button');
  btn.id = 'nig-help-btn';
  btn.type = 'button';
  btn.textContent = '? Help (H)';
  btn.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:80;background:#1c2430;color:#fff6e0;border:1px solid #e0b35a;border-radius:8px;padding:8px 12px;font:600 13px system-ui,sans-serif;cursor:pointer';

  const panel = document.createElement('aside');
  panel.id = 'nig-help-panel';
  panel.hidden = true;
  panel.style.cssText = 'position:fixed;top:0;right:0;width:min(380px,92vw);height:100%;z-index:90;background:#121820;color:#f4efe6;border-left:1px solid #c9a36a;box-shadow:-12px 0 30px #0008;padding:16px;overflow:auto;font:14px/1.45 system-ui,sans-serif';

  const tabs = document.createElement('div');
  tabs.style.cssText = 'display:flex;gap:6px;margin:10px 0';
  const body = document.createElement('div');
  const names = ['How to use', 'Controls', 'Glossary'] as const;
  let tab: typeof names[number] = 'How to use';

  function render(): void {
    tabs.innerHTML = '';
    for (const name of names) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = name;
      b.style.cssText = 'flex:1;padding:6px;border-radius:6px;cursor:pointer;border:1px solid #c9a36a;background:' + (tab === name ? '#3a2e18' : '#1c2430') + ';color:#fff6e0';
      b.addEventListener('click', () => { tab = name; render(); });
      tabs.appendChild(b);
    }
    if (tab === 'How to use') body.innerHTML = '<ul>' + content.how.map(x => '<li>' + x + '</li>').join('') + '</ul>';
    else if (tab === 'Controls') body.innerHTML = '<ul>' + content.controls.map(x => '<li>' + x + '</li>').join('') + '</ul>';
    else body.innerHTML = '<dl>' + content.glossary.map(([k, v]) => '<dt style="color:#ffe7a8;font-weight:700;margin-top:8px">' + k + '</dt><dd style="margin:2px 0 0">' + v + '</dd>').join('') + '</dl>';
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  close.style.cssText = 'float:right;background:#2a2418;color:#fff6e0;border:1px solid #c9a36a;border-radius:6px;padding:4px 8px;cursor:pointer';
  const h = document.createElement('h2');
  h.textContent = content.title;
  h.style.cssText = 'margin:0;font-size:18px;color:#ffe7a8';
  close.addEventListener('click', () => { panel.hidden = true; });
  panel.append(close, h, tabs, body);
  render();

  function toggle(): void { panel.hidden = !panel.hidden; }
  btn.addEventListener('click', toggle);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H') {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      toggle();
    }
    if (e.key === 'Escape') panel.hidden = true;
  });
  document.body.append(btn, panel);
}
