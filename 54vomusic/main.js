import { fingerprint, downmix, FingerprintIndex } from './core/fingerprint.js';
import { parseTracklist, parseSetUrl, guessFromUrl, formatTime, trackAt, mergeMatches, wherePlayed, charts, answer, tracklistToText } from './core/tracklist.js';
import { loadState, saveState, uid, addToCrate, follow, unfollow, newFromFollowed, nameId, crateToCsv, crateToM3u, searchLinks } from './core/store.js';
import { puzzleFor, guess, visibleClues, shareText, dateKey, MAX_GUESSES } from './core/game.js';
import * as libdb from './core/libdb.js';
import { keyFromUrl, loadRemoteLibrary } from './core/remote-lib.js';
import { identifyClip, listenAndMatch, Agreement, LOOKS, WINDOW } from './core/identify.js';
import { fetchSetInfo } from './core/setinfo.js';
import { bookmarkletCode, decodeImport, setFromPage } from './core/sc-button.js';

const state = loadState(localStorage);
const save = () => saveState(localStorage, state);
const index = new FingerprintIndex();
let libTracks = [];
const remote = { key: keyFromUrl(), index: null, songs: 0, status: '' };
const ui = { tab: 'id', openSet: null, result: null, status: '', libStatus: '', answer: '', recording: null, flipped: false, editing: null, toast: '' };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- audio ----------
let audioCtx;
const ctx = () => (audioCtx ||= new (window.AudioContext || window.webkitAudioContext)());

function nameFromFile(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/^\d{1,3}\s*[-.]\s*/, '');
  const parts = base.split(/\s+[-–]\s+/);
  return parts.length >= 2 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { artist: 'Unknown', title: base.trim() };
}

async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const audio = await ctx().decodeAudioData(buf);
  const chans = [];
  for (let c = 0; c < audio.numberOfChannels; c++) chans.push(audio.getChannelData(c));
  return { samples: downmix(chans), rate: audio.sampleRate };
}

const toB64 = (u32) => { let s = ''; const b = new Uint8Array(u32.buffer); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (str) => { const b = atob(str); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Uint32Array(u.buffer); };

async function loadLibrary() {
  try {
    libTracks = (await libdb.allTracks()).sort((a, b) => a.artist.localeCompare(b.artist));
    for (const t of libTracks) index.add({ id: t.id, artist: t.artist, title: t.title, file: t.file }, { hashes: t.hashes, times: t.times });
  } catch (e) { ui.libStatus = 'Library storage is not available in this browser.'; }
  render();
  if (remote.key) {
    try {
      const r = await loadRemoteLibrary({ key: remote.key, db: libdb, onProgress: (t) => { remote.status = t; const el = $('#remote-status'); if (el) el.textContent = t; } });
      remote.index = r.index; remote.songs = r.songs; remote.status = '';
    } catch (e) {
      remote.status = e.message === 'offline' ? 'Connect to the internet once to load your DJ library.' : e.message === 'wrong key' ? 'This link cannot unlock the DJ library.' : 'Could not load your DJ library. Open the app again to retry.';
    }
    render();
  }
}

async function addLibraryFiles(files) {
  let done = 0, failed = 0;
  for (const file of files) {
    ui.libStatus = `Indexing ${done + 1} of ${files.length}: ${file.name}`; render();
    await new Promise((r) => setTimeout(r, 0));
    try {
      const { samples, rate } = await decodeFile(file);
      const fp = fingerprint(samples, rate);
      const meta = { id: uid(), ...nameFromFile(file.name), file: file.name, duration: fp.duration };
      const rec = { ...meta, hashes: fp.hashes, times: fp.times };
      await libdb.putTrack(rec).catch(() => {});
      index.add(meta, fp);
      libTracks.push(rec);
      done++;
    } catch (e) { failed++; console.warn('Could not index', file.name, e); }
  }
  ui.libStatus = `${done} added${failed ? `, ${failed} could not be read (try WAV, MP3 or M4A)` : ''}.`;
  render();
}

async function removeLibTrack(id) {
  index.remove(id);
  libTracks = libTracks.filter((t) => t.id !== id);
  await libdb.deleteTrack(id).catch(() => {});
  render();
}

function exportIndex() {
  const data = libTracks.map((t) => ({ id: t.id, artist: t.artist, title: t.title, file: t.file, duration: t.duration, h: toB64(t.hashes), t: toB64(t.times) }));
  download('54vomusic-library.json', JSON.stringify({ app: 'cueline', v: 1, tracks: data }), 'application/json');
}

async function importIndex(file) {
  try {
    const data = JSON.parse(await file.text());
    let n = 0;
    for (const t of data.tracks || []) {
      if (libTracks.some((x) => x.id === t.id)) continue;
      const rec = { id: t.id, artist: t.artist, title: t.title, file: t.file, duration: t.duration, hashes: fromB64(t.h), times: fromB64(t.t) };
      await libdb.putTrack(rec).catch(() => {});
      index.add(rec, rec); libTracks.push(rec); n++;
    }
    ui.libStatus = `Imported ${n} tracks.`;
  } catch { ui.libStatus = 'That file is not a 54VoMusic library.'; }
  render();
}

// Match against the DJ library from the link and the songs added or labelled on this phone; best score wins.
const matchers = () => [remote.index && ((fp, o) => remote.index.match(fp, o)), index.size && ((fp, o) => index.match(fp, o))].filter(Boolean);
const librarySize = () => (remote.index ? remote.songs : 0) + index.tracks.filter(Boolean).length;
const NOT_FOUND = 'Not in your library. Try the finders below, or tell 54VoMusic what it is.';

// A whole recording file: look at it the same way the mic does (several moments that must agree).
async function identifyFile(samples, rate) {
  if (!librarySize()) return { error: remote.key && remote.status ? remote.status : 'Your library is empty. Add your tracks below first.' };
  const dur = samples.length / rate;
  const looks = LOOKS.filter((a) => a <= dur + 0.5); if (!looks.length) looks.push(dur);
  let cur = 0;
  const r = await listenAndMatch(matchers(), (sec) => samples.subarray(Math.floor(Math.max(0, cur - sec) * rate), Math.floor(Math.min(dur, cur) * rate)), rate, { looks, wait: async (at) => { cur = at; return true; } });
  const clip = samples.subarray(Math.max(0, samples.length - WINDOW * rate));
  return r && r.sure ? { ...r, clip, rate } : { error: NOT_FOUND, notFound: true, clip, rate };
}

// Teach 54VoMusic a song from a clip you heard (calibrates for this room, mic and pitch): stored on this phone.
async function labelClip(clip, rate, artist, title) {
  const fp = fingerprint(clip, rate);
  const meta = { id: uid(), artist: artist || 'Unknown', title: title || 'Unknown', file: 'labelled clip', duration: fp.duration, labelled: Date.now() };
  const rec = { ...meta, hashes: fp.hashes, times: fp.times };
  await libdb.putTrack(rec).catch(() => {});
  index.add(meta, fp); libTracks.push(rec);
  return meta;
}

// Clip -> WAV (16 kHz mono) so it can be shared to ask "ID?"
function clipToWav(clip, rate, outRate = 16000) {
  const n = Math.floor(clip.length * outRate / rate), b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
  const w = (o, str) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  let pk = 1e-9; for (const x of clip) pk = Math.max(pk, Math.abs(x));
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, clip[Math.floor(i * rate / outRate)] / pk * 0.9)) * 32767, true);
  return new Blob([b], { type: 'audio/wav' });
}
async function shareClip() {
  const r = ui.result; if (!r || !r.clip) return;
  const file = new File([clipToWav(r.clip, r.rate)], '54vomusic-id.wav', { type: 'audio/wav' });
  const text = `ID? Heard this${ui.where ? ' at ' + ui.where : ''}. Anyone know the track?`;
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
  toast('Clip saved. Post it with "ID?"');
}

