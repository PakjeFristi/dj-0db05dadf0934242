// IndexedDB storage (browser only): songs added on this phone, and the downloaded DJ library file.
const DB = 'cueline-lib', STORE = 'tracks', PACKS = 'packs';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(PACKS)) db.createObjectStore(PACKS, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => { db.close(); res(out && 'result' in out ? out.result : undefined); };
    t.onerror = () => { db.close(); rej(t.error); };
  });
}

export const putTrack = (rec) => tx(STORE, 'readwrite', (s) => s.put(rec));
export const deleteTrack = (id) => tx(STORE, 'readwrite', (s) => s.delete(id));
export const allTracks = () => tx(STORE, 'readonly', (s) => s.getAll());
export const clearTracks = () => tx(STORE, 'readwrite', (s) => s.clear());
export const getPack = () => tx(PACKS, 'readonly', (s) => s.get('main'));
export const putPack = (rec) => tx(PACKS, 'readwrite', (s) => s.put({ id: 'main', ...rec }));
