// Stato dell'applicazione, cronologia di navigazione e collegamento tra viste.
import '@fontsource-variable/inter';
import './style.css';
import * as d3 from 'd3';
import { loadGraph, NODE_TYPES, RELS, TYPE_LABEL, REL_LABEL, SUB_LABEL } from './data.js';
import { Renderer } from './renderer.js';
import { egoLayout, hierLayout, boardLayout } from './layouts.js';
import { createScout, OBJECTIVES, FAMILY_LABEL } from './scouting.js';
import { setupScoutControls, updateScoutControls, renderRanking, renderSheet } from './scoutPanel.js';
import {
  setupFilters, updateFilters, buildLegend, renderDetails, setupSearch, showTip, hideTip,
  renderComponentChart, renderDegreeChart, glyph, swatchColor, fmt, esc,
} from './panels.js';

const [G, scoutData] = await Promise.all([
  loadGraph(),
  // senza scouting.json il sito funziona lo stesso, ma la vista Scouting resta spenta
  fetch('./scouting.json').then((r) => (r.ok ? r.json() : null)).catch(() => null),
]);
const S = scoutData && createScout(G, scoutData);
const canScout = (n) => !!S && S.labels.some((l) => l.label === n);

/* ------------------------------------------------------------------ */
/* Stato                                                               */
/* ------------------------------------------------------------------ */
const initialState = () => ({
  scope: { kind: 'comp', id: 0 },   // componente esplorata in panoramica
  mode: 'overview',                 // overview | ego | hier | scout
  selected: null,                   // nodo selezionato (focus di ego/hier)
  hops: 2,
  colorBy: 'type',
  types: new Set(NODE_TYPES),
  rels: new Set(RELS),
  ambiguous: true,
  minDeg: 0,
  degRange: null,                   // intervallo evidenziato dall'istogramma
  commOnly: null,                   // comunità isolata
  matches: null,                    // risultati della ricerca
  scout: null,                      // parametri della vista Scouting (vedi scoutState)
});
let state = initialState();
const history = [];
let layout = null; // risultato dell'ultimo layout ego/hier
let preview = null; // anteprima di un chip di filtro: { kind: 'type' | 'rel', v, nodes? }

let proposals = null; // classifica corrente della vista Scouting

const scoutState = (label) => ({
  label, objective: 'audience', weights: { ...OBJECTIVES.audience.weights },
  target: S.topFamily(label), act: null, reachable: true,
  view: 'board',                    // board = tavola delle proposte | net = prima e dopo nella rete
  pick: null,                       // proposta aperta nella scheda (null = la prima)
  pins: [], tab: 'sheet',
});

const snapshot = () => ({ scope: { ...state.scope }, mode: state.mode, selected: state.selected, hops: state.hops, commOnly: state.commOnly, scout: state.scout });
function navigate(patch, { record = true } = {}) {
  if (record) history.push(snapshot());
  if (history.length > 100) history.shift();
  Object.assign(state, patch);
  apply();
}
function back() {
  const prev = history.pop();
  if (!prev) return;
  Object.assign(state, prev);
  apply();
}

/* ------------------------------------------------------------------ */
/* Predicati di filtro                                                  */
/* ------------------------------------------------------------------ */
const nodeOk = (n) => n === state.selected
  || (state.types.has(n.type) && n.deg >= state.minDeg && (state.commOnly == null || n.comm === state.commOnly));
const edgeOk = (e) => state.rels.has(e.rel) && (state.ambiguous || e.sub !== 'ambiguous');
const scopeNodes = () => (state.scope.kind === 'small'
  ? G.nodes.filter((n) => G.components[n.comp].size <= 3)
  : G.compNodes.get(state.scope.id));

