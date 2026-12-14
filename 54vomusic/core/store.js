// App state with persistence, plus crate exports. Pure, storage is injected.
import { newStats } from './game.js';
import { trackKey } from './tracklist.js';

export const STORE_KEY = 'cueline.v1';

export function defaultState() {
  return {
    sets: [],
    crate: [],
    follows: [],
    game: newStats(),
    settings: { gameOn: true, listenSec: 12, chunkSec: 30 },
    points: 0,
    lastVisit: null,
    seenSetIds: [],
  };
}

export function loadState(storage) {
  try {
    const raw = storage.getItem(STORE_KEY);
    if (!raw) return defaultState();
    const data = JSON.parse(raw);
    const d = defaultState();
    return { ...d, ...data, settings: { ...d.settings, ...(data.settings || {}) }, game: { ...d.game, ...(data.game || {}) } };
  } catch {
    return defaultState();
  }
}

export function saveState(storage, state) {
  storage.setItem(STORE_KEY, JSON.stringify(state));
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function addToCrate(state, track, source = '') {
  const key = trackKey(track);
  if (state.crate.some((t) => trackKey(t) === key)) return false;
  state.crate.push({ id: uid(), artist: track.artist, title: track.title, label: track.label || null, isID: !!track.isID, released: track.released ?? null, source, file: track.file || null, added: Date.now() });
  return true;
}

export function follow(state, dj) {
  const n = dj.trim();
  if (!n || state.follows.some((f) => f.toLowerCase() === n.toLowerCase())) return false;
  state.follows.push(n);
  return true;
}

export function unfollow(state, dj) {
  state.follows = state.follows.filter((f) => f.toLowerCase() !== dj.toLowerCase());
}

// Sets by followed DJs that the user has not opened yet.
export function newFromFollowed(state) {
  const f = state.follows.map((x) => x.toLowerCase());
  return state.sets.filter((s) => f.includes((s.dj || '').toLowerCase()) && !state.seenSetIds.includes(s.id));
}

// Naming an unreleased ID earns contribution points.
export function nameId(state, setId, index, artist, title) {
  const set = state.sets.find((s) => s.id === setId);
  if (!set || !set.tracks[index]) return false;
  const tr = set.tracks[index];
  const wasId = tr.isID;
  tr.artist = artist.trim() || tr.artist;
  tr.title = title.trim() || tr.title;
  tr.isID = /^\s*id\s*$/i.test(tr.artist) || /^\s*id\s*$/i.test(tr.title);
  if (wasId && !tr.isID) { state.points += 10; return 10; }
  state.points += 2;
  return 2;
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function crateToCsv(crate) {
  const rows = [['Artist', 'Title', 'Label', 'Unreleased', 'Source']];
  for (const t of crate) rows.push([t.artist, t.title, t.label || '', t.isID ? 'yes' : 'no', t.source || '']);
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

export function crateToM3u(crate) {
  let out = '#EXTM3U\n';
  for (const t of crate) {
    out += `#EXTINF:-1,${t.artist} - ${t.title}\n`;
    out += (t.file || `${t.artist} - ${t.title}`) + '\n';
  }
  return out;
}

export function searchLinks(t) {
  const q = encodeURIComponent(`${t.artist} ${t.title}`);
  return {
    spotify: `https://open.spotify.com/search/${q}`,
    apple: `https://music.apple.com/search?term=${q}`,
    soundcloud: `https://soundcloud.com/search?q=${q}`,
  };
}
