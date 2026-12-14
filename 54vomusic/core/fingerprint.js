// Audio fingerprinting: landmark hashing on spectrogram peaks.
// Pure JS, runs in the browser and in Node (for tests).

export const FP = {
  sr: 11025,      // analysis sample rate
  n: 1024,        // FFT size
  hop: 512,       // frame hop
  fMin: 5,        // lowest bin used
  fMax: 420,      // highest bin used (~4.5 kHz)
  nbF: 8,         // peak neighbourhood in frequency (bins)
  nbT: 3,         // peak neighbourhood in time (frames)
  perBlock: 24,   // max peaks kept per block
  block: 22,      // frames per block (~1 s)
  fanout: 6,      // pairs per anchor
  dtMax: 40,      // max frames between anchor and target
  dfMax: 120,     // max bin distance between anchor and target
};

export const frameSec = FP.hop / FP.sr;

// Low-pass (box filter) then linear resample to FP.sr.
export function resample(input, fromRate, toRate = FP.sr) {
  if (fromRate === toRate) return Float32Array.from(input);
  let src = input;
  const ratio = fromRate / toRate;
  if (ratio > 1) {
    const w = Math.max(1, Math.round(ratio));
    const out = new Float32Array(input.length);
    let acc = 0;
    for (let i = 0; i < input.length; i++) {
      acc += input[i];
      if (i >= w) acc -= input[i - w];
      out[i] = acc / Math.min(i + 1, w);
    }
    src = out;
  }
  const len = Math.floor(src.length / ratio);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, src.length - 1);
    const fr = x - i0;
    out[i] = src[i0] * (1 - fr) + src[i1] * fr;
  }
  return out;
}

const fftCache = new Map();
function fftTables(n) {
  if (fftCache.has(n)) return fftCache.get(n);
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  const win = new Float32Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  const t = { rev, cos, sin, win };
  fftCache.set(n, t);
  return t;
}

