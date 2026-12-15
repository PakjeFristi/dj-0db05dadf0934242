// Set link -> title, DJ and tracklist, using the free public endpoints that allow browser access:
// SoundCloud oEmbed (title, uploader, description), Mixcloud API (description, tracklist sections, comments),
// YouTube oEmbed (title, channel only: YouTube gives no description without a key).
import { parseSetUrl, parseTracklist } from './tracklist.js';

export function htmlToText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Keep only lines that look like tracklist lines ("Artist - Title", optional time or number in front).
export function tracksFromText(text) {
  const lines = htmlToText(text).split(/\r?\n/).map((l) => l.trim())
    .filter((l) => /\s[-–—]\s/.test(l) && l.length < 140 && !/https?:\/\//.test(l) && !/^(follow|tickets|booking|contact|instagram|facebook)/i.test(l));
  // "Title (Extended Mix) - Artist" is written the other way round: the mix name belongs to the title
  const mixy = /\((?:[^)]*\b(?:mix|remix|edit|dub|version|bootleg|rework|vip))\)/i;
  return parseTracklist(lines.join('\n')).map((t) => t.artist && mixy.test(t.artist) && !mixy.test(t.title) ? { ...t, artist: t.title, title: t.artist } : t);
}

// "SWEELY | HÖR - Nov 14 / 2024" by "HÖR BERLIN" -> DJ "SWEELY". Channels upload sets of other DJs.
// "HOUSE SET | ..." or "Deep House Mix - ..." names the kind of set, not the DJ
const GENERIC = /^(?:(?:the|my|a|deep|tech|afro|melodic|progressive|minimal|house|techno|trance|disco|garage|dnb|live|dj|guest|summer|winter|club|radio|weekly|monthly|new|best|of|\d+)\s*)*(?:set|mix|mixtape|podcast|session|sessions|show|episode|ep\.?|vol\.?)?(?:\s*#?\d+)?$/i;
export function djFromTitle(title, uploader) {
  const t = String(title || '').replace(/\s+by\s+[^|@]+$/i, '').trim();
  for (const sep of [' | ', ' @ ', ' at ', ' live at ', ' b2b ', ' - ', ' – ']) {
    const i = t.toLowerCase().indexOf(sep.toLowerCase());
    if (i > 0) { const left = t.slice(0, i).trim(); if (GENERIC.test(left)) continue; if (left && left.length <= 40 && sep !== ' b2b ') return left; if (sep === ' b2b ') return t; }
  }
  return uploader || '';
}

// Comments asking or telling an ID: "ID? @ 23:10", "what's the track at 1:02:30", "12:30 Artist - Title"
export function idComments(comments) {
  const out = [];
  const seen = new Set();
  for (const c of comments || []) {
    const txt = htmlToText(c.comment || c.body || '').replace(/(^|\s)@[\w.-]+:?(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
    const key = (c.user?.name || '') + '|' + txt;
    if (!txt || seen.has(key)) continue;
    seen.add(key);
    const tm = txt.match(/(?:^|\s|@)((?:\d{1,2}:)?\d{1,2}:\d{2})\b/);
    const named = tracksFromText(txt.replace(/^.*?((?:\d{1,2}:)?\d{1,2}:\d{2})\s*/, ''));
    if (named.length && named[0].artist) out.push({ kind: 'named', at: tm ? tm[1] : '', text: `${named[0].artist} - ${named[0].title}`, by: c.user?.name || '' });
    else if (/\bid\b|track ?id|what.*(track|song|tune)|anyone know/i.test(txt)) out.push({ kind: 'asked', at: tm ? tm[1] : '', text: txt.slice(0, 140), by: c.user?.name || '' });
  }
  return out;
}

export async function fetchSetInfo(url, { fetch: f = fetch } = {}) {
  const info = parseSetUrl(url);
  if (!info) throw new Error('not a set link');
  if (info.source === 'soundcloud') {
    const r = await f('https://soundcloud.com/oembed?format=json&url=' + encodeURIComponent(info.url));
    if (!r.ok) throw new Error(r.status === 404 ? 'SoundCloud cannot find this link (private or removed?)' : 'SoundCloud did not answer');
    const j = await r.json();
    const title = String(j.title || '').replace(new RegExp('\\s+by\\s+' + (j.author_name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i'), '');
    return { info, title, uploader: j.author_name || '', dj: djFromTitle(title, j.author_name), tracks: tracksFromText(j.description), ids: [], note: 'From the SoundCloud description' };
  }
  if (info.source === 'mixcloud') {
    const base = 'https://api.mixcloud.com' + new URL(info.url).pathname.replace(/\/?$/, '/');
    const r = await f(base);
    if (!r.ok) throw new Error('Mixcloud cannot find this link');
    const j = await r.json();
    let tracks = (j.sections || []).filter((s) => s.track).map((s) => ({ artist: s.track.artist?.name || '', title: s.track.name || '', t: s.start_time ?? null }));
    if (!tracks.length) tracks = tracksFromText(j.description);
    let ids = [];
    try { const c = await (await f(base + 'comments/?limit=100')).json(); ids = idComments((c.data || []).map((x) => ({ comment: x.comment, user: x.user }))); } catch {}
    return { info, title: j.name || '', uploader: j.user?.name || '', dj: djFromTitle(j.name, j.user?.name), tracks: tracks.map((t) => parseTracklist(`${t.t != null ? Math.floor(t.t / 60) + ':' + String(t.t % 60).padStart(2, '0') + ' ' : ''}${t.artist} - ${t.title}`)[0]).filter(Boolean), ids, note: 'From Mixcloud' };
  }
  if (info.source === 'youtube') {
    const r = await f('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(info.url));
    if (!r.ok) throw new Error('YouTube cannot find this link');
    const j = await r.json();
    return { info, title: j.title || '', uploader: j.author_name || '', dj: djFromTitle(j.title, j.author_name), tracks: [], ids: [], note: 'YouTube shares no tracklist with apps. Paste it from the description.' };
  }
  throw new Error('unknown link');
}