// Live capture of raw PCM from the mic.
async function startCapture(onChunk) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const ac = ctx();
  if (ac.state === 'suspended') await ac.resume();
  const src = ac.createMediaStreamSource(stream);
  const proc = ac.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  let total = 0;
  proc.onaudioprocess = (e) => { const d = new Float32Array(e.inputBuffer.getChannelData(0)); chunks.push(d); total += d.length; onChunk && onChunk(total / ac.sampleRate); };
  src.connect(proc); proc.connect(ac.destination);
  return {
    rate: ac.sampleRate,
    seconds: () => total / ac.sampleRate,
    lastSamples(sec) {
      const need = Math.floor(sec * ac.sampleRate);
      const out = new Float32Array(Math.min(need, total));
      let pos = out.length, i = chunks.length - 1;
      while (pos > 0 && i >= 0) { const c = chunks[i--]; const take = Math.min(pos, c.length); out.set(c.subarray(c.length - take), pos - take); pos -= take; }
      return out;
    },
    trim(keepSec) { // keep memory bounded during long recordings
      const keep = keepSec * ac.sampleRate; let kept = 0, i = chunks.length;
      while (i > 0 && kept < keep) kept += chunks[--i].length;
      chunks.splice(0, i);
    },
    stop() { proc.disconnect(); src.disconnect(); stream.getTracks().forEach((t) => t.stop()); },
  };
}

async function listen() {
  if (ui.listening) { ui.listening = false; return; } // second tap stops
  if (!librarySize()) { ui.result = { error: remote.key && remote.status ? remote.status : 'Your library is empty. Add your tracks below first.' }; render(); return; }
  ui.listening = true; ui.result = null; ui.status = 'Listening...'; render();
  let cap;
  const max = LOOKS[LOOKS.length - 1];
  try {
    cap = await startCapture((s) => { const el = $('#listen-status'); if (el) el.textContent = s < 21 ? `Listening... ${Math.floor(s)}s (tap to stop)` : `Not sure yet, still listening... ${Math.min(max, Math.floor(s))}s of ${max}s (tap to stop)`; });
    const r = await listenAndMatch(matchers(), (sec) => cap.lastSamples(sec), cap.rate, {
      wait: (at) => new Promise((res) => { const iv = setInterval(() => { if (!ui.listening) { clearInterval(iv); res(false); } else if (cap.seconds() >= at) { clearInterval(iv); res(true); } }, 100); }),
    });
    const clip = cap.lastSamples(WINDOW), rate = cap.rate;
    cap.stop();
    ui.result = r && r.sure ? { ...r, clip, rate } : { error: NOT_FOUND, notFound: true, clip, rate };
    ui.status = '';
  } catch (e) {
    if (cap) cap.stop();
    ui.status = '';
    ui.result = { error: 'Microphone not available. Allow mic access, or use "Identify a recording".' };
  }
  ui.listening = false;
  render();
}

