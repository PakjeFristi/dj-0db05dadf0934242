// Turns a clip into a song: tries normal sound, then the talking filter, then other speeds (DJ pitch fader).
// Returns the best candidate with `sure` = clearly ahead of every other song.
// Less clear candidates become sure when two moments of listening agree (see Agreement).
import { fingerprintPeaks, hashPeaksScaled, speedPlan, QUERY } from './fingerprint.js';

const pause = () => new Promise((r) => setTimeout(r, 0));
// sure: clearly ahead at normal speed; sureOffSpeed: trying many speeds gives more lucky matches, so ask more;
// agree: how far ahead each of two agreeing moments must be.
// Only a normal-speed, unfiltered answer can be sure on its own. Answers found at another speed or through
// the talking filter must be confirmed by a second moment (tests showed all false matches came from those).
export const RULES = { loose: 1.6, sure: 3, agree: 2, agreeFiltered: 2.5, range: 0.06 };

// matchers: list of (fp, opts) => match|null
export async function identifyClip(matchers, samples, rate, { speeds = true, onStep, rules = RULES } = {}) {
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
  const keep = (r) => { if (r && (!found || (r.sure && !found.sure) || (r.sure === found.sure && r.score > found.score))) found = r; };
  for (const v of views) {
    onStep && onStep(v.name);
    peaks[v.name] = fingerprintPeaks(samples, rate, { ...QUERY, talk: v.talk });
    keep(mark(withHow(best(hashPeaksScaled(peaks[v.name], 1, 1), { boost: v.boost }), v.name, 1, false)));
    if (found && found.sure) return found;
    await pause();
  }
  if (!speeds) return found;
  onStep && onStep('other speeds');
  const plan = speedPlan({ range: rules.range }).slice(1);
  for (let i = 0; i < plan.length; i++) {
    const sp = plan[i];
    for (const v of views) keep(mark(withHow(best(hashPeaksScaled(peaks[v.name], sp.f, sp.t), { boost: v.boost * 1.4 }), v.name, sp.t, sp.f === 1)));
    if (i % 8 === 7) await pause();
  }
  return found;
}
const withHow = (r, how, speed, keyLock) => r && { ...r, how, speed, keyLock };

// Keep listening: a candidate becomes sure when it was already sure, or when an earlier moment
// named the same song at a position that fits the time that passed.
export class Agreement {
  constructor({ tolerance = 1.5, ratio = RULES.agree, ratioFiltered = RULES.agreeFiltered } = {}) { this.seen = []; this.tolerance = tolerance; this.ratio = ratio; this.ratioFiltered = ratioFiltered; }
  add(r, atSec) {
    if (!r) return null;
    if (r.sure) return r;
    if (r.score < (r.how === 'talking filter' ? this.ratioFiltered : this.ratio) * Math.max(1, r.second)) return null;
    for (const p of this.seen) {
      if (p.r.track.id !== r.track.id || atSec - p.at < 2 || Math.abs((p.r.speed || 1) - (r.speed || 1)) > 0.01) continue;
      const expect = (atSec - p.at) * (r.speed || 1);
      if (Math.abs(r.offsetSec - p.r.offsetSec - expect) <= this.tolerance) return { ...r, sure: true, agreed: true };
    }
    this.seen.push({ r, at: atSec });
    return null;
  }
}

// When to look while listening: first look after 6 s, then every 3 s, up to `maxSec`.
// Each look uses the last 12 s at most; other speeds are only tried from 9 s on.
export const LOOKS = [6, 9, 12, 15, 18, 21];
export const WINDOW = 12;
export async function listenAndMatch(matchers, getLast, rate, { looks = LOOKS, wait = async () => {}, onLook } = {}) {
  const agree = new Agreement();
  let last = null;
  for (const at of looks) {
    if ((await wait(at)) === false) break;
    // other speeds cost the most time: try them every 6 s (9, 15, 21), enough for two agreeing moments
    const r = await identifyClip(matchers, getLast(Math.min(at, WINDOW)), rate, { speeds: at >= 9 && (at - 9) % 6 === 0 });
    if (r) last = r;
    const sure = agree.add(r, at);
    onLook && onLook(at, r, sure);
    if (sure) return { ...sure, at };
  }
  return last ? { ...last, sure: false } : null;
}