/* ------------------------------------------------------------------ */
/* Renderer                                                            */
/* ------------------------------------------------------------------ */
const canvas = document.getElementById('graph');
const renderer = new Renderer(canvas, {
  onHover(n, ev) {
    if (!n || !ev) { hideTip(); return; }
    const comp = G.components[n.comp];
    const d = S?.info(n);
    showTip(`<div class="t-name">${esc(n.name)}</div>
      <div class="t-row">${glyph(n.macro, swatchColor(n, state.colorBy))}${TYPE_LABEL[n.type]}</div>
      <div class="t-row">Collegamenti <b>${n.deg}</b></div>
      <div class="t-row">Componente <b>#${n.comp + 1}</b> (${fmt(comp.size)} nodi)</div>
      ${d?.start ? `<div class="t-row">${d.off ? 'Attivo dal' : 'Debutto'} <b>${d.start}</b>${d.off ? ` · ${d.off}` : ''}</div>` : ''}
      ${d?.genres ? `<div class="t-row">Generi <b>${d.genres.map((f) => FAMILY_LABEL[f]).join(', ')}</b></div>` : ''}
      ${layout?.pos.get(n)?.ring ? `<div class="t-row">Distanza dal centro <b>${layout.pos.get(n).ring}</b></div>` : ''}`,
    ev.clientX, ev.clientY);
  },
  onClick(n) { select(n); },
  onBackground() { if (state.mode === 'overview' && state.selected) navigate({ selected: null }); },
});

/** Selezione di un nodo: in panoramica evidenzia, nelle viste focali ricentra. */
function select(n) {
  if (!n) return;
  if (state.mode === 'scout') { scoutSelect(n); return; }
  if (n === state.selected) return;
  const patch = { selected: n };
  if (state.mode === 'overview') {
    const small = G.components[n.comp].size <= 3;
    const inScope = small ? state.scope.kind === 'small' : state.scope.kind === 'comp' && state.scope.id === n.comp;
    if (!inScope) patch.scope = small ? { kind: 'small' } : { kind: 'comp', id: n.comp };
  }
  if (state.commOnly != null && n.comm !== state.commOnly) patch.commOnly = null;
  navigate(patch);
}

/* ------------------------------------------------------------------ */
/* Calcolo della scena                                                  */
/* ------------------------------------------------------------------ */
let visible = [];
let visibleEdges = [];
let visAdj = new Map();
let btwScale = () => 0;
let btwRankMap = new Map();

function apply({ animate = true } = {}) {
  if (state.mode === 'scout' && !state.scout) state.mode = 'overview';
  if (state.mode !== 'overview' && state.mode !== 'scout' && !state.selected) state.mode = 'overview';
  document.body.classList.toggle('mode-scout', state.mode === 'scout');

  let pos = null;
  layout = null;
  proposals = null;
  if (state.mode === 'scout') {
    pos = scoutScene();
  } else if (state.mode === 'overview') {
    visible = scopeNodes().filter(nodeOk);
    const set = new Set(visible);
    visibleEdges = G.edges.filter((e) => set.has(e.s) && set.has(e.t) && edgeOk(e));
  } else {
    layout = state.mode === 'ego'
      ? egoLayout(G, state.selected, state.hops, nodeOk, edgeOk)
      : hierLayout(G, state.selected, nodeOk, edgeOk);
    pos = layout.pos;
    visible = [...pos.keys()];
    visibleEdges = layout.edges;
  }

  const vset = new Set(visible);
  for (const n of G.nodes) {
    const on = vset.has(n);
    if (on) {
      const p = pos ? pos.get(n) : { x: n.x, y: n.y };
      n.tx = p.x; n.ty = p.y;
      if (n.alpha < 0.01) { n.cx = n.tx; n.cy = n.ty; } // chi appare nasce già al suo posto
    } else { n.tx = n.cx; n.ty = n.cy; }
    n.talpha = on ? 1 : 0;
  }

  visAdj = new Map(visible.map((n) => [n, new Set()]));
  for (const e of [...visibleEdges, ...(proposals?.ghosts || [])]) { visAdj.get(e.s).add(e.t); visAdj.get(e.t).add(e.s); }

  // centralità: scala sequenziale sul massimo dei nodi visibili (radice: coda lunga)
  const maxB = d3.max(visible, (n) => n.btw) || 1;
  btwScale = d3.scaleSqrt().domain([0, maxB]).range([0, 1]).clamp(true);
  btwRankMap = new Map();
  for (const [c, nodes] of d3.group(G.nodes.filter((n) => n.btw > 0), (n) => n.comp)) {
    nodes.sort((a, b) => b.btw - a.btw).forEach((n, i) => btwRankMap.set(n, i + 1));
  }

  // l'hover si riferisce alla scena precedente: lo azzeriamo
  renderer.hover = null;
  hideTip();
  renderer.setScene(makeScene());
  renderer.animate(G.nodes, animate ? 800 : 0);
  renderer.fit(proposals?.focus || (visible.length ? visible : G.nodes), animate ? 800 : 0);
  updateUI();
}

