// Daily "Guess the DJ" game. Pure functions.

export const DJS = [
  { name: 'Carl Cox', aliases: ['cox'], clues: ['British house and techno veteran.', 'Known for mixing on three decks at once.', 'Held a legendary residency at Space Ibiza until the club closed in 2016.', 'Catchphrase: "Oh yes, oh yes!"'] },
  { name: 'Peggy Gou', aliases: ['peggy'], clues: ['Born in South Korea, made her name in Berlin.', 'Runs the label Gudu Records.', 'Also started the fashion label Kirin.', 'Had a big 2023 hit with "(It Goes Like) Nanana".'] },
  { name: 'Charlotte de Witte', aliases: ['charlotte dewitte'], clues: ['Belgian techno DJ who grew up near Ghent.', 'Played her early gigs under the alias Raving George.', 'Founded the label KNTXT.', 'Known for hard, dark, fast techno sets on the biggest festival stages.'] },
  { name: 'Amelie Lens', aliases: ['amelie'], clues: ['Belgian techno DJ from Antwerp.', 'Worked as a model before DJing took over.', 'Runs her own event series called Exhale.', 'Founded the label Lenske.'] },
  { name: 'Solomun', aliases: [], clues: ['Born in Bosnia, raised in Hamburg.', 'Co-founded the label Diynamic.', 'Hosted a long-running Ibiza party with "+1" in its name.', 'His real first name is Mladen.'] },
  { name: 'Black Coffee', aliases: [], clues: ['South African house DJ and producer.', 'Holds a long-running residency at Hi Ibiza.', 'Won the 2022 Grammy for Best Dance/Electronic Album.', 'That album was called "Subconsciously".'] },
  { name: 'Dixon', aliases: [], clues: ['Berlin-based DJ with a famously deep record bag.', 'Topped the Resident Advisor DJ poll several years in a row.', 'Co-founded the label Innervisions.', 'Started the live audiovisual project Transmoderna.'] },
  { name: 'Fred again..', aliases: ['fred again', 'fred'], clues: ['British producer who builds tracks from voice memos and found clips.', 'His 2022 Boiler Room London set went viral.', 'Releases an album series called "Actual Life".', 'Known for "Marea (we\'ve lost dancing)" and "Delilah (pull me out of this)".'] },
  { name: 'Tale Of Us', aliases: ['tale of us'], clues: ['Italian duo.', 'The members are Carmine Conte and Matteo Milleri.', 'Founded the label and event series Afterlife.', 'Famous for melodic techno shows with huge visual productions.'] },
  { name: 'Martin Garrix', aliases: ['garrix'], clues: ['Dutch DJ and producer.', 'Broke through as a teenager in 2013.', 'Founded the label STMPD RCRDS.', 'His breakthrough track was "Animals".'] },
  { name: 'Armin van Buuren', aliases: ['armin', 'armin van buren'], clues: ['Dutch trance icon who studied law in Leiden.', 'Voted DJ Mag number 1 a record five times.', 'Runs the label Armada Music.', 'Hosts the weekly radio show "A State of Trance".'] },
  { name: 'Boris Brejcha', aliases: ['brejcha'], clues: ['German producer who calls his sound "high-tech minimal".', 'Runs the label Fckng Serious.', 'Plays long solo sets on festival main stages.', 'Always performs wearing a mask.'] },
  { name: 'Hardwell', aliases: [], clues: ['Dutch DJ from Breda.', 'Founded Revealed Recordings.', 'Voted DJ Mag number 1 in 2013 and 2014.', 'Took a break from touring in 2018 and returned at Ultra in 2022.'] },
];

export const MAX_GUESSES = 4;

export function normName(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// Forgiving: ignores case, accents, punctuation; allows small typos.
export function isCorrect(guess, dj) {
  const g = normName(guess);
  if (!g) return false;
  for (const name of [dj.name, ...dj.aliases]) {
    const n = normName(name);
    if (g === n) return true;
    const allowed = n.length <= 4 ? 0 : n.length <= 8 ? 1 : 2;
    if (levenshtein(g, n) <= allowed) return true;
  }
  return false;
}

export function dateKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function dayNumber(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(2026, 0, 1)) / 86400000);
}

function seededOrder(n, seed = 54) {
  const order = Array.from({ length: n }, (_, i) => i);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function puzzleFor(key, djs = DJS) {
  const order = seededOrder(djs.length);
  const day = dayNumber(key);
  const idx = order[((day % djs.length) + djs.length) % djs.length];
  return { key, number: day + 1, dj: djs[idx] };
}

export function newStats() {
  return { played: 0, wins: 0, streak: 0, best: 0, lastWin: null, dist: [0, 0, 0, 0], today: null };
}

function prevKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d - 1));
}

// Returns a new stats object after a guess. stats.today = {key, guesses, status}
export function guess(stats, key, text, djs = DJS) {
  const s = structuredClone(stats);
  const p = puzzleFor(key, djs);
  if (!s.today || s.today.key !== key) s.today = { key, guesses: [], status: 'playing' };
  const t = s.today;
  if (t.status !== 'playing' || !text.trim()) return s;
  t.guesses.push(text.trim());
  if (isCorrect(text, p.dj)) {
    t.status = 'won';
    s.played++; s.wins++;
    s.streak = s.lastWin === prevKey(key) ? s.streak + 1 : 1;
    s.best = Math.max(s.best, s.streak);
    s.lastWin = key;
    s.dist[t.guesses.length - 1]++;
  } else if (t.guesses.length >= MAX_GUESSES) {
    t.status = 'lost';
    s.played++;
    s.streak = 0;
  }
  return s;
}

export function visibleClues(stats, key, djs = DJS) {
  const p = puzzleFor(key, djs);
  const t = stats.today && stats.today.key === key ? stats.today : { guesses: [], status: 'playing' };
  const n = t.status === 'playing' ? Math.min(t.guesses.length + 1, p.dj.clues.length) : p.dj.clues.length;
  return p.dj.clues.slice(0, n);
}

export function shareText(stats, key, djs = DJS) {
  const p = puzzleFor(key, djs);
  const t = stats.today;
  if (!t || t.key !== key || t.status === 'playing') return '';
  const marks = t.guesses.map((g, i) => (t.status === 'won' && i === t.guesses.length - 1 ? '🟩' : '🟥')).join('');
  return `54VoMusic Guess the DJ #${p.number} ${t.status === 'won' ? t.guesses.length : 'X'}/${MAX_GUESSES}\n${marks}\nStreak: ${stats.streak}`;
}
