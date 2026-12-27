const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
let CAP = 16 * 1024 ** 3;
exports.installMapCache = (ipc, dir, owner) => {
  const filename = key => {
    if (typeof key !== 'string' || key.length > 2048 || !/^(v1\d\d:|dem:|img:|route:|geo:)/.test(key)) throw new Error('Invalid map key');
    return path.join(dir, createHash('sha256').update(key).digest('hex') + '.json');
  };
  const indexPath = path.join(dir, 'index.json');
  let index = new Map();
  let indexDirty = false;
  let indexSaveAt = 0;
  let serial = Promise.resolve();
  const handle = (op, fn) => ipc.handle('map-cache:' + op, (event, value) => {
    if (event.sender !== owner() || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted frame');
    const task = serial.then(() => fn(value));
    serial = task.catch(() => {}); return task;
  });
  const loadIndex = async () => {
    try {
      const data = await fs.readFile(indexPath, 'utf8');
      const obj = JSON.parse(data);
      const m = new Map();
      for (const [k, v] of Object.entries(obj)) m.set(k, v);
      return m;
    } catch (e) {
      if (e.code === 'ENOENT') return new Map();
      throw e;
    }
  };
  const saveIndex = async () => {
    if (!indexDirty) return;
    indexDirty = false;
    const tmp = indexPath + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(Object.fromEntries(index)));
    await fs.rename(tmp, indexPath);
  };
  const rebuildIndex = async () => {
    const m = new Map();
    let total = 0;
    for (const n of await files()) {
      const p = path.join(dir, n);
      const st = await fs.stat(p);
      m.set(n, { size: st.size, at: st.mtimeMs });
      total += st.size;
    }
    index = m;
    return total;
  };
  const ensureIndex = async () => {
    if (index.size === 0) {
      const total = await rebuildIndex();
      return total;
    }
    return Array.from(index.values()).reduce((s, v) => s + v.size, 0);
  };
  const updateLru = async (name, size) => {
    const now = Date.now();
    index.set(name, { size, at: now });
    indexDirty = true;
    if (now >= indexSaveAt) {
      indexSaveAt = now + 30000;
      await saveIndex();
    }
  };
  const evictLru = async (total) => {
    const toDelete = [];
    for (const [name, v] of index) {
      if (name !== 'index.json') toDelete.push({ name, at: v.at });
    }
    toDelete.sort((a, b) => a.at - b.at);
    for (const { name } of toDelete) {
      const v = index.get(name);
      if (!v) continue;
      await fs.unlink(path.join(dir, name));
      index.delete(name);
      total -= v.size;
      if (total <= CAP * 0.95) break;
    }
  };
  handle('get', async key => {
    const name = filename(key);
    try {
      const data = await fs.readFile(name, 'utf8');
      const v = index.get(path.basename(name));
      if (v) {
        const now = Date.now();
        index.set(path.basename(name), { ...v, at: now });
        indexDirty = true;
        if (now >= indexSaveAt) {
          indexSaveAt = now + 30000;
          await saveIndex();
        }
      }
      return JSON.parse(data);
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  });
  handle('put', async row => {
    const name = filename(row.key);
    if (!Number.isFinite(row.t) || row.data === undefined) throw new Error('Invalid map row');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(name + '.tmp', JSON.stringify(row)); await fs.rename(name + '.tmp', name);
    const st = await fs.stat(name);
    await updateLru(path.basename(name), st.size);
    let total = await ensureIndex();
    total += st.size;
    if (total > CAP) await evictLru(total);
    await saveIndex();
  });
  const files = async () => (await fs.readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; })).filter(n => /^[a-f0-9]{64}\.json$/.test(n));
  handle('stats', async () => {
    let total = await ensureIndex();
    return { count: index.size, bytes: total };
  });
  handle('delete', async key => {
    const name = filename(key);
    try {
      await fs.unlink(name);
      index.delete(path.basename(name));
      indexDirty = true;
      await saveIndex();
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    return true;
  });
  handle('clear', async () => {
    for (const n of await files()) await fs.unlink(path.join(dir, n));
    index.clear();
    await saveIndex();
  });
  handle('setCap', async bytes => {
    if (bytes === 0) CAP = Infinity;
    else if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 1024 ** 3) CAP = bytes;
    return CAP === Infinity ? 0 : CAP;
  });
  serial = serial.then(() => loadIndex()).catch(() => {});
};
