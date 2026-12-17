// Motore di Scouting: "sono una label, con chi mi conviene collaborare?"
//
// Modulo puro (niente DOM): lo stesso codice gira nel sito e in preprocess/backtest.mjs, che
// misura quanto i criteri ritrovano collaborazioni reali nascoste.
//
// Un "act" è un artista o un gruppo. Una proposta è una coppia (act della label, act esterno);
// il punteggio è la media pesata di cinque criteri, tutti in [0, 1].

export const CRITERIA = [
  { k: 'near', name: 'Vicinanza', short: 'Vicinanza', desc: 'Quanto è facile arrivare a lui passando da contatti comuni' },
  { k: 'genre', name: 'Affinità di genere', short: 'Genere', desc: 'Generi musicali in comune; quelli rari contano più del generico pop' },
  { k: 'career', name: 'Carriera', short: 'Carriera', desc: 'Quanto sono vicini gli anni di debutto' },
  { k: 'pop', name: 'Popolarità', short: 'Popolarità', desc: 'Numero di edizioni di Wikipedia che ne parlano' },
  { k: 'fresh', name: 'Nuovi contatti', short: 'Contatti', desc: 'Nodi della rete che oggi non raggiungi in 3 passi e raggiungeresti' },
];

export const OBJECTIVES = {
  audience: {
    name: 'Nuovo pubblico', desc: 'Nomi noti che aprono scene che oggi non tocchi',
    weights: { near: 2, genre: 1, career: 1, pop: 4, fresh: 4 },
  },
  genre: {
    name: 'Rafforzare un genere', desc: 'Specialisti del genere che vuoi far crescere',
    weights: { near: 3, genre: 5, career: 1, pop: 2, fresh: 1 },
  },
  relaunch: {
    name: 'Rilanciare un artista', desc: 'Nomi più giovani e popolari accanto a un tuo veterano',
    weights: { near: 2, genre: 2, career: 4, pop: 4, fresh: 1 },
  },
};

export const FAMILY_LABEL = {
  pop: 'pop', hiphop: 'hip hop', rnb: 'R&B e soul', rock: 'rock e indie', electro: 'dance ed elettronica',
  ballad: 'ballad', acoustic: 'folk e acustico', jazz: 'jazz e classica', trot: 'trot',
};

const REACH = 3;          // passi entro cui un contatto è "raggiungibile"
const COLLECTIVE = 25;    // oltre questi membri un "gruppo" è un progetto collettivo (SMTOWN)
const RESTART = 0.3;      // probabilità di ripartenza del cammino casuale
const STEPS = 12;
const inScope = (a, b) => b <= 2 * a + 5; // "alla portata": notorietà al più doppia (+5)

/**
 * @param G       grafo indicizzato (data.js)
 * @param raw     contenuto di scouting.json
 * @param hidden  insieme di archi da ignorare (solo per il backtest)
 */