/* ------------------------------------------------------------------ */
/* Vista Scouting                                                        */
/* ------------------------------------------------------------------ */
const BOARD_PAD = { l: 20, r: 135 }; // spazio per i nomi ai lati della tavola
/** Calcola la classifica e prepara la scena; restituisce le posizioni dei nodi. */
function scoutScene() {
  const st = state.scout;
  proposals = S.rank(st);
  const { rows, all } = proposals;
  const current = st.pick ? all.find((r) => r.b === st.pick) || null : rows[0] || null;
  proposals.current = current;
  // selezione coerente quando si passa alle altre viste
  state.selected = current?.b || st.label;

  if (st.view === 'net' && current) {
    // rete completa della label: chi è già raggiungibile, chi lo diventa
    const gained = new Set(S.gained(proposals.prepared.reached, current.b));
    const chain = S.path(current.a, current.b) || [];
    const home = G.compNodes.get(st.label.comp);
    const away = current.b.comp === st.label.comp ? [] : G.compNodes.get(current.b.comp);
    const pos = new Map(home.map((n) => [n, { x: n.x, y: n.y, lp: 'below' }]));
    if (away.length) {
      // il candidato sta in un'altra componente: la si affianca a quella della label
      const dx = d3.max(home, (n) => n.x) + 120 - d3.min(away, (n) => n.x);
      for (const n of away) pos.set(n, { x: n.x + dx, y: n.y, lp: 'below' });
    }
    visible = [...pos.keys()];
    const set = new Set(visible);
    visibleEdges = G.edges.filter((e) => set.has(e.s) && set.has(e.t));
    const key = (a, b) => (a.idx < b.idx ? `${a.idx}-${b.idx}` : `${b.idx}-${a.idx}`);
    proposals.net = { gained, chain: new Set(chain), links: new Set(chain.slice(1).map((n, i) => key(chain[i], n))), key };
    proposals.focus = [st.label, current.a, current.b, ...chain, ...gained];
    proposals.ghosts = [{ s: current.a, t: current.b, on: true }];
    layout = { pos, guides: [], edges: visibleEdges, tree: null };
    return pos;
  }

  // tavola: le prime proposte, più quella aperta o messa a confronto se è più in basso
  const extra = [current, ...st.pins.map((b) => all.find((r) => r.b === b))].filter((r) => r && !rows.includes(r));
  const shown = [...rows, ...new Set(extra)];
  const { l, r, t, b } = renderer.insets;
  const freeW = Math.max(120, renderer.w - l - r - BOARD_PAD.l - BOARD_PAD.r - 80), freeH = Math.max(120, renderer.h - t - b - 160);
  layout = boardLayout(st.label, shown, S.labelsOf, freeH / freeW);
  visible = [...layout.pos.keys()];
  visibleEdges = layout.edges;
  proposals.ghosts = shown.map((r) => ({ s: r.a, t: r.b, on: r === current }));
  proposals.rankOf = new Map(shown.map((r) => [r.b, r.rank]));
  return layout.pos;
}

function setScout(patch, opt) {
  // lo stato è sostituito, non modificato: la cronologia conserva quello precedente
  navigate({ scout: { ...state.scout, ...patch } }, opt);
}

function enterScout(label = null) {
  if (!S) return;
  const sel = state.selected;
  const target = label
    || (sel && canScout(sel) ? sel : null)
    || (sel && S.labelsOf(sel).map((l) => l.label).find(canScout))
    || state.scout?.label
    || S.labels.find((l) => l.label.name === 'Cube Entertainment')?.label
    || S.labels[0].label;
  search.clear();
  state.matches = null;
  const scout = state.scout?.label === target ? state.scout : scoutState(target);
  navigate({ mode: 'scout', scout });
}

/** Clic su un nodo (o risultato di ricerca) nella vista Scouting. */
function scoutSelect(n) {
  const st = state.scout;
  if (n === st.label) return;
  if (n.macro === 'label') {
    if (canScout(n)) setScout({ ...scoutState(n), objective: st.objective, weights: st.weights, reachable: st.reachable, act: st.objective === 'relaunch' ? S.veteran(n) : null });
    return;
  }
  // un tuo act: lo metti in campo (di nuovo clic: torni alla scelta automatica)
  if (S.prepare(st.label).own.includes(n)) {
    setScout({ act: st.act === n && st.objective !== 'relaunch' ? null : n, pick: null });
    return;
  }
  // chiunque altro: lo valuti, anche se non è tra le prime proposte
  setScout({ pick: n, tab: 'sheet' });
}

