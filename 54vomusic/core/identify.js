// Turns a clip into a song: tries normal sound, then the talking filter, then other speeds (DJ pitch fader).
// Returns the best candidate with `sure` = clearly ahead of every other song.
// Less clear candidates become sure when two moments of listening agree (see Agreement).
import { fingerprintPeaks, hashPeaksScaled, speedPlan, QUERY, sameSong } from './fingerprint.js';

const pause = () => new Promise((r) => setTimeout(r, 0));
// sure: clearly ahead at normal speed; sureOffSpeed: trying many speeds gives more lucky matches, so ask more;
// agree: how far ahead each of two agreeing moments must be.
// Only a normal-speed, unfiltered answer can be sure on its own. Answers found at another speed or through
// the talking filter must be confirmed by a second moment (tests showed all false matches came from those).
export const RULES = { loose: 1.6, sure: 3, agree: 2, agreeFiltered: 2.5, agreeLoop: 2.5, range: 0.06 };

// matchers: list of (fp, opts) => match|null
export async function identifyClip(matchers, samples, rate, { speeds = true, plan: onlyPlan = null, onStep, rules = RULES } = {}) {
  const loose = { ratio: rules.loose, strongRatio: rules.loose };
  const best = (fp, opts) => {
    let b = null;
    for (const m of matchers) { const r = m(fp, { ...loose, ...opts }); if (r && (!b || r.score > b.score)) b = r; }
    return b;
  };
  const mark = (r) => r && { ...r, sure: r.speed === 1 && r.how === 'normal' && r.score >= rules.sure * Math.max(1, r.second) };
  const views = [{ name: 'normal', talk: false, boost: 1 }, { name: 'talking filter', talk: true, boost: 1.25 }];
  const peaks = {};
  let found = null;
  // every candidate that was best in its own way (normal, talking filter, other speed): the listener
  // checks each of them against earlier moments, so a lucky off-speed hit can't hide the real song
  const alts = {};
  const done = () => found && { ...found, alts: Object.values(alts) };
  const keep = (r) => {
    if (r) { const k = r.speed === 1 && !r.keyLock ? r.how : 'speed'; if (!alts[k] || r.score > alts[k].score) alts[k] = r; }
    if (r && (!found || (r.sure && !found.sure) || (r.sure === found.sure && r.score > found.score))) found = r;
  };
  for (const v of views) {
    onStep && onStep(v.name);
    peaks[v.name] = fingerprintPeaks(samples, rate, { ...QUERY, talk: v.talk });
    keep(mark(withHow(best(hashPeaksScaled(peaks[v.name], 1, 1), { boost: v.boost }), v.name, 1, false)));
    if (found && found.sure) return done();
    await pause();
  }
  if (!speeds && !(onlyPlan && onlyPlan.length)) return done();
  onStep && onStep('other speeds');
  const plan = speeds ? speedPlan({ range: rules.range }).slice(1) : onlyPlan;
  for (let i = 0; i < plan.length; i++) {
    const sp = plan[i];
    for (const v of views) keep(mark(withHow(best(hashPeaksScaled(peaks[v.name], sp.f, sp.t), { boost: v.boost * 1.4 }), v.name, sp.t, sp.f === 1)));
    if (i % 8 === 7) await pause();
  }
  return done();
}
const withHow = (r, how, speed, keyLock) => r && { ...r, how, speed, keyLock };

// Keep listening: a candidate becomes sure when it was already sure, or when an earlier moment
// named the same song at a position that fits the time that passed.
export class Agreement {
  constructor({ tolerance = 1.5, ratio = RULES.agree, ratioFiltered = RULES.agreeFiltered, loopRatio = RULES.agreeLoop } = {}) {
    this.seen = []; this.tolerance = tolerance; this.ratio = ratio; this.ratioFiltered = ratioFiltered; this.loopRatio = loopRatio;
  }
  // atSec: when this moment was heard; startSec: where the listened piece starts (the offset belongs to that)
  add(r, atSec, startSec = atSec) {
    if (!r) return null;
    if (r.sure) return r;
    const need = r.how === 'talking filter' ? this.ratioFiltered : this.ratio;
    const ratio = r.score / Math.max(1, r.second);
    if (ratio < need) return null;
    // talking filter AND another speed: two stretches at once let big 'hub' songs win by luck (tests: all such hits were wrong)
    if (r.how === 'talking filter' && (r.speed !== 1 || r.keyLock)) return null;
    for (const p of this.seen) {
      if (atSec - p.at < 2 || Math.abs((p.r.speed || 1) - (r.speed || 1)) > 0.0105) continue;
      if (p.r.track.id !== r.track.id && !sameSong(p.r.track, r.track)) continue;
      const expect = (startSec - p.start) * (r.speed || 1);
      if (Math.abs(r.offsetSec - p.r.offsetSec - expect) <= this.tolerance) return { ...r, sure: true, agreed: true };
      // house loops repeat, so the position can land on another repeat of the same bars:
      // then both moments must be clearly ahead on their own (not through the talking filter: it lets hub songs win)
      if (r.how !== 'talking filter' && p.r.how !== 'talking filter' && Math.min(ratio, p.ratio) >= this.loopRatio) return { ...r, sure: true, agreed: true };
    }
    this.seen.push({ r, at: atSec, start: startSec, ratio });
    return null;
  }
}

// When to look while listening: first look after 6 s, then every 3 s, up to `maxSec`.
// Each look uses the last 12 s at most; other speeds are only tried from 9 s on.
// The speed an off-speed candidate was found at, plus its neighbours: cheap to re-check at the next look,
// so a pitched song gets a second moment to agree with (a full speed search only runs every 6 s).
export function hintPlan(r, range = RULES.range) {
  if (!r || !r.speed || (r.speed === 1 && !r.keyLock)) return [];
  const out = [];
  const step = r.keyLock ? 0.01 : 0.004;
  for (const d of [-step, 0, step]) {
    const s = +(r.speed + d).toFixed(4);
    if (s === 1 || Math.abs(s - 1) > range + 1e-9) continue;
    out.push(r.keyLock ? { f: 1, t: s } : { f: s, t: s });
  }
  return out;
}

export const LOOKS = [6, 9, 12, 15, 18, 21];
export const WINDOW = 12;
export async function listenAndMatch(matchers, getLast, rate, { looks = LOOKS, wait = async () => {}, onLook } = {}) {
  const agree = new Agreement();
  let last = null;
  let hints = [];
  for (const at of looks) {
    if ((await wait(at)) === false) break;
    // other speeds cost the most time: try them every 6 s (9, 15, 21), enough for two agreeing moments
    const full = at >= 9 && (at - 9) % 6 === 0;
    const r = await identifyClip(matchers, getLast(Math.min(at, WINDOW)), rate, { speeds: full, plan: full ? null : hints });
    if (r) last = r;
    const h = hintPlan(((r && r.alts) || []).find((a) => a.speed !== 1 || a.keyLock));
    if (h.length) hints = h;
    // the piece looked at is the last WINDOW seconds, so it starts at 0 until WINDOW seconds have passed
    const start = at - Math.min(at, WINDOW);
    let sure = agree.add(r, at, start);
    for (const a of (r && r.alts) || []) {
      if (sure) break;
      if (a.track.id === r.track.id && a.speed === r.speed && a.how === r.how) continue;
      sure = agree.add(a, at, start);
    }
    onLook && onLook(at, r, sure);
    if (sure) return { ...sure, at };
  }
  return last ? { ...last, sure: false } : null;
}