async function toggleRecordSet() {
  if (ui.recording) {
    const rec = ui.recording; ui.recording = null;
    clearInterval(rec.iv); rec.cap.stop();
    const tracks = mergeMatches(rec.matches);
    const set = { id: uid(), title: `Recorded set ${new Date().toLocaleString()}`, dj: 'Unknown', url: '', source: 'recording', duration: Math.round(rec.cap.seconds()), tracks, added: Date.now() };
    state.sets.unshift(set); save();
    ui.tab = 'sets'; ui.openSet = set.id;
    toast(`Saved set with ${tracks.length} tracks`);
    return;
  }
  try {
    const cap = await startCapture();
    const rec = { cap, matches: [], iv: null, agree: new Agreement(), busy: false };
    const { listenSec, chunkSec } = state.settings;
    let next = listenSec;
    rec.iv = setInterval(() => {
      const s = cap.seconds();
      const el = $('#rec-status');
      if (el) el.textContent = `Recording ${formatTime(s)}, ${new Set(rec.matches.filter((m) => m.track).map((m) => m.track.id)).size} tracks found`;
      if (s >= next && !rec.busy) {
        next = s + chunkSec;
        rec.busy = true;
        const win = Math.min(WINDOW, listenSec || WINDOW);
        (librarySize() ? identifyClip(matchers(), cap.lastSamples(win), cap.rate) : Promise.resolve(null)).then((r0) => {
          let r = rec.agree.add(r0, s);
          for (const a of (r0 && r0.alts) || []) if (!r && a.track.id !== r0.track.id) r = rec.agree.add(a, s);
          // window started `win` ago, so the track began at (s - win - offset)
          rec.matches.push({ atSec: s, track: r ? r.track : null, offsetSec: r ? r.offsetSec + win : 0 });
          cap.trim(WINDOW + 2); rec.busy = false;
        });
      }
    }, 500);
    ui.recording = rec; render();
  } catch { toast('Microphone not available'); }
}

// ---------- helpers ----------
function download(name, text, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.dataset.testContent = text.slice(0, 2000);
  document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
}
function toast(msg) { ui.toast = msg; render(); clearTimeout(toast.t); toast.t = setTimeout(() => { ui.toast = ''; render(); }, 2500); }
const getSet = (id) => state.sets.find((s) => s.id === id);

