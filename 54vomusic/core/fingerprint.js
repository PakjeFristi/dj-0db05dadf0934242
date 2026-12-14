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

// Talking filter. House and most dance music repeats every bar; talking does not.
// Find the repeat length, then for each spot take the median of the same spot in every repeat.
// Keep only what repeats (the music), so voices drop out before the peaks are picked.
export function repeatPeriod(spec, { maxLag = 100 } = {}) {
  const T = spec.length; if (T < 60) return 0;
  const { fMin, fMax } = FP;
  const mean = new Float32Array(fMax + 1);
  for (const r of spec) for (let f = fMin; f <= fMax; f++) mean[f] += r[f] / T;
  const top = Math.min(maxLag + 2, Math.floor(T / 2));
  const acf = new Float32Array(top + 1);
  for (let L = 5; L <= top; L++) {
    let s = 0, c = 0;
    for (let t = 0; t + L < T; t++) { const a = spec[t], b = spec[t + L]; for (let f = fMin; f <= fMax; f += 2) s += (a[f] - mean[f]) * (b[f] - mean[f]); c++; }
    acf[L] = s / c;
  }
    const refine = (L) => { const a = acf[L - 1], b = acf[L], c = acf[L + 1], d = a - 2 * b + c; return d < 0 ? L + 0.5 * (a - c) / d : L; };
  // the shortest strong repeat (often 2 beats or a bar); speech has no strong repeat
  let mx = 0; for (let L = 12; L < top; L++) mx = Math.max(mx, acf[L]);
  if (mx <= 0) return 0;
  for (let L = 12; L < top; L++) if (acf[L] >= 0.6 * mx && acf[L] >= acf[L - 1] && acf[L] >= acf[L + 1]) return refine(L);
  return 0;
}
// Voices sit mostly between ~250 and ~2500 Hz. Turn that band down so beats (kick, bass, hats) win.
export function voiceBandDown(spec, { lo = 23, hi = 232, cut = 1.2 } = {}) {
  return spec.map((r) => { const o = Float32Array.from(r); for (let f = lo; f <= hi; f++) o[f] -= cut; return o; });
}
// Keep the `k` strongest peaks of each ~1 s block (the ones most likely to survive a noisy room).
export function strongest(peaks, k) {
  const byBlock = new Map();
  for (const p of peaks) { const b = Math.floor(p.t / FP.block); (byBlock.get(b) || byBlock.set(b, []).get(b)).push(p); }
  const out = [];
  for (const list of byBlock.values()) out.push(...list.sort((a, b) => b.v - a.v).slice(0, k));
  return out.sort((a, b) => a.t - b.t || a.f - b.f);
}
export function talkFilter(spec) {
  const L = repeatPeriod(spec);
  const T = spec.length;
  if (!L) return spec;
  const { fMin, fMax } = FP;
  const out = [];
  const vals = [];
  for (let t = 0; t < T; t++) {
    const idx = [];
    for (let k = -Math.floor(t / L); ; k++) { const u = Math.round(t + k * L); if (u >= T) break; if (u >= 0) idx.push(u); }
    const row = new Float32Array(fMax + 1);
    if (idx.length < 3) { out.push(spec[t]); continue; }
    for (let f = fMin; f <= fMax; f++) {
      vals.length = 0; for (const u of idx) vals.push(spec[u][f]);
      vals.sort((x, y) => x - y);
      const med = vals[vals.length >> 1];
      row[f] = Math.min(spec[t][f], med + 0.2);
    }
    out.push(row);
  }
  return out;
}

// Constellation peaks: [{t, f, v}]
export function findPeaks(spec, { perBlock = FP.perBlock } = {}) {
  const { fMin, fMax, nbF, nbT, block } = FP;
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

export function hashPeaks(peaks, { fanout = FP.fanout } = {}) {
  const { dtMax, dfMax } = FP;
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

// Peaks only (used to try many speeds without redoing the spectrogram)
export function fingerprintPeaks(samples, rate, opts = QUERY) {
  const s = resample(samples, rate);
  let peak = 0;
  for (let i = 0; i < s.length; i++) peak = Math.max(peak, Math.abs(s[i]));
  if (peak > 0) for (let i = 0; i < s.length; i++) s[i] /= peak;
  const spec = spectrogram(s);
  if (opts.talk === 'band') return findPeaks(voiceBandDown(spec), opts);
  return findPeaks(opts.talk ? talkFilter(spec) : spec, opts);
}

// A clip from a phone mic loses some of the song's strongest points to echo and noise, so the clip
// keeps more points and pairs each with more neighbours than the library does. Then the library's
// pairs are still found among them.
export const QUERY = { perBlock: 48, fanout: 16 };

// Undo a speed change: audio played `fScale` times higher and `1/tScale` times faster.
export function hashPeaksScaled(peaks, fScale, tScale, { fanout = QUERY.fanout } = {}) {
  const { dtMax, dfMax, fMax } = FP;
  const hashes = [], times = [];
  const P = peaks.map((p) => ({ t: p.t * tScale, f: Math.round(p.f / fScale) })).filter((p) => p.f > 0 && p.f <= fMax + 40);
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    let made = 0;
    for (let j = i + 1; j < P.length && made < fanout; j++) {
      const b = P[j];
      const dt = Math.round(b.t) - Math.round(a.t);
      if (b.t - a.t < 0.5) continue;
      if (dt < 1) continue;
      if (dt > dtMax) break;
      if (Math.abs(b.f - a.f) > dfMax) continue;
      hashes.push(((a.f & 511) << 15) | ((b.f & 511) << 6) | (dt & 63));
      times.push(Math.round(a.t));
      made++;
    }
  }
  return { hashes: Uint32Array.from(hashes), times: Uint32Array.from(times) };
}

// Speeds to try. DJs move the pitch fader: either the whole song gets faster and higher (no key lock),
// or only faster (key lock). Normal speed first.
export function speedPlan({ range = 0.08, pitchStep = 0.004, timeStep = 0.01 } = {}) {
  const plan = [{ f: 1, t: 1 }];
  for (let k = 1; k * pitchStep <= range + 1e-9; k++) for (const s of [1 + k * pitchStep, 1 - k * pitchStep]) plan.push({ f: s, t: s });
  for (let k = 1; k * timeStep <= range + 1e-9; k++) for (const s of [1 + k * timeStep, 1 - k * timeStep]) plan.push({ f: 1, t: s });
  return plan;
}

// Try every speed, keep the strongest sure match. Off-speed matches must be a bit stronger,
// because trying many speeds gives more chances for a lucky wrong match.
export function matchAnySpeed(match, peaks, { plan = speedPlan(), offSpeedBoost = 1.5, keep = 1 } = {}) {
  let best = null;
  for (const sp of plan) {
    const fp = hashPeaksScaled(peaks, sp.f, sp.t);
    const m = match(fp, sp.f === 1 && sp.t === 1 ? {} : { boost: offSpeedBoost });
    if (m && (!best || m.score > best.score)) best = { ...m, speed: sp.t, keyLock: sp.f === 1 && sp.t !== 1 };
  }
  return best;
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
  match(fp, { boost = 1, minScore = 36 * boost / this.keep, ratio = 3, strongScore = 80 * boost / this.keep, strongRatio = 2, exclude = null } = {}) {
    const counts = new Map();
    const { hashes, times } = fp;
    for (let i = 0; i < hashes.length; i++) {
      const list = this.map.get(hashes[i]);
      if (!list) continue;
      for (const packed of list) {
        const idx = Math.floor(packed / 1048576);
        if (!this.tracks[idx] || (exclude && this.tracks[idx].id === exclude)) continue;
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