const scoutHandlers = {
  label(l) { if (l !== state.scout.label) scoutSelect(l); },
  objective(o) {
    const st = state.scout;
    if (o === st.objective) return;
    setScout({ objective: o, weights: { ...OBJECTIVES[o].weights }, pick: null, act: o === 'relaunch' ? (st.act || S.veteran(st.label)) : st.objective === 'relaunch' ? null : st.act });
  },
  weight(k, v) { setScout({ weights: { ...state.scout.weights, [k]: v } }, { record: false }); },
  resetWeights() { setScout({ weights: { ...OBJECTIVES[state.scout.objective].weights } }); },
  act(id) { setScout({ act: id ? G.byId.get(id) : null, pick: null }); },
  target(f) { setScout({ target: f, pick: null }); },
  reachable(on) { setScout({ reachable: on }); },
  pick(b) { setScout({ pick: b, tab: 'sheet' }); },
  pin(b) {
    const { pins } = state.scout;
    if (pins.includes(b)) setScout({ pins: pins.filter((x) => x !== b) });
    else if (pins.length < 3) setScout({ pins: [...pins, b], tab: pins.length ? 'compare' : state.scout.tab });
    else setScout({ pins: [...pins.slice(1), b], tab: 'compare' });
  },
  toggleView() { setScout({ view: state.scout.view === 'net' ? 'board' : 'net' }); },
  preview(m) { if (m && m.alpha < 0.5) return; renderer.hover = m; renderer.request(); },
};

/** Scena del renderer per lo Scouting: i colori restano quelli delle categorie. */
function makeScoutScene() {
  const st = state.scout;
  const { net, ghosts, current, rankOf } = proposals;
  const core = new Set([st.label, current?.a, current?.b]);
  return {
    nodes: G.nodes, edges: visibleEdges, guides: layout.guides, ghosts,
    fitPad: net ? null : BOARD_PAD,
    neighborsOf: (n) => visAdj.get(n) || new Set(),
    colorOf: (n) => renderer.tokens[n.macro],
    emphasis(n) {
      if (state.matches && !state.matches.has(n)) return renderer.tokens.dim;
      if (!net) return 1;
      if (core.has(n) || net.chain.has(n) || net.gained.has(n)) return 1;
      return proposals.prepared.reached[n.idx] >= 0 ? 0.32 : 0.1;
    },
    edgeAlpha: () => 1,
    edgeHighlight: (e) => (net ? net.links.has(net.key(e.s, e.t)) : !renderer.hover && current && (e.t === current.b || e.t === current.a)),
    ringOf: (n) => (n === current?.b || (!net && n === current?.a) ? 'focus' : net?.gained.has(n) || state.matches?.has(n) ? 'match' : null),
    labelPrefix: (n) => (rankOf?.has(n) ? `${rankOf.get(n)}  ` : ''),
    labelPriority(n) {
      if (core.has(n)) return 1e8;
      if (!net) return 1e5 + n.deg;
      return net.chain.has(n) ? 2e6 + n.deg : net.gained.has(n) ? 1e5 + n.deg : 0;
    },
    labelPlacement: (n) => layout.pos.get(n) || { lp: 'below' },
  };
}