// ---------- views ----------
function viewId() {
  const r = ui.result;
  let res = '';
  const finders = () => {
    const w = ui.where ? encodeURIComponent(ui.where) : '';
    return `<div class="finders">
      <form class="row" data-form="label" id="label-form"><input name="artist" id="label-artist" placeholder="Artist (if you know it)" autocomplete="off"><input name="title" id="label-title" placeholder="Title" autocomplete="off"><button>I know this one</button></form>
      <div class="muted small">Teaches 54VoMusic this song from your clip, so it finds it next time. Only on this phone.</div>
      <h3>Find it elsewhere (free)</h3>
      <ul class="list links">
        <li><a href="https://apps.apple.com/app/id1543739988" target="_blank" rel="noopener" id="f-beatport">Beatport Track ID</a><span class="muted small">Free in the Beatport app: open it, tap Track ID and hold your phone up. Built for club and DJ-set music, so it often knows niche house that Shazam misses.</span></li>
        <li><a href="https://www.google.com/search?q=what+song+is+this" target="_blank" rel="noopener" id="f-google">Google song search</a><span class="muted small">In the Google app: tap the mic, then "Search a song". Google knows many YouTube uploads that Shazam misses.</span></li>
        <li><form class="row" data-form="where"><input name="where" id="where-input" placeholder="Who is playing, or which party?" value="${esc(ui.where || '')}" autocomplete="off"><button class="ghost">Search sets</button></form></li>
        ${w ? `<li><a id="f-1001" href="https://www.1001tracklists.com/search/result.php?main_search=${w}&search_selection=9" target="_blank" rel="noopener">1001Tracklists: tracklists of ${esc(ui.where)}</a></li>
        <li><a id="f-sc" href="https://soundcloud.com/search/sets?q=${w}" target="_blank" rel="noopener">SoundCloud: sets of ${esc(ui.where)}</a><span class="muted small">Check the timestamped comments for "ID?" answers.</span></li>
        <li><a id="f-mc" href="https://www.mixcloud.com/search/?mixcloud_type=cloudcast&q=${w}" target="_blank" rel="noopener">Mixcloud: sets of ${esc(ui.where)}</a></li>` : ''}
        <li><button class="ghost" data-act="share-clip" id="share-clip">Share my clip to ask "ID?"</button><span class="muted small">WhatsApp, Reddit r/IdentifyThisTrack, or the DJ's comments.</span></li>
      </ul></div>`;
  };
  if (r && r.error) res = `<div class="card warn" id="result">${esc(r.error)}${r.notFound && r.clip ? finders() : ''}</div>`;
  else if (r) {
    const plays = wherePlayed(state.sets, r.track);
    const l = searchLinks(r.track);
    res = `<div class="card result" id="result">
      <div class="eyebrow">${r.labelled ? 'Learned from your clip' : `Match${r.agreed ? ', 2 moments agree' : ''}${r.speed && r.speed !== 1 ? `, played ${r.speed > 1 ? '+' : ''}${((r.speed - 1) * 100).toFixed(1)}% speed` : ''}${r.how === 'talking filter' ? ', through the talking' : ''}`}</div>
      <div class="big" id="result-title">${esc(r.track.artist)} - ${esc(r.track.title)}</div>
      ${r.labelled ? '' : `<div class="muted" id="result-offset">Your clip starts ${formatTime(r.offsetSec)} into the track</div>`}
      ${plays.length ? `<div class="muted small">Played in: ${plays.map((p) => esc(p.set.title) + (p.t != null ? ' @' + formatTime(p.t) : '')).join(', ')}</div>` : ''}
      <div class="row"><button data-act="save-result">Save to crate</button><a class="btn ghost" id="open-sc" href="${l.soundcloud}" target="_blank" rel="noopener">Open on SoundCloud</a></div>
      <div class="muted small">Want it in Beats by Gurbie? Add it yourself on SoundCloud. 54VoMusic never adds anything to your playlist.</div></div>`;
  }
  const rec = ui.recording;
  return `
  <section>
    <button class="listen ${ui.listening ? 'on' : ''}" data-act="listen">
      <span class="ring"></span><span id="listen-status">${ui.listening ? esc(ui.status) : 'Tap to ID'}</span></button>
    <div class="row center">
      <label class="btn ghost">Identify a recording<input type="file" accept="audio/*" id="id-file" hidden></label>
      <button class="ghost ${rec ? 'danger' : ''}" data-act="record">${rec ? 'Stop and save set' : 'Record a set'}</button>
    </div>
    ${rec ? `<div class="muted center" id="rec-status">Recording...</div>
      <div class="center"><button class="ghost" data-act="rec-label" id="rec-label-btn">${ui.recLabel ? 'Cancel' : 'I know what is playing'}</button></div>
      ${ui.recLabel ? `<form class="row" data-form="rec-label" id="rec-label-form"><input name="artist" id="rl-artist" placeholder="Artist" autocomplete="off"><input name="title" id="rl-title" placeholder="Title" autocomplete="off"><button>Add now</button></form>` : ''}` : ''}
    ${res}
  </section>
  ${remote.key ? `<section class="card"><h2>Your DJ library <span class="pill" id="remote-count">${remote.index ? remote.songs.toLocaleString() + ' songs' : '...'}</span></h2>
    <div class="muted small" id="remote-status">${esc(remote.status || (remote.index ? 'Ready. Tap to ID.' : 'Loading...'))}</div></section>` : ''}
  <section class="card">
    <h2>${remote.key ? 'Extra songs on this phone' : 'Your track library'} <span class="pill" id="lib-count">${index.tracks.filter(Boolean).length} tracks</span></h2>
    <p class="muted small">Add music files. 54VoMusic fingerprints them on this device and recognises them from the mic. Name files like "Artist - Title".</p>
    <div class="row">
      <label class="btn">Add audio files<input type="file" accept="audio/*,.aiff,.aif" multiple id="lib-files" hidden></label>
      <button class="ghost" data-act="export-lib" ${libTracks.length ? '' : 'disabled'}>Export library</button>
      <label class="btn ghost">Import library<input type="file" accept=".json" id="lib-import" hidden></label>
    </div>
    <div class="muted small" id="lib-status">${esc(ui.libStatus)}</div>
    <ul class="list">${libTracks.map((t) => `<li><span>${esc(t.artist)} - ${esc(t.title)}</span><button class="x" data-act="lib-del" data-id="${t.id}" aria-label="Remove">✕</button></li>`).join('')}</ul>
  </section>`;
}

function viewSets() {
  if (ui.openSet && getSet(ui.openSet)) return viewSet(getSet(ui.openSet));
  const fresh = newFromFollowed(state);
  return `
  <section class="card">
    <h2>Ask about your sets</h2>
    <form class="row" data-form="ask"><input name="q" id="ask-input" placeholder="What plays at 45:10 in ...?" autocomplete="off"><button>Ask</button></form>
    ${ui.answer ? `<div class="answer" id="answer">${esc(ui.answer)}</div>` : ''}
  </section>
  ${fresh.length ? `<section class="card"><h2>New from DJs you follow</h2><ul class="list">${fresh.map((s) => `<li data-act="open-set" data-id="${s.id}"><b>${esc(s.dj)}</b>&nbsp;${esc(s.title)}</li>`).join('')}</ul></section>` : ''}
  <details class="card" id="sc-button-card"><summary><h2>SoundCloud button</h2></summary>
    <p class="muted small">On a computer: drag this button to your bookmarks bar. On a SoundCloud set page, click it: the tracklist and the "ID?" comments land here in Sets. It only reads the page you see. It never adds anything to your playlist.</p>
    <p><a class="btn" id="sc-bookmarklet" href="${esc(bookmarkletCode(location.origin + location.pathname))}">Send to 54VoMusic</a></p>
    <p class="muted small">Tip: scroll down on SoundCloud first so more comments are loaded. For songs in a set nobody named, the free AHA Music browser add-on can name what is playing in the tab.</p>
  </details>
  <details class="card" ${ui.addOpen ?? !state.sets.length ? 'open' : ''} id="add-set">
    <summary><h2>Add a set</h2></summary>
    <form data-form="add-set" class="stack">
      <div class="row"><input name="url" id="set-url" placeholder="YouTube or SoundCloud link"><button type="button" class="ghost" data-act="paste">Paste</button></div>
      <input name="dj" id="set-dj" placeholder="DJ">
      <input name="title" id="set-title" placeholder="Set title">
      <textarea name="tracks" id="set-tracks" rows="6" placeholder="Paste a tracklist, one per line:&#10;0:00 Artist - Title&#10;3:10 Artist - Title [Label]&#10;7:45 ID - ID"></textarea>
      <button id="set-save">Save set</button>
    </form>
  </details>
  <section>
    <h2>Your sets <span class="pill">${state.sets.length}</span></h2>
    ${state.sets.length ? '' : '<p class="muted">No sets yet. Add one above, or record one from the ID tab.</p>'}
    <ul class="list sets">${state.sets.map((s) => `<li data-act="open-set" data-id="${s.id}"><div><b>${esc(s.title)}</b><div class="muted small">${esc(s.dj)} · ${s.tracks.length} tracks${s.source ? ' · ' + esc(s.source) : ''}</div></div><span>›</span></li>`).join('')}</ul>
  </section>`;
}

