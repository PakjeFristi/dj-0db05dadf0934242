// Tracklists, timestamps, set links, questions and charts. Pure functions.

export function parseTime(str) {
  if (str == null) return null;
  const m = String(str).trim().match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$/);
  if (!m) return null;
  const h = m[1] ? +m[1] : 0, mi = +m[2], s = +m[3];
  if (s > 59 || (m[1] && mi > 59)) return null;
  return h * 3600 + mi * 60 + s;
}

export function formatTime(sec) {
  if (sec == null || isNaN(sec)) return '--:--';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function isIdName(s) {
  return /^\s*id\s*$/i.test(s || '');
}

export function makeTrack(artist, title, extra = {}) {
  artist = (artist || '').trim() || 'ID';
  title = (title || '').trim() || 'ID';
  return { artist, title, isID: isIdName(artist) || isIdName(title), ...extra };
}

// Parse a pasted tracklist. Accepts lines like:
// "00:00 Artist - Title", "[1:02:03] Artist – Title [Label]", "3. Artist - Title", "ID - ID"
export function parseTracklist(text) {
  const out = [];
  for (let raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    line = line.replace(/^\d{1,3}\s*[.)]\s+/, ''); // "1. " or "01) "
    let t = null;
    const tm = line.match(/^[\[(]?((?:\d{1,2}:)?\d{1,3}:\d{2})[\])]?\s*[-–—|:]?\s*/);
    if (tm) { t = parseTime(tm[1]); line = line.slice(tm[0].length); }
    line = line.replace(/^\d{1,3}\s*[.)]\s+/, '');
    let label = null;
    const lm = line.match(/\s*\[([^\]]+)\]\s*$/);
    if (lm) { label = lm[1].trim(); line = line.slice(0, lm.index); }
    const parts = line.split(/\s+[-–—]\s+/);
    if (parts.length < 2) {
      if (!line) continue;
      if (/^id$/i.test(line)) { out.push(makeTrack('ID', 'ID', { t, label })); continue; }
      out.push(makeTrack('', line, { t, label })); // title only
      continue;
    }
    const artist = parts.shift();
    out.push(makeTrack(artist, parts.join(' - '), { t, label }));
  }
  return out;
}

export function tracklistToText(tracks) {
  return tracks
    .map((tr) => `${tr.t != null ? formatTime(tr.t) + ' ' : ''}${tr.artist} - ${tr.title}${tr.label ? ` [${tr.label}]` : ''}`)
    .join('\n');
}

// Track playing at a given second (tracks sorted by t; tracks without t ignored).
export function trackAt(set, sec) {
  const timed = (set.tracks || []).filter((t) => t.t != null).sort((a, b) => a.t - b.t);
  let cur = null;
  for (const tr of timed) {
    if (tr.t <= sec) cur = tr; else break;
  }
  if (cur && set.duration && sec > set.duration) return null;
  return cur;
}

export function parseSetUrl(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, '');
  if (host === 'youtu.be') return { source: 'youtube', id: u.pathname.slice(1).split('/')[0] || null, url: u.href };
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    const id = u.searchParams.get('v') || (u.pathname.match(/^\/(?:live|shorts|embed)\/([\w-]+)/) || [])[1] || null;
    return id ? { source: 'youtube', id, url: u.href } : null;
  }
  if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
    const p = u.pathname.split('/').filter(Boolean);
    return p.length >= 1 ? { source: 'soundcloud', id: p.join('/'), url: u.href } : null;
  }
  if (host === 'mixcloud.com') return { source: 'mixcloud', id: u.pathname, url: u.href };
  return null;
}