function makeScene() {
  if (state.mode === 'scout') return makeScoutScene();
  const T = () => renderer.tokens;
  const sel = state.selected;
  const selNbrs = sel && visAdj.get(sel);
  const interp = () => d3.interpolateLab(T().seqLo, T().seqHi);
  let seq = interp();
  let seqKey = T().seqLo;

  return {
    nodes: G.nodes,
    edges: visibleEdges,
    guides: layout?.guides || [],
    neighborsOf: (n) => visAdj.get(n) || new Set(),
    colorOf(n) {
      const t = T();
      switch (state.colorBy) {
        case 'gender': return n.macro === 'artist' ? t[n.type] : null;
        case 'btw':
          if (seqKey !== t.seqLo) { seq = interp(); seqKey = t.seqLo; }
          return seq(btwScale(n.btw));
        case 'comm': return sel && n.comm === sel.comm ? t.accent : t.neutral;
        default: return t[n.macro];
      }
    },
    emphasis(n) {
      let a = 1;
      const dim = T().dim;
      // anteprima dal chip sotto il puntatore
      if (preview?.kind === 'type' && state.types.has(preview.v) && n.type !== preview.v) a = Math.min(a, dim);
      if (preview?.kind === 'rel' && !preview.nodes.has(n)) a = Math.min(a, dim);
      if (state.degRange && (n.deg < state.degRange[0] || n.deg > state.degRange[1])) a = Math.min(a, dim);
      if (state.matches && !state.matches.has(n)) a = Math.min(a, dim * 1.5);
      if (state.mode === 'overview' && sel && n !== sel && !selNbrs?.has(n)) a = Math.min(a, 0.25);
      return a;
    },
    // nelle viste focali gli archi che non spiegano la struttura restano sullo sfondo
    edgeAlpha: (e) => (layout?.tree && !layout.tree.has(e) ? 0.3 : 1),
    edgeHighlight: (e) => (preview?.kind === 'rel'
      ? e.rel === preview.v
      : state.mode === 'overview' && sel && (e.s === sel || e.t === sel)),
    ringOf: (n) => (n === sel ? 'focus' : state.matches?.has(n) ? 'match' : null),
    labelPriority(n, r) {
      if (n === sel) return 1e8;
      if (state.matches?.has(n) && state.matches.size <= 30) return 2e6 + n.deg;
      if (state.mode === 'overview') {
        if (selNbrs?.has(n)) return 1e5 + n.deg;
        // etichetta solo se il nodo è abbastanza grande sullo schermo (zoom semantico)
        return r.screenRadius(n) >= 3.2 || state.scope.kind === 'small' ? n.deg + 1 : 0;
      }
      const p = layout.pos.get(n);
      if (!p) return 0; // nodo in dissolvenza durante la transizione
      if (state.mode === 'ego') return p.ring <= 1 ? 1e5 + n.deg : n.deg + 1;
      return p.level <= 1 ? 1e5 + n.deg : n.deg + 1;
    },
    labelPlacement: (n) => layout?.pos.get(n) || { lp: 'below' },
  };
}

/* ------------------------------------------------------------------ */
/* Interfaccia                                                          */
/* ------------------------------------------------------------------ */
const $ = (id) => document.getElementById(id);
const modeSeg = $('mode-seg');
const modeButtons = modeSeg.querySelectorAll('button');
const colorButtons = $('color-seg').querySelectorAll('button');
const hops = $('hops');
const minDeg = $('min-deg');
const ambiguous = $('filter-ambiguous');

function counts() {
  const base = state.mode === 'overview' ? scopeNodes() : visible;
  const types = {}, rels = {};
  for (const n of base) types[n.type] = (types[n.type] || 0) + 1;
  const set = new Set(base);
  for (const e of G.edges) if (set.has(e.s) && set.has(e.t)) rels[e.rel] = (rels[e.rel] || 0) + 1;
  return { types, rels };
}

/** Sposta la "pillola" del controllo segmentato sotto il pulsante attivo. */
function moveThumb() {
  const on = modeSeg.querySelector('[aria-checked="true"]');
  const thumb = modeSeg.querySelector('.seg-thumb');
  if (!on) return;
  thumb.style.width = `${on.offsetWidth}px`;
  thumb.style.transform = `translateX(${on.offsetLeft}px)`;
}