function viewSet(s) {
  if (!state.seenSetIds.includes(s.id)) { state.seenSetIds.push(s.id); save(); }
  const following = state.follows.some((f) => f.toLowerCase() === (s.dj || '').toLowerCase());
  return `
  <button class="ghost back" data-act="close-set">‹ Sets</button>
  <section class="card">
    <div class="eyebrow">${esc(s.dj)}</div>
    <div class="big" id="set-heading">${esc(s.title)}</div>
    ${s.note ? `<div class="muted small" id="set-note">${esc(s.note)}</div>` : ''}
    ${(s.ids || []).length ? `<div class="small" id="set-ids"><b>From the comments:</b><ul class="list">${s.ids.map((c) => `<li>${c.at ? esc(c.at) + ' ' : ''}${c.kind === 'named' ? esc(c.text) : '<i>ID asked</i>: ' + esc(c.text)}</li>`).join('')}</ul></div>` : ''}
    <div class="row">
      ${s.url ? `<a class="btn ghost" href="${esc(s.url)}" target="_blank" rel="noopener">Open ${esc(s.source)}</a>` : ''}
      ${s.dj && s.dj !== 'Unknown' ? `<button class="ghost" data-act="${following ? 'unfollow' : 'follow'}" data-dj="${esc(s.dj)}" id="follow-btn">${following ? 'Following' : 'Follow ' + esc(s.dj)}</button>` : ''}
      <button class="ghost" data-act="copy-list" data-id="${s.id}">Copy tracklist</button>
      <button class="ghost danger" data-act="del-set" data-id="${s.id}">Delete</button>
    </div>
    <form class="row" data-form="jump" data-id="${s.id}"><input name="t" placeholder="Jump to time, e.g. 45:10" id="jump-input"><button>Find</button></form>
    ${ui.jump ? `<div class="answer" id="jump-answer">${esc(ui.jump)}</div>` : ''}
  </section>
  <ol class="tracks">${s.tracks.map((t, i) => ui.editing === i ? `
    <li class="edit"><form data-form="name-id" data-id="${s.id}" data-i="${i}" class="stack">
      <input name="artist" value="${esc(t.artist)}" placeholder="Artist"><input name="title" value="${esc(t.title)}" placeholder="Title">
      <label class="small"><input type="checkbox" name="released" ${t.released ? 'checked' : ''}> Released</label>
      <div class="row"><button>Save</button><button type="button" class="ghost" data-act="cancel-edit">Cancel</button></div></form></li>` : `
    <li class="${t.isID ? 'id' : ''}"><span class="ts">${formatTime(t.t)}</span>
      <div class="grow"><b>${esc(t.artist)}</b> - ${esc(t.title)}${t.label ? ` <span class="muted small">[${esc(t.label)}]</span>` : ''}${t.isID ? ' <span class="pill id">ID</span>' : ''}${t.released ? ' <span class="pill">released</span>' : ''}</div>
      <button class="x" data-act="edit-track" data-i="${i}" aria-label="Edit">✎</button>
      <button class="x" data-act="crate-track" data-id="${s.id}" data-i="${i}" aria-label="Save to crate">＋</button></li>`).join('')}</ol>`;
}

function viewCrate() {
  return `
  <section>
    <h2>Crate <span class="pill" id="crate-count">${state.crate.length}</span></h2>
    <div class="row">
      <button data-act="exp-csv" ${state.crate.length ? '' : 'disabled'}>Export CSV</button>
      <button class="ghost" data-act="exp-m3u" ${state.crate.length ? '' : 'disabled'}>Export M3U</button>
      <button class="ghost" data-act="exp-txt" ${state.crate.length ? '' : 'disabled'}>Copy as text</button>
    </div>
    ${state.crate.length ? '' : '<p class="muted">Save tracks from the ID tab or from a set. They land here.</p>'}
    <ul class="list crate">${state.crate.map((t) => { const l = searchLinks(t); return `<li><div class="grow"><b>${esc(t.artist)}</b> - ${esc(t.title)}${t.isID ? ' <span class="pill id">ID</span>' : ''}
      <div class="small links"><a href="${l.spotify}" target="_blank" rel="noopener">Spotify</a><a href="${l.apple}" target="_blank" rel="noopener">Apple Music</a><a href="${l.soundcloud}" target="_blank" rel="noopener">SoundCloud</a></div></div>
      <button class="x" data-act="crate-del" data-id="${t.id}" aria-label="Remove">✕</button></li>`; }).join('')}</ul>
  </section>`;
}