// Guess "DJ - Set title" from a link path like soundcloud.com/some-dj/live-at-x
export function guessFromUrl(info) {
  if (!info || info.source !== 'soundcloud') return {};
  const [user, slug] = info.id.split('/');
  const nice = (s) => (s || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
  return { dj: nice(user), title: nice(slug) };
}

// Turn chunk identifications during a recording into a tracklist.
// matches: [{atSec, track:{id,artist,title}|null, offsetSec}]
export function mergeMatches(matches, { gapForId = 90 } = {}) {
  const sorted = [...matches].sort((a, b) => a.atSec - b.atSec);
  const out = [];
  let lastKnownEnd = 0;
  for (const m of sorted) {
    if (!m.track) continue;
    const start = Math.max(0, Math.round(m.atSec - (m.offsetSec || 0)));
    const prev = out[out.length - 1];
    if (prev && prev.trackId === m.track.id) { lastKnownEnd = m.atSec; continue; }
    if (prev && start - lastKnownEnd > gapForId) {
      out.push(makeTrack('ID', 'ID', { t: Math.round(lastKnownEnd + 1), trackId: null }));
    }
    out.push(makeTrack(m.track.artist, m.track.title, { t: Math.max(start, prev ? prev.t + 1 : 0), trackId: m.track.id }));
    lastKnownEnd = m.atSec;
  }
  return out;
}

const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
export const trackKey = (t) => `${norm(t.artist)}|${norm(t.title)}`;

// Everywhere a track was played across sets.
export function wherePlayed(sets, track) {
  const key = trackKey(track);
  const res = [];
  for (const s of sets) for (const t of s.tracks || []) if (trackKey(t) === key) res.push({ set: s, t: t.t });
  return res;
}

export function charts(sets) {
  const tracks = new Map(), artists = new Map(), labels = new Map(), ids = new Map();
  for (const s of sets) {
    for (const t of s.tracks || []) {
      if (t.isID && isIdName(t.artist) && isIdName(t.title)) continue;
      const k = trackKey(t);
      const cur = tracks.get(k) || { artist: t.artist, title: t.title, plays: 0, isID: t.isID };
      cur.plays++; tracks.set(k, cur);
      if (t.isID) ids.set(k, cur);
      if (!isIdName(t.artist)) for (const a of t.artist.split(/\s*(?:,|&| x | feat\.? | ft\.? | vs\.? )\s*/i)) {
        if (!a) continue;
        artists.set(a, (artists.get(a) || 0) + 1);
      }
      if (t.label) labels.set(t.label, (labels.get(t.label) || 0) + 1);
    }
  }
  const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }));
  return {
    tracks: [...tracks.values()].sort((a, b) => b.plays - a.plays || a.artist.localeCompare(b.artist)),
    ids: [...ids.values()].sort((a, b) => b.plays - a.plays),
    artists: top(artists),
    labels: top(labels),
  };
}

// Answer simple questions about the user's sets.
export function answer(question, sets, crate = []) {
  const q = question.trim();
  const ql = norm(q);
  const findSet = () => {
    let best = null, bestLen = 0;
    for (const s of sets) {
      for (const name of [s.title, s.dj]) {
        const n = norm(name);
        if (n && ql.includes(n) && n.length > bestLen) { best = s; bestLen = n.length; }
      }
    }
    return best || sets[0] || null;
  };
  const tm = q.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
  if (tm && /(what|which|track|song|playing|plays|at|@)/i.test(q)) {
    const set = findSet();
    if (!set) return 'Add a set first, then ask me about it.';
    const sec = parseTime(tm[1]);
    const tr = trackAt(set, sec);
    if (!tr) return `I have no track at ${tm[1]} in "${set.title}".`;
    return `At ${formatTime(sec)} in "${set.title}": ${tr.artist} - ${tr.title}${tr.isID ? ' (unreleased ID)' : ''}, from ${formatTime(tr.t)}.`;
  }
  const all = [...sets.flatMap((s) => s.tracks || []), ...crate];
  const findTrack = () => {
    let best = null, bestLen = 0;
    for (const t of all) {
      const n = norm(t.title);
      if (n && !isIdName(t.title) && ql.includes(n) && n.length > bestLen) { best = t; bestLen = n.length; }
    }
    return best;
  };
  if (/released|out yet|\bis .* out\b|release/i.test(q)) {
    const t = findTrack();
    if (!t) return 'I could not find that track in your sets or crate.';
    if (t.released === true) return `${t.artist} - ${t.title} is marked as released.`;
    if (t.isID || t.released === false) return `${t.artist} - ${t.title} is still an unreleased ID as far as your data shows.`;
    return `${t.artist} - ${t.title} has no release info yet. Mark it in the set to keep track.`;
  }
  if (/who played|where.*played|played where|which sets/i.test(q)) {
    const t = findTrack();
    if (!t) return 'I could not find that track in your sets.';
    const plays = wherePlayed(sets, t);
    if (!plays.length) return `${t.artist} - ${t.title} is not in any set yet.`;
    return `${t.artist} - ${t.title} was played in: ` + plays.map((p) => `"${p.set.title}" by ${p.set.dj}${p.t != null ? ' at ' + formatTime(p.t) : ''}`).join('; ') + '.';
  }
  const dm = q.match(/sets?\s+(?:by|from|of)\s+(.+?)\??$/i);
  if (dm) {
    const dj = norm(dm[1]);
    const list = sets.filter((s) => norm(s.dj).includes(dj));
    return list.length ? `Sets by ${dm[1]}: ` + list.map((s) => `"${s.title}"`).join(', ') + '.' : `No sets by ${dm[1]} yet.`;
  }
  return 'Try: "what plays at 45:10 in <set>", "is <track> released?", "who played <track>?" or "sets by <DJ>".';
}