export function fft(re, im) {
  const n = re.length;
  const { rev, cos, sin } = fftTables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const c = cos[k * step], s = sin[k * step];
        const a = i + k, b = a + half;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

// Log-magnitude spectrogram: array of Float32Array (one per frame).
export function spectrogram(samples) {
  const { n, hop, fMin, fMax } = FP;
  const { win } = fftTables(n);
  const frames = [];
  const re = new Float32Array(n), im = new Float32Array(n);
  for (let start = 0; start + n <= samples.length; start += hop) {
    for (let i = 0; i < n; i++) { re[i] = samples[start + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(fMax + 1);
    for (let f = fMin; f <= fMax; f++) mag[f] = Math.log1p(Math.hypot(re[f], im[f]) * 100);
    frames.push(mag);
  }
  return frames;
}

// Constellation peaks: [{t, f, v}]
export function findPeaks(spec) {
  const { fMin, fMax, nbF, nbT, perBlock, block } = FP;
  const T = spec.length;
  const peaks = [];
  for (let b = 0; b < T; b += block) {
    const cand = [];
    for (let t = b; t < Math.min(T, b + block); t++) {
      const row = spec[t];
      let mean = 0;
      for (let f = fMin; f <= fMax; f++) mean += row[f];
      mean /= fMax - fMin + 1;
      for (let f = fMin; f <= fMax; f++) {
        const v = row[f];
        if (v < mean + 0.5 || v < 0.05) continue;
        let isMax = true;
        for (let df = -nbF; df <= nbF && isMax; df++) {
          const ff = f + df;
          if (df === 0 || ff < fMin || ff > fMax) continue;
          if (row[ff] > v) isMax = false;
        }
        for (let dt = -nbT; dt <= nbT && isMax; dt++) {
          const tt = t + dt;
          if (dt === 0 || tt < 0 || tt >= T) continue;
          const r2 = spec[tt];
          for (let df = -2; df <= 2; df++) {
            const ff = f + df;
            if (ff >= fMin && ff <= fMax && r2[ff] > v) { isMax = false; break; }
          }
        }
        if (isMax) cand.push({ t, f, v });
      }
    }
    cand.sort((a, b2) => b2.v - a.v);
    peaks.push(...cand.slice(0, perBlock));
  }
  peaks.sort((a, b) => a.t - b.t || a.f - b.f);
  return peaks;
}

export function hashPeaks(peaks) {
  const { fanout, dtMax, dfMax } = FP;
  const hashes = [], times = [];
  for (let i = 0; i < peaks.length; i++) {
    const a = peaks[i];
    let made = 0;
    for (let j = i + 1; j < peaks.length && made < fanout; j++) {
      const b = peaks[j];
      const dt = b.t - a.t;
      if (dt < 1) continue;
      if (dt > dtMax) break;
      if (Math.abs(b.f - a.f) > dfMax) continue;
      hashes.push(((a.f & 511) << 15) | ((b.f & 511) << 6) | (dt & 63));
      times.push(a.t);
      made++;
    }
  }
  return { hashes: Uint32Array.from(hashes), times: Uint32Array.from(times) };
}

// Full pipeline: raw mono samples at `rate` -> {hashes, times, duration}
export function fingerprint(samples, rate) {
  const s = resample(samples, rate);
  // normalise level so gain differences don't matter
  let peak = 0;
  for (let i = 0; i < s.length; i++) peak = Math.max(peak, Math.abs(s[i]));
  if (peak > 0) for (let i = 0; i < s.length; i++) s[i] /= peak;
  const fp = hashPeaks(findPeaks(spectrogram(s)));
  return { ...fp, duration: samples.length / rate };
}

export function downmix(channels) {
  if (channels.length === 1) return channels[0];
  const len = channels[0].length;
  const out = new Float32Array(len);
  for (const ch of channels) for (let i = 0; i < len; i++) out[i] += ch[i] / channels.length;
  return out;
}

// Keep 1 in `keep` hashes (same choice for library and clip), to make the library small enough for a phone.
export const kept = (h, keep) => keep <= 1 || ((Math.imul(h, 2654435761) >>> 0) % keep) === 0;
export function thin(fp, keep) {
  if (keep <= 1) return fp;
  const hs = [], ts = [];
  for (let i = 0; i < fp.hashes.length; i++) if (kept(fp.hashes[i], keep)) { hs.push(fp.hashes[i]); ts.push(fp.times[i]); }
  return { ...fp, hashes: Uint32Array.from(hs), times: Uint32Array.from(ts) };
}

// In-memory index: hash -> list of packed (trackIdx, time)
export class FingerprintIndex {
  constructor({ keep = 1 } = {}) { this.map = new Map(); this.tracks = []; this.keep = keep; }
  get size() { return this.tracks.length; }
  add(meta, fp) {
    const idx = this.tracks.length;
    this.tracks.push(meta);
    const { hashes, times } = fp;
    for (let i = 0; i < hashes.length; i++) {
      const h = hashes[i];
      if (this.keep > 1 && !kept(h, this.keep)) continue;
      let list = this.map.get(h);
      if (!list) { list = []; this.map.set(h, list); }
      list.push(idx * 1048576 + times[i]);
    }
    return idx;
  }
  remove(trackId) {
    const idx = this.tracks.findIndex((t) => t && t.id === trackId);
    if (idx < 0) return false;
    this.tracks[idx] = null; // tombstone; matches to it are ignored
    return true;
  }
  // Thresholds from blind tests on 2 x (50 real tracks + 10 unknown): a match needs score >= 36 and
  // to beat the next song clearly (3x), unless the score is so high (>= 80) that 1.5x is enough.
  // Unknown clips never scored above 45 or beat the next song by more than 2.5x.
  // With a thinned library (keep > 1) scores shrink by the same factor, so the score limits do too.
  match(fp, { minScore = 36 / this.keep, ratio = 3, strongScore = 80 / this.keep, strongRatio = 2 } = {}) {
    const counts = new Map();
    const { hashes, times } = fp;
    for (let i = 0; i < hashes.length; i++) {
      const list = this.map.get(hashes[i]);
      if (!list) continue;
      for (const packed of list) {
        const idx = Math.floor(packed / 1048576);
        if (!this.tracks[idx]) continue;
        const delta = (packed % 1048576) - times[i];
        const key = idx * 4194304 + (delta + 2097152);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return decide(counts, this.tracks, { minScore, ratio, strongScore, strongRatio });
  }
}

// Same song saved twice (other file name, extended mix, "feat." etc.): the words of one name are all in the other.
const NOISE = new Set(['original', 'extended', 'mix', 'mixed', 'edit', 'radio', 'clean', 'dirty', 'master', 'final', 'version', 'remix', 'feat', 'ft', 'the', 'and', 'www', 'com', 'org', 'mp3', 'wav']);
export function songWords(t) {
  if (!t) return new Set();
  if (!t._words) {
    const w = `${t.artist || ''} ${t.title || ''}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/);
    Object.defineProperty(t, '_words', { value: new Set(w.filter((x) => x.length >= 2 && !NOISE.has(x) && !/^\d+$/.test(x) && x !== 'unknown')), enumerable: false });
  }
  return t._words;
}
export function sameSong(a, b) {
  if (!a || !b) return false;
  let x = songWords(a), y = songWords(b);
  if (x.size > y.size) [x, y] = [y, x];
  if (!x.size || (x.size === 1 && [...x][0].length < 5)) return false;
  for (const w of x) if (!y.has(w)) return false;
  return true;
}

// counts: Map of (trackIdx * 4194304 + delta + 2097152) -> votes. Picks the song, or null when not sure.
export function decide(counts, tracks, { minScore, ratio, strongScore, strongRatio }) {
  // best (track, delta) with ±1 frame tolerance; best per track
  const perTrack = new Map();
  for (const [key, c] of counts) {
    const score = c + (counts.get(key - 1) || 0) + (counts.get(key + 1) || 0);
    const idx = Math.floor(key / 4194304);
    const delta = (key % 4194304) - 2097152;
    const cur = perTrack.get(idx);
    if (!cur || score > cur.score || (score === cur.score && c > cur.c)) perTrack.set(idx, { score, c, delta });
  }
  const ranked = [...perTrack.entries()].sort((a, b) => b[1].score - a[1].score);
  if (!ranked.length) return null;
  const [bestIdx, best] = ranked[0];
  // runner-up = best other song; another copy of the same song does not count against the winner
  const other = ranked.slice(1).find(([i]) => !sameSong(tracks[i], tracks[bestIdx]));
  const second = other ? other[1].score : 0;
  if (best.score < minScore) return null;
  if (best.score < second * (best.score >= strongScore ? strongRatio : ratio)) return null;
  return {
    track: tracks[bestIdx],
    score: best.score,
    second,
    offsetSec: Math.max(0, best.delta * frameSec),
    confidence: Math.min(1, best.score / (minScore * 4)),
  };
}