function viewCharts() {
  const c = charts(state.sets);
  const list = (items, fmt) => items.length ? `<ol class="chart">${items.slice(0, 10).map(fmt).join('')}</ol>` : '<p class="muted small">Nothing yet.</p>';
  return `
  <section class="card"><h2>Most played tracks</h2><div id="chart-tracks">${list(c.tracks, (t) => `<li><span>${esc(t.artist)} - ${esc(t.title)}</span><b>${t.plays}</b></li>`)}</div></section>
  <section class="card"><h2>Hottest IDs</h2>${list(c.ids, (t) => `<li><span>${esc(t.artist)} - ${esc(t.title)}</span><b>${t.plays}</b></li>`)}</section>
  <section class="card"><h2>Artists</h2><div id="chart-artists">${list(c.artists, (a) => `<li><span>${esc(a.name)}</span><b>${a.count}</b></li>`)}</div></section>
  <section class="card"><h2>Labels</h2>${list(c.labels, (a) => `<li><span>${esc(a.name)}</span><b>${a.count}</b></li>`)}</section>
  <section class="card"><h2>DJs you follow</h2>${state.follows.length ? `<ul class="list">${state.follows.map((f) => `<li><span>${esc(f)}</span><button class="x" data-act="unfollow" data-dj="${esc(f)}">✕</button></li>`).join('')}</ul>` : '<p class="muted small">Follow a DJ from one of their sets.</p>'}
    <form class="row" data-form="follow"><input name="dj" placeholder="Follow a DJ by name" id="follow-input"><button>Follow</button></form></section>`;
}

function viewGame() {
  const key = dateKey();
  const p = puzzleFor(key);
  const g = state.game;
  const today = g.today && g.today.key === key ? g.today : { guesses: [], status: 'playing' };
  const clues = visibleClues(g, key);
  const done = today.status !== 'playing';
  return `
  <section class="card game">
    <div class="eyebrow">Guess the DJ #${p.number}</div>
    <ol class="clues" id="clues">${clues.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
    ${today.guesses.length ? `<div class="guesses">${today.guesses.map((x, i) => `<span class="pill ${today.status === 'won' && i === today.guesses.length - 1 ? 'ok' : 'bad'}">${esc(x)}</span>`).join('')}</div>` : ''}
    ${done ? '' : `<form class="row" data-form="guess"><input name="g" id="guess-input" placeholder="Your guess (${MAX_GUESSES - today.guesses.length} left)" autocomplete="off"><button>Guess</button></form>`}
  </section>
  ${done ? `
  <section class="flip ${ui.flipped ? 'flipped' : ''}" data-act="flip" id="win-card">
    <div class="face front card ${today.status}">
      <div class="big" id="game-result">${today.status === 'won' ? 'You got it!' : 'Out of guesses'}</div>
      <div>It was <b>${esc(p.dj.name)}</b>.</div>
      <div class="muted small">Tap the card for your stats</div>
    </div>
    <div class="face back card">
      <div class="stats"><div><b id="stat-streak">${g.streak}</b>streak</div><div><b>${g.best}</b>best</div><div><b>${g.played}</b>played</div><div><b>${g.played ? Math.round((g.wins / g.played) * 100) : 0}%</b>wins</div></div>
      <div class="dist">${g.dist.map((n, i) => `<div><span>${i + 1}</span><i style="width:${Math.max(6, (n / Math.max(1, ...g.dist)) * 100)}%">${n}</i></div>`).join('')}</div>
    </div>
  </section>
  <div class="row center"><button data-act="share" id="share-btn">Share result</button></div>` : ''}
  <p class="muted small center">New DJ every day. Streak: ${g.streak}</p>`;
}

function viewSettings() {
  const s = state.settings;
  return `<dialog id="settings"><form data-form="settings" class="stack" method="dialog">
    <h2>Settings</h2>
    <label class="switch"><input type="checkbox" name="gameOn" id="opt-game" ${s.gameOn ? 'checked' : ''}> Daily game</label>
    <label>Listen time (seconds) <input type="number" name="listenSec" min="4" max="30" value="${s.listenSec}"></label>
    <label>Record set: check every (seconds) <input type="number" name="chunkSec" min="10" max="120" value="${s.chunkSec}"></label>
    <div class="row"><button type="button" class="ghost" data-act="backup">Back up data</button><label class="btn ghost">Restore<input type="file" accept=".json" id="restore-file" hidden></label></div>
    <div class="muted small">Contribution points: ${state.points}</div>
    <div class="row"><button id="settings-save">Done</button></div>
  </form></dialog>`;
}

const TABS = [['id', 'ID'], ['sets', 'Sets'], ['crate', 'Crate'], ['charts', 'Charts'], ['game', 'Game']];