function updateUI() {
  modeButtons.forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.mode === state.mode));
    b.disabled = b.dataset.mode === 'scout' ? !S : b.dataset.mode !== 'overview' && !state.selected;
  });
  colorButtons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.color === state.colorBy)));
  hops.hidden = state.mode !== 'ego';
  $('hops-out').textContent = `${state.hops} ${state.hops > 1 ? 'passi' : 'passo'}`;
  hops.querySelector('[data-d="-1"]').disabled = state.hops <= 1;
  hops.querySelector('[data-d="1"]').disabled = state.hops >= 3;
  moveThumb();
  $('btn-back').disabled = !history.length;
  minDeg.value = state.minDeg;
  minDeg.style.setProperty('--p', `${(state.minDeg / +minDeg.max) * 100}%`);
  $('min-deg-out').textContent = state.minDeg ? `≥ ${state.minDeg}` : 'tutti';
  ambiguous.checked = state.ambiguous;

  if (state.mode === 'scout') {
    const st = state.scout, { net, current, considered, all } = proposals;
    updateScoutControls(S, st);
    renderRanking(S, st, proposals, scoutHandlers);
    renderSheet(S, st, proposals, scoutHandlers);
    $('breadcrumb').innerHTML = net
      ? `Se <b>${esc(current.a.name)}</b> collabora con <b>${esc(current.b.name)}</b>: i cerchiati sono i <b>${fmt(net.gained.size)}</b> nuovi contatti entro ${S.REACH} passi, sbiaditi quelli che raggiungi già`
      : `Con chi conviene collaborare a <b>${esc(st.label.name)}</b>`;
    $('status').textContent = net
      ? `Contatti entro ${S.REACH} passi: ${fmt(proposals.prepared.reachedCount)} → ${fmt(proposals.prepared.reachedCount + net.gained.size)}`
      : `${fmt(considered)} candidati valutati · ${fmt(all.length)} contando una volta sola ogni gruppo`;
    return;
  }
  updateFilters(state, counts());
  buildLegend(state.colorBy, state.selected);
  renderDetails(G, state.selected, state, detailActions);
  renderComponentChart(G, state, (scope) => navigate({ scope, mode: 'overview', selected: null, commOnly: null }));
  renderDegreeChart(visible, state, (range) => { state.degRange = range; renderer.setScene(makeScene()); });

  // briciole di pane e stato
  const sc = state.scope.kind === 'small'
    ? 'Componenti piccole (coppie, triplette, isolati)'
    : `Componente <b>#${state.scope.id + 1}</b> · ${fmt(G.components[state.scope.id].size)} nodi`;
  let crumb = sc;
  if (state.commOnly != null) crumb += ` › comunità di <b>${esc(G.communities.get(state.commOnly)?.hubNode.name ?? '#' + state.commOnly)}</b>`;
  if (state.mode === 'ego') crumb = `Ego radiale di <b>${esc(state.selected.name)}</b>`;
  if (state.mode === 'hier') crumb = `Gerarchia attorno a <b>${esc(state.selected.name)}</b> · ${layout.info.labels} label, ${layout.info.groups} gruppi, ${layout.info.artists} artisti`;
  $('breadcrumb').innerHTML = crumb;
  $('status').textContent = `${fmt(visible.length)} nodi · ${fmt(visibleEdges.length)} archi visibili`;
}

const detailActions = {
  act(a) {
    if (a === 'ego' || a === 'hier') { if (state.mode !== a) navigate({ mode: a }); }
    else if (a === 'clear') navigate({ selected: null, mode: 'overview' });
    else if (a === 'scout') enterScout(state.selected);
    else if (a === 'comm') {
      const n = state.selected;
      if (state.commOnly === n.comm) navigate({ commOnly: null });
      else navigate({ commOnly: n.comm, mode: 'overview', scope: G.components[n.comp].size <= 3 ? { kind: 'small' } : { kind: 'comp', id: n.comp } });
    }
  },
  canScout,
  navigate: (m) => select(m),
  preview(m) { renderer.hover = m; renderer.request(); },
  btwRank: (n) => btwRankMap.get(n),
  hubs: () => [...visible].sort((a, b) => b.deg - a.deg).slice(0, 8),
};

/* ---- filtri a chip ---- */
function setPreview(p) {
  preview = p;
  if (p?.kind === 'rel') {
    p.nodes = new Set();
    for (const e of visibleEdges) if (e.rel === p.v) { p.nodes.add(e.s); p.nodes.add(e.t); }
  }
  renderer.setScene(makeScene());
}
const toggle = (set, v) => (set.has(v) ? set.delete(v) : set.add(v));
setupFilters({
  toggleType(t) { toggle(state.types, t); apply(); },
  soloType(t) { state.types = new Set([t]); apply(); },
  allTypes() { state.types = new Set(NODE_TYPES); apply(); },
  toggleRel(r) { toggle(state.rels, r); apply(); setPreview(preview); },
  soloRel(r) { state.rels = new Set([r]); apply(); setPreview(preview); },
  allRels() { state.rels = new Set(RELS); apply(); },
  preview: setPreview,
});