export function createScout(G, raw, hidden = new Set()) {
  const N = G.nodes.length;
  const adj = hidden.size ? G.adj.map((l) => l.filter((x) => !hidden.has(x.e))) : G.adj;
  const info = G.nodes.map((n) => raw.acts[n.id] || null);
  const members = (n) => adj[n.idx].filter((x) => x.e.rel === 'membership' && x.n.macro === 'artist').length;
  const collective = G.nodes.map((n) => n.macro === 'group' && members(n) > COLLECTIVE);
  const usable = (n) => !!info[n.idx] && !info[n.idx].off && !collective[n.idx];

  /* ---- label di appartenenza: diretta, altrimenti quella del gruppo ---- */
  const labelsOf = G.nodes.map((n) => {
    if (n.macro === 'label') return [];
    const direct = adj[n.idx].filter((x) => x.e.rel === 'management').map((x) => ({ label: x.n, via: null }));
    if (direct.length) return direct;
    const out = [];
    for (const { n: g, e } of adj[n.idx]) {
      if (e.rel !== 'membership' || e.sub === 'ambiguous' || g.macro !== 'group' || collective[g.idx]) continue;
      for (const x of adj[g.idx]) {
        if (x.e.rel === 'management' && !out.some((o) => o.label === x.n)) out.push({ label: x.n, via: g });
      }
    }
    return out;
  });
  const rosters = new Map();
  for (const n of G.nodes) for (const { label } of labelsOf[n.idx]) {
    if (!rosters.has(label)) rosters.set(label, []);
    rosters.get(label).push(n);
  }
  const acts = G.nodes.filter((n) => n.macro !== 'label' && usable(n));
  const labels = [...rosters].map(([label, roster]) => ({ label, size: roster.length, usable: roster.filter(usable).length }))
    .filter((l) => l.usable > 0).sort((a, b) => b.usable - a.usable || b.size - a.size);

  /* ---- generi: peso inverso alla diffusione, "pop" da solo dice poco ---- */
  const freq = {};
  for (const n of acts) for (const f of info[n.idx].genres || []) freq[f] = (freq[f] || 0) + 1;
  const withGenre = acts.filter((n) => info[n.idx].genres).length || 1;
  const gw = (f) => Math.log(1 + withGenre / (freq[f] || 1));
  const gsum = (l) => l.reduce((s, f) => s + gw(f), 0);
  const genreSim = (a, b) => {
    if (!a || !b) return NaN;
    return gsum(a.filter((f) => b.includes(f))) / (Math.max(gsum(a), gsum(b)) + 0.5);
  };
  // quanto b è specializzato nel genere scelto; vale meno se il tuo act quel genere non lo fa
  const specialization = (b, a, target) => (b ? (gw(target) / gsum(b)) * (a?.includes(target) ? 1 : 0.6) : NaN);

  /* ---- vicinanza: cammino casuale con ripartenza dall'act ---- */
  const walks = new Map();
  function walk(src) {
    if (walks.has(src)) return walks.get(src);
    let p = new Float64Array(N);
    p[src.idx] = 1;
    for (let s = 0; s < STEPS; s++) {
      const q = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        if (!p[i]) continue;
        const l = adj[i];
        if (!l.length) { q[src.idx] += p[i]; continue; }
        const share = ((1 - RESTART) * p[i]) / l.length;
        for (const x of l) q[x.n.idx] += share;
        q[src.idx] += RESTART * p[i];
      }
      p = q;
    }
    walks.set(src, p);
    return p;
  }

  /** Distanze in passi da un insieme di nodi, fino a max. */
  function distances(sources, max = Infinity) {
    const d = new Int16Array(N).fill(-1);
    let frontier = [];
    for (const n of sources) if (d[n.idx] < 0) { d[n.idx] = 0; frontier.push(n.idx); }
    for (let k = 1; k <= max && frontier.length; k++) {
      const next = [];
      for (const i of frontier) for (const x of adj[i]) if (d[x.n.idx] < 0) { d[x.n.idx] = k; next.push(x.n.idx); }
      frontier = next;
    }
    return d;
  }

  /** Catena più corta di contatti tra due act (null se non esiste). */
  function path(a, b) {
    const prev = new Map([[a, null]]);
    let frontier = [a];
    while (frontier.length && !prev.has(b)) {
      const next = [];
      for (const u of frontier) for (const { n: v } of adj[u.idx]) if (!prev.has(v)) { prev.set(v, u); next.push(v); }
      frontier = next;
    }
    if (!prev.has(b)) return null;
    const out = [];
    for (let n = b; n; n = prev.get(n)) out.unshift(n);
    return out;
  }

  /** Nodi che la label raggiungerebbe in 3 passi solo grazie a una collaborazione con b. */
  function gained(reached, b) {
    const d = distances([b], REACH - 1);
    return G.nodes.filter((n) => d[n.idx] >= 0 && reached[n.idx] < 0);
  }

  /* ---- scale 0-1 che conservano le distanze (coi percentili i primi sarebbero tutti uguali) ---- */
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  /** Logaritmica tra la mediana (0) e il 99,9° percentile (1) delle probabilità non nulle. */
  const logScale = (values) => {
    const s = Float64Array.from(values.filter((v) => v > 0)).sort();
    if (!s.length) return () => 0;
    const lo = Math.log(s[s.length >> 1]), hi = Math.log(s[Math.floor((s.length - 1) * 0.999)]);
    return (v) => (v > 0 && hi > lo ? clamp01((Math.log(v) - lo) / (hi - lo)) : 0);
  };
  const sqrtScale = (values) => { const max = Math.max(1, ...values); return (v) => Math.sqrt(v / max); };

  /** Due label associate sono di fatto la stessa azienda se condividono il nome o un quinto degli act
   *  (es. Core Contents Media, poi MBK): proporre i suoi act non avrebbe senso. */
  function sameCompany(label, { n: other, e }) {
    if (e.rel !== 'label') return false;
    if (e.sub === 'sublabel') return true;
    const a = rosters.get(label) || [], b = rosters.get(other) || [];
    const shared = b.filter((n) => a.includes(n)).length;
    return shared > 0 && shared / Math.min(a.length, b.length) >= 0.2;
  }

  /* ---- tutto ciò che non dipende dai pesi, calcolato una volta per label ---- */
  const prepared = new Map();
  function prepare(label) {
    if (prepared.has(label)) return prepared.get(label);
    const roster = rosters.get(label) || [];
    const inRoster = new Set(roster);
    const ids = new Set(roster.map((n) => info[n.idx]?.q).filter(Boolean)); // stessa persona, altro nodo
    const sameFirm = new Set(adj[label.idx].filter((x) => sameCompany(label, x)).map((x) => x.n));
    const own = roster.filter(usable);
    const cands = acts.filter((n) => !inRoster.has(n) && !ids.has(info[n.idx].q)
      && !labelsOf[n.idx].some((l) => sameFirm.has(l.label)));
    const reached = distances([...roster, label], REACH);
    const raws = own.map((a) => { const w = walk(a); return cands.map((b) => w[b.idx]); });
    const nearP = logScale(raws.flat());
    const near = raws.map((r) => Float32Array.from(r, nearP));
    const newNodes = cands.map((b) => gained(reached, b).length);
    const freshP = sqrtScale(newNodes), popP = sqrtScale(cands.map((b) => info[b.idx].pop));
    const p = {
      label, roster, own, cands, reached, near, newNodes,
      reachedCount: reached.reduce((s, d) => s + (d >= 0), 0),
      fresh: newNodes.map(freshP), pop: cands.map((b) => popP(info[b.idx].pop)),
      linked: own.map((a) => new Set(adj[a.idx].map((x) => x.n))),
    };
    prepared.set(label, p);
    return p;
  }

  const careerOf = (objective, a, b) => {
    if (!a.start || !b.start) return NaN;
    // nel rilancio serve qualcuno di più giovane, altrimenti un coetaneo
    if (objective === 'relaunch') return Math.max(0, Math.min(1, (b.start - a.start) / 8));
    return Math.max(0, 1 - Math.abs(b.start - a.start) / 15);
  };

  /** Valori dei cinque criteri per una coppia; NaN = dato mancante. */
  function features(p, i, j, { objective, target }) {
    const A = info[p.own[i].idx], B = info[p.cands[j].idx];
    return [
      p.near[i][j],
      objective === 'genre' ? specialization(B.genres, A.genres, target) : genreSim(A.genres, B.genres),
      careerOf(objective, A, B),
      p.pop[j],
      p.fresh[j],
    ];
  }
  const NEUTRAL = 0.3; // un dato mancante non premia e non azzera
  const scoreOf = (f, w) => {
    let s = 0, t = 0;
    for (let i = 0; i < f.length; i++) { s += w[i] * (Number.isNaN(f[i]) ? NEUTRAL : f[i]); t += w[i]; }
    return t ? s / t : 0;
  };

  /** Gruppo di riferimento: serve a non riempire la classifica con i membri dello stesso gruppo. */
  const familyOf = (n) => {
    if (n.macro === 'group') return n;
    const gs = adj[n.idx].filter((x) => x.e.rel === 'membership' && x.e.sub !== 'ambiguous' && !collective[x.n.idx]).map((x) => x.n);
    return gs.sort((a, b) => b.deg - a.deg)[0] || n;
  };

  /**
   * Classifica delle proposte.
   * @param opt { label, objective, weights, target (famiglia di genere), act (act della label o null), reachable }
   */
  function rank(opt, limit = 8) {
    const p = prepare(opt.label);
    const w = CRITERIA.map((c) => opt.weights[c.k]);
    const rows = [];
    for (let j = 0; j < p.cands.length; j++) {
      const b = p.cands[j], B = info[b.idx];
      if (opt.objective === 'genre' && !B.genres?.includes(opt.target)) continue;
      let best = null;
      for (let i = 0; i < p.own.length; i++) {
        const a = p.own[i], A = info[a.idx];
        if (opt.act && a !== opt.act) continue;
        if (p.linked[i].has(b)) continue;                          // collaborano già
        if (opt.reachable && !inScope(A.pop, B.pop)) continue;
        if (opt.objective === 'relaunch' && B.start && A.start && B.start <= A.start) continue;
        const f = features(p, i, j, opt), s = scoreOf(f, w);
        if (!best || s > best.score) best = { a, b, f, score: s, gain: p.newNodes[j] };
      }
      if (best) rows.push(best);
    }
    rows.sort((x, y) => y.score - x.score || info[y.b.idx].pop - info[x.b.idx].pop);

    const seen = new Map(), top = [];
    for (const r of rows) {
      const keys = [familyOf(r.b), info[r.b.idx].q];
      const prev = keys.map((k) => seen.get(k)).find(Boolean);
      // chi è stato cercato o messo a confronto si valuta anche se il suo gruppo è già in lista
      const asked = r.b === opt.pick || opt.pins?.includes(r.b);
      if (prev && !asked) { if (info[prev.b.idx].q !== keys[1]) prev.also.push(r.b); continue; }
      r.also = [];
      if (!prev) keys.forEach((k) => seen.set(k, r));
      top.push(r);
    }
    top.forEach((r, i) => { r.rank = i + 1; r.stable = 0; });
    stability(top.slice(0, 60), w); // oltre il 60° posto nessuna variazione porta in cima
    return { prepared: p, rows: top.slice(0, limit), all: top, considered: rows.length };
  }

  /** Quanto spesso una proposta resta tra le prime 3 se ogni peso varia fino al ±50%. */
  function stability(rows, w, runs = 300, keep = 3) {
    let seed = 42;
    const rnd = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
    for (let k = 0; k < runs; k++) {
      const v = w.map((x) => x * (0.5 + rnd()));
      const best = rows.map((r) => [scoreOf(r.f, v), r]).sort((a, b) => b[0] - a[0]).slice(0, keep);
      for (const [, r] of best) r.stable += 1 / runs;
    }
  }

  /** Genere su cui la label ha già basi, escluso il pop generico. */
  function topFamily(label) {
    const c = {};
    for (const n of prepare(label).own) for (const f of info[n.idx].genres || []) if (f !== 'pop') c[f] = (c[f] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || 'electro';
  }
  /** Veterano da rilanciare: debutto nella prima metà della label e notorietà sotto la mediana
   *  (chi è già una stella non va rilanciato); tra questi il più noto. */
  function veteran(label) {
    const own = prepare(label).own;
    const l = own.filter((n) => info[n.idx].start).sort((a, b) => info[a.idx].start - info[b.idx].start);
    const med = own.map((n) => info[n.idx].pop).sort((a, b) => a - b)[own.length >> 1];
    const half = l.slice(0, Math.max(1, Math.ceil(l.length / 2)));
    const low = half.filter((n) => info[n.idx].pop <= med);
    return (low.length ? low : half).sort((a, b) => info[b.idx].pop - info[a.idx].pop)[0] || own[0] || null;
  }
  /** Collaborazioni già avvenute tra gli act della label e quelli delle label di b. */
  function precedents(label, b) {
    const mine = new Set(rosters.get(label));
    const theirs = new Set(labelsOf[b.idx].flatMap((l) => rosters.get(l.label)));
    const out = [];
    for (const n of mine) for (const x of adj[n.idx]) {
      if (x.e.rel === 'collaboration' && theirs.has(x.n) && !mine.has(x.n)) out.push([n, x.n]);
    }
    return out;
  }
  /** Perché un act non è in classifica (null se lo è). */
  function whyNot(opt, b, all) {
    if (all.some((r) => r.b === b)) return null;
    const fam = all.find((r) => r.also.includes(b));
    const p = prepare(opt.label);
    if (p.roster.includes(b)) return 'è già un tuo act';
    if (!info[b.idx]) return 'non ha dati su Wikidata, quindi non è valutabile';
    if (info[b.idx].off) return info[b.idx].off === 'sciolto' ? 'il gruppo si è sciolto' : 'l\'artista è deceduto';
    if (fam) return `è già rappresentato da ${fam.b.name}`;
    if (collective[b.idx]) return 'è un progetto collettivo, non un artista';
    if (!p.cands.includes(b)) return 'è già un tuo act con un altro nome, o appartiene a una label che è di fatto la tua';
    if (opt.objective === 'genre' && !info[b.idx].genres?.includes(opt.target)) return 'non fa il genere scelto';
    const B = info[b.idx];
    const mine = p.own.filter((a) => !opt.act || a === opt.act);
    const free = mine.filter((a) => !adj[a.idx].some((x) => x.n === b));
    const who = opt.act ? opt.act.name : 'tutti i tuoi act';
    if (!free.length) return `è già collegato a ${who}`;
    const younger = free.filter((a) => opt.objective !== 'relaunch' || !B.start || !info[a.idx].start || B.start > info[a.idx].start);
    if (!younger.length) return `ha debuttato nel ${B.start}, non dopo ${who}: per un rilancio serve qualcuno di più giovane`;
    return `è fuori portata: ne parlano ${B.pop} edizioni di Wikipedia contro ${Math.max(...younger.map((a) => info[a.idx].pop))} per ${opt.act ? who : 'il tuo act più noto'}. Puoi togliere il limite a sinistra`;
  }

  return {
    info: (n) => info[n.idx], labels, acts, labelsOf: (n) => labelsOf[n.idx], rosterOf: (l) => rosters.get(l) || [],
    prepare, rank, path, gained, genreSim, careerOf, walk, topFamily, veteran, precedents, whyNot, usable, allied: (l, b) => labelsOf[b.idx].map((x) => x.label).find((o) => adj[l.idx].some((x) => x.n === o && x.e.rel === 'label')), freq, meta: raw.meta, backtest: raw.backtest, REACH,
  };
}