function render() {
  if (!state.settings.gameOn && ui.tab === 'game') ui.tab = 'id';
  const views = { id: viewId, sets: viewSets, crate: viewCrate, charts: viewCharts, game: viewGame };
  const focused = document.activeElement && document.activeElement.id;
  const keep = {};
  document.querySelectorAll('input[id],textarea[id]').forEach((el) => { if (el.type !== 'file' && el.type !== 'checkbox') keep[el.id] = el.value; });
  const dlgOpen = $('#settings')?.open;
  $('#app').innerHTML = `
    <header><div class="logo">54Vo<span>Music</span></div><div class="pts" title="Contribution points">${state.points} pts</div><button class="x" data-act="settings" aria-label="Settings" id="settings-btn">⚙</button></header>
    <main data-tab="${ui.tab}">${views[ui.tab]()}</main>
    <nav>${TABS.filter(([k]) => k !== 'game' || state.settings.gameOn).map(([k, l]) => `<button data-tab="${k}" class="${ui.tab === k ? 'on' : ''}" id="tab-${k}">${l}</button>`).join('')}</nav>
    ${ui.toast ? `<div class="toast" id="toast">${esc(ui.toast)}</div>` : ''}
    ${viewSettings()}`;
  for (const [id, v] of Object.entries(keep)) { const el = document.getElementById(id); if (el && el.type !== 'file') el.value = v; }
  if (focused) document.getElementById(focused)?.focus();
  if (dlgOpen) $('#settings').showModal();
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('nav [data-tab]');
  if (tabBtn) { ui.tab = tabBtn.dataset.tab; ui.openSet = null; ui.jump = ''; ui.editing = null; render(); return; }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, id = el.dataset.id, i = el.dataset.i != null ? +el.dataset.i : null;
  switch (act) {
    case 'listen': return listen();
    case 'share-clip': return shareClip();
    case 'rec-label': ui.recLabel = !ui.recLabel; render(); return;
    case 'record': return toggleRecordSet();
    case 'save-result': if (ui.result?.track) toast(addToCrate(state, ui.result.track, 'ID') ? 'Saved to crate' : 'Already in your crate'); save(); return;
    case 'lib-del': return removeLibTrack(id);
    case 'export-lib': return exportIndex();
    case 'open-set': ui.openSet = id; ui.jump = ''; ui.editing = null; render(); return;
    case 'close-set': ui.openSet = null; ui.editing = null; render(); return;
    case 'del-set': if (confirmDelete()) { state.sets = state.sets.filter((s) => s.id !== id); ui.openSet = null; save(); render(); } return;
    case 'follow': follow(state, el.dataset.dj); save(); toast(`Following ${el.dataset.dj}`); return;
    case 'unfollow': unfollow(state, el.dataset.dj); save(); render(); return;
    case 'edit-track': ui.editing = i; render(); return;
    case 'cancel-edit': ui.editing = null; render(); return;
    case 'crate-track': { const t = getSet(id).tracks[i]; toast(addToCrate(state, t, getSet(id).title) ? 'Saved to crate' : 'Already in your crate'); save(); return; }
    case 'copy-list': copy(tracklistToText(getSet(id).tracks)); return;
    case 'crate-del': state.crate = state.crate.filter((t) => t.id !== id); save(); render(); return;
    case 'exp-csv': return download('54vomusic-crate.csv', crateToCsv(state.crate), 'text/csv');
    case 'exp-m3u': return download('54vomusic-crate.m3u', crateToM3u(state.crate), 'audio/x-mpegurl');
    case 'exp-txt': return copy(state.crate.map((t) => `${t.artist} - ${t.title}`).join('\n'));
    case 'flip': ui.flipped = !ui.flipped; render(); return;
    case 'share': { const txt = shareText(state.game, dateKey()); if (navigator.share) navigator.share({ text: txt }).catch(() => copy(txt)); else copy(txt); return; }
    case 'settings': $('#settings').showModal(); return;
    case 'backup': return download('54vomusic-backup.json', JSON.stringify(state), 'application/json');
    case 'paste': try { const t = await navigator.clipboard.readText(); $('#set-url').value = t.trim(); fillFromUrl(); } catch { toast('Paste the link by hand'); } return;
  }
});

function confirmDelete() { return window.__cuelineNoConfirm || window.confirm('Delete this set?'); }
function copy(text) { (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast('Copied'), () => { download('54vomusic.txt', text); }); }

function fillFromUrl() {
  const info = parseSetUrl($('#set-url').value);
  if (!info) return;
  const g = guessFromUrl(info);
  if (g.dj && !$('#set-dj').value) $('#set-dj').value = g.dj;
  if (g.title && !$('#set-title').value) $('#set-title').value = g.title;
}

document.addEventListener('input', (e) => { if (e.target.id === 'set-url') fillFromUrl(); });
// remember whether the "Add a set" form is open, so re-renders don't collapse it
document.addEventListener('toggle', (e) => { if (e.target.id === 'add-set') ui.addOpen = e.target.open; }, true);