/* ---- controlli ---- */
function setMode(mode) {
  if (mode === state.mode) return;
  if (mode === 'scout') { enterScout(); return; }
  const patch = { mode };
  // uscendo dallo Scouting la panoramica si apre sulla componente del nodo selezionato
  if (state.mode === 'scout' && mode === 'overview') {
    const c = state.selected.comp;
    patch.scope = G.components[c].size <= 3 ? { kind: 'small' } : { kind: 'comp', id: c };
  }
  navigate(patch);
}
modeButtons.forEach((b) => b.addEventListener('click', () => {
  if (!b.disabled) setMode(b.dataset.mode);
}));
colorButtons.forEach((b) => b.addEventListener('click', () => {
  state.colorBy = b.dataset.color;
  renderer.setScene(makeScene());
  updateUI();
}));
hops.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
  const h = Math.max(1, Math.min(3, state.hops + +b.dataset.d));
  if (h !== state.hops) navigate({ hops: h });
}));
minDeg.addEventListener('input', () => { state.minDeg = +minDeg.value; apply({ animate: false }); });
ambiguous.addEventListener('change', () => { state.ambiguous = ambiguous.checked; apply(); });
$('btn-back').addEventListener('click', back);
$('btn-fit').addEventListener('click', () => renderer.fit(proposals?.focus || visible));
$('btn-reset').addEventListener('click', reset);
$('btn-theme').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('kpop-theme', root.dataset.theme); } catch { /* storage non disponibile */ }
  renderer.refreshTokens();
  renderer.setScene(makeScene());
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { renderer.refreshTokens(); renderer.setScene(makeScene()); });

/* ---- pannelli richiudibili: il grafo si riadatta allo spazio liberato ---- */
const NARROW = 760;
function updateInsets() {
  const body = document.body;
  const narrow = innerWidth <= NARROW;
  const leftOn = !body.classList.contains('no-left');
  const rightOn = !body.classList.contains('no-right');
  const gap = 14;
  const leftW = $('side-left').offsetWidth, rightW = $('side-right').offsetWidth;
  const dock = document.querySelector('.dock').getBoundingClientRect();
  renderer.insets = {
    l: !narrow && leftOn ? leftW + gap : 0,
    r: !narrow && rightOn ? rightW + gap : 0,
    t: dock.bottom + 24,
    b: narrow ? 0 : 44,
  };
  document.querySelectorAll('.reopen').forEach((b) => { b.hidden = !body.classList.contains(`no-${b.dataset.collapse}`); });
}
function togglePanel(side) {
  document.body.classList.toggle(`no-${side}`);
  updateInsets();
  if (proposals && !proposals.net) apply();
  renderer.fit(proposals?.focus || visible, 450);
  setTimeout(moveThumb, 400);
}
document.querySelectorAll('[data-collapse]').forEach((b) => b.addEventListener('click', () => togglePanel(b.dataset.collapse)));
window.addEventListener('resize', () => { updateInsets(); moveThumb(); });

const search = setupSearch(G, (n) => { state.matches = null; select(n); }, (set) => { state.matches = set; renderer.setScene(makeScene()); });

function reset() {
  history.length = 0;
  state = initialState();
  preview = null;
  search.clear();
  apply();
}

document.addEventListener('keydown', (ev) => {
  if (ev.target.matches('input:not([type="range"]):not([type="checkbox"]), select, textarea')) return;
  const k = ev.key.toLowerCase();
  if (k === 'backspace') { back(); ev.preventDefault(); }
  else if (k === 'escape' && state.mode === 'scout') { if (state.scout.view === 'net') scoutHandlers.toggleView(); else setMode('overview'); }
  else if (k === 'escape') { if (state.selected) navigate({ selected: null, mode: 'overview' }); }
  else if (k === 'r') reset();
  else if (k === 'f') renderer.fit(proposals?.focus || visible);
  else if (k === 's' && S) setMode('scout');
  else if (k === '/') { $('search').focus(); ev.preventDefault(); }
  else if (k === 'o') setMode('overview');
  else if ((k === 'e' || k === 'h') && state.selected) {
    const mode = k === 'e' ? 'ego' : 'hier';
    setMode(mode);
  }
});

try {
  const t = localStorage.getItem('kpop-theme');
  if (t) { document.documentElement.dataset.theme = t; renderer.refreshTokens(); }
} catch { /* storage non disponibile */ }

if (S) setupScoutControls(S, scoutHandlers);
$('sc-tabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setScout({ tab: b.dataset.tab }, { record: false })));

if (innerWidth <= NARROW) document.body.classList.add('no-left', 'no-right');
updateInsets();
apply({ animate: false });
// il font del canvas arriva dopo il primo disegno: ridisegna etichette e controlli
document.fonts?.ready.then(() => { renderer.request(); moveThumb(); });
// usato solo per il debug da console
window.__kpop = { G, S, proposals: () => proposals, state: () => state, renderer, REL_LABEL, SUB_LABEL };
