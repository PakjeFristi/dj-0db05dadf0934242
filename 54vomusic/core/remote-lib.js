// Loads the encrypted DJ library from the website, using the key in the link (?k=...).
import { decodePack, PackIndex } from './pack.js';

const b64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };

export function keyFromUrl(loc = location) {
  const q = new URLSearchParams(loc.search).get('k');
  const h = new URLSearchParams(loc.hash.replace(/^#/, '')).get('k');
  return q || h || null;
}

async function gunzip(u8) {
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([u8]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// onProgress(text). Returns {index, songs, version} or throws.
export async function loadRemoteLibrary({ key, base = 'library/', db, onProgress = () => {} }) {
  let manifest = null;
  try {
    const r = await fetch(base + 'manifest.json', { cache: 'no-store' });
    if (r.ok) manifest = await r.json();
  } catch {}
  const saved = await db.getPack().catch(() => null);
  if (saved && (!manifest || saved.version === manifest.version)) {
    onProgress('Opening your library...');
    return { index: new PackIndex(decodePack(saved.bytes)), songs: saved.songs, version: saved.version };
  }
  if (!manifest) throw new Error('offline');
  const chunks = [];
  let got = 0;
  for (const part of manifest.parts) {
    const res = await fetch(base + part);
    if (!res.ok) throw new Error('download failed');
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      onProgress(`Downloading your library ${Math.min(99, Math.round((100 * got) / manifest.bytes))}% of ${Math.round(manifest.bytes / 1e6)} MB (only the first time, best on Wi-Fi)`);
    }
  }
  const enc = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { enc.set(c, o); o += c.length; }
  onProgress('Unlocking your library...');
  const k = await crypto.subtle.importKey('raw', b64u(key), 'AES-GCM', false, ['decrypt']);
  let gz;
  try { gz = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64u(manifest.iv) }, k, enc)); }
  catch { throw new Error('wrong key'); }
  const raw = await gunzip(gz);
  const index = new PackIndex(decodePack(raw));
  await db.putPack({ version: manifest.version, songs: manifest.songs, bytes: raw }).catch(() => {});
  return { index, songs: manifest.songs, version: manifest.version };
}