document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-form]');
  if (!f) return;
  e.preventDefault();
  const d = Object.fromEntries(new FormData(f));
  switch (f.dataset.form) {
    case 'ask': ui.answer = answer(d.q || '', state.sets, state.crate); render(); return;
    case 'label': {
      const r = ui.result; if (!r || !r.clip || !(d.title || '').trim()) { toast('Type at least the title'); return; }
      labelClip(r.clip, r.rate, (d.artist || '').trim(), d.title.trim()).then((meta) => {
        addToCrate(state, { artist: meta.artist, title: meta.title }, 'Labelled by you'); save();
        ui.result = { track: meta, score: 0, second: 0, offsetSec: 0, confidence: 1, labelled: true }; render();
        toast('Learned. Next time it knows this one');
      });
      return;
    }
    case 'rec-label': {
      const rec = ui.recording; if (!rec || !(d.title || '').trim()) { toast('Type at least the title'); return; }
      const at = rec.cap.seconds();
      labelClip(rec.cap.lastSamples(WINDOW), rec.cap.rate, (d.artist || '').trim(), d.title.trim()).then((meta) => {
        rec.matches.push({ atSec: at, track: meta, offsetSec: 0, labelled: true });
        ui.recLabel = false; render(); toast(`Added at ${formatTime(at)} and learned`);
      });
      return;
    }
    case 'where': ui.where = (d.where || '').trim(); render(); return;
    case 'add-set': {
      const info = d.url ? parseSetUrl(d.url) : null;
      if (d.url && !info) { toast('That link is not YouTube, SoundCloud or Mixcloud'); return; }
      let tracks = parseTracklist(d.tracks);
      if (!d.title && !info && !tracks.length) { toast('Add a link, a title or a tracklist'); return; }
      const finish = (got) => {
        const g = guessFromUrl(info);
        if (got && !tracks.length) tracks = got.tracks;
        const typed = (v, guess) => v && v !== guess ? v : ''; // a value filled in from the link slug is only a guess
        const set = { id: uid(), title: typed(d.title, g.title) || got?.title || g.title || 'Untitled set', dj: typed(d.dj, g.dj) || got?.dj || g.dj || 'Unknown', url: info ? info.url : '', source: info ? info.source : '', tracks, ids: got?.ids || [], note: got ? `${got.note}${got.uploader && got.uploader !== got.dj ? `, uploaded by ${got.uploader}` : ''}` : '', added: Date.now() };
        state.sets.unshift(set); save();
        f.reset(); ['set-url', 'set-dj', 'set-title', 'set-tracks'].forEach((x) => { const el = document.getElementById(x); if (el) el.value = ''; });
        ui.openSet = set.id; ui.addOpen = false; render();
        toast(tracks.length ? `Set saved with ${tracks.length} tracks` : 'Set saved. No tracklist found online: paste it or record the set');
      };
      if (info && !tracks.length) { toast('Getting the tracklist...'); fetchSetInfo(info.url).then(finish, (e) => { finish(null); toast(e.message); }); }
      else finish(null);
      return;
    }
    case 'jump': {
      const s = getSet(f.dataset.id);
      const res = answer(`what plays at ${d.t} in ${s.title}`, [s]);
      ui.jump = /^\d/.test((d.t || '').trim()) ? res : 'Type a time like 45:10'; render(); return;
    }
    case 'name-id': {
      const pts = nameId(state, f.dataset.id, +f.dataset.i, d.artist || '', d.title || '');
      getSet(f.dataset.id).tracks[+f.dataset.i].released = !!d.released;
      ui.editing = null; save(); toast(`Thanks! +${pts} points`); return;
    }
    case 'follow': if (follow(state, d.dj || '')) { save(); toast(`Following ${d.dj}`); } return;
    case 'guess': state.game = guess(state.game, dateKey(), d.g || ''); ui.flipped = false; save(); render(); return;
    case 'settings':
      state.settings.gameOn = !!d.gameOn;
      state.settings.listenSec = Math.min(30, Math.max(4, +d.listenSec || 10));
      state.settings.chunkSec = Math.min(120, Math.max(10, +d.chunkSec || 30));
      save(); $('#settings').close(); render(); return;
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'lib-files' && t.files.length) return addLibraryFiles([...t.files]);
  if (t.id === 'lib-import' && t.files[0]) return importIndex(t.files[0]);
  if (t.id === 'id-file' && t.files[0]) {
    ui.result = null; ui.listening = true; ui.status = 'Analysing...'; render();
    try { const { samples, rate } = await decodeFile(t.files[0]); ui.result = await identifyFile(samples, rate); }
    catch { ui.result = { error: 'Could not read that audio file.' }; }
    ui.listening = false; render(); return;
  }
  if (t.id === 'restore-file' && t.files[0]) {
    try { const data = JSON.parse(await t.files[0].text()); Object.assign(state, loadState({ getItem: () => JSON.stringify(data) })); save(); toast('Restored'); }
    catch { toast('Not a 54VoMusic backup'); }
  }
});

// A set sent by the "Send to 54VoMusic" button on a SoundCloud page
try {
  const d = decodeImport(location.hash);
  if (d) {
    const set = setFromPage(d); state.sets.unshift(set); save();
    ui.tab = 'sets'; ui.openSet = set.id; history.replaceState(null, '', location.pathname + location.search);
    setTimeout(() => toast(`Set added: ${set.tracks.length} tracks, ${set.ids.length} ID comments`), 50);
  }
} catch (e) { console.warn('import failed', e); }

window.__cueline = { state, index, ui, remote };
state.lastVisit = Date.now(); save();
render();
loadLibrary();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
