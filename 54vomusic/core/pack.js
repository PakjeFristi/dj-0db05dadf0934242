// Compact library file for phones: every hash of every song, sorted by hash.
// Layout: "CUE1" | u32 header length | header JSON | pad to 4 | u32 count | u32 H bytes | H as varint deltas | pad to 4 | P (u32 each: track << 14 | time)
import { kept, decide } from './fingerprint.js';

const TIME_BITS = 14, TIME_MASK = (1 << TIME_BITS) - 1;

// lists[i] = Uint32Array of song i: n hashes then n times
export function encodePack(header, lists, maxT = TIME_MASK) {
  let n = 0;
  for (const u of lists) n += u.length / 2;
  const keys = new Float64Array(n);
  let k = 0;
  lists.forEach((u, tr) => {
    const m = u.length / 2;
    for (let i = 0; i < m; i++) { const t = u[m + i]; if (t > maxT) continue; keys[k++] = u[i] * 268435456 + tr * 16384 + t; }
  });
  const sorted = keys.subarray(0, k).sort();
  const H = new Uint8Array(k * 5 + 16);
  const P = new Uint32Array(k);
  let hp = 0, prev = 0;
  for (let i = 0; i < k; i++) {
    const v = sorted[i], h = Math.floor(v / 268435456), rest = v - h * 268435456;
    P[i] = rest; // track * 16384 + time
    let d = h - prev; prev = h;
    while (d >= 128) { H[hp++] = (d & 127) | 128; d = Math.floor(d / 128); }
    H[hp++] = d;
  }
  const head = new TextEncoder().encode(JSON.stringify({ v: 1, ...header }));
  const pad = (x) => (4 - (x % 4)) % 4;
  const off1 = 8 + head.length + pad(head.length);
  const off2 = off1 + 8;
  const off3 = off2 + hp + pad(hp);
  const out = new Uint8Array(off3 + k * 4);
  const dv = new DataView(out.buffer);
  out.set([67, 85, 69, 49], 0);
  dv.setUint32(4, head.length, true);
  out.set(head, 8);
  dv.setUint32(off1, k, true);
  dv.setUint32(off1 + 4, hp, true);
  out.set(H.subarray(0, hp), off2);
  out.set(new Uint8Array(P.buffer), off3);
  return out;
}

export function decodePack(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'CUE1') throw new Error('not a 54VoMusic library');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const hl = dv.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  const pad = (x) => (4 - (x % 4)) % 4;
  const off1 = 8 + hl + pad(hl);
  const n = dv.getUint32(off1, true), hp = dv.getUint32(off1 + 4, true);
  const off2 = off1 + 8, off3 = off2 + hp + pad(hp);
  const H = new Uint32Array(n);
  let p = off2, h = 0;
  for (let i = 0; i < n; i++) {
    let d = 0, mul = 1, b;
    do { b = u8[p++]; d += (b & 127) * mul; mul *= 128; } while (b & 128);
    h += d; H[i] = h;
  }
  const P = new Uint32Array(u8.buffer.slice(u8.byteOffset + off3, u8.byteOffset + off3 + n * 4));
  return { header, H, P };
}

// Search a decoded pack with binary search (no big Map, so it fits in a phone's memory).
export class PackIndex {
  constructor({ header, H, P }) {
    this.H = H; this.P = P; this.keep = header.keep || 1;
    this.tracks = header.tracks.map((t, i) => ({ id: 'lib' + i, artist: t.a || 'Unknown', title: t.t, duration: t.d }));
  }
  get size() { return this.tracks.length; }
  lower(h) { let lo = 0, hi = this.H.length; while (lo < hi) { const m = (lo + hi) >>> 1; if (this.H[m] < h) lo = m + 1; else hi = m; } return lo; }
  match(fp, { boost = 1, minScore = 36 * boost / this.keep, ratio = 3, strongScore = 80 * boost / this.keep, strongRatio = 2 } = {}) {
    // Fast two steps: 1) count hits per song, 2) build the time-offset votes only for the top songs.
    const { hashes, times } = fp;
    const ranges = [];
    const per = this.perSong ||= new Uint32Array(this.tracks.length);
    per.fill(0);
    const hid = this.hidden; // tests only: songs to treat as not in the library
    for (let i = 0; i < hashes.length; i++) {
      const h = hashes[i];
      if (!kept(h, this.keep)) continue;
      const lo = this.lower(h);
      let hi = lo; while (hi < this.H.length && this.H[hi] === h) hi++;
      if (hi === lo) continue;
      ranges.push(lo, hi, times[i]);
      for (let j = lo; j < hi; j++) per[this.P[j] >>> TIME_BITS]++;
      if (hid) for (let j = lo; j < hi; j++) { const k = this.P[j] >>> TIME_BITS; if (hid[k]) per[k] = 0; }
    }
    const top = new Uint8Array(this.tracks.length);
    if (ranges.length) {
      const order = [...per.keys()].filter((i) => per[i] > 0).sort((a, b) => per[b] - per[a]).slice(0, 60);
      for (const i of order) top[i] = 1;
    }
    const counts = new Map();
    for (let r = 0; r < ranges.length; r += 3) {
      const t0 = ranges[r + 2];
      for (let j = ranges[r]; j < ranges[r + 1]; j++) {
        const v = this.P[j], idx = v >>> TIME_BITS;
        if (!top[idx]) continue;
        const key = idx * 4194304 + ((v & TIME_MASK) - t0 + 2097152);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return decide(counts, this.tracks, { minScore, ratio, strongScore, strongRatio });
  }
}
