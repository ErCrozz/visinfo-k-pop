// Pannelli della vista Scouting: comandi (sinistra), classifica e scheda decisione (destra).
import { glyph, fmt, esc, showTip, hideTip } from './panels.js';
import { CRITERIA, OBJECTIVES, FAMILY_LABEL } from './scouting.js';

const $ = (id) => document.getElementById(id);
const pct = (v) => Math.round(v * 100);
const g = (n) => glyph(n.macro, `var(--c-${n.macro})`);
const name = (n) => `<b>${esc(n.name)}</b>`;
const PIN = ['A', 'B', 'C'];
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;

/* ------------------------------------------------------------------ */
/* Colonna sinistra                                                     */
/* ------------------------------------------------------------------ */
export function setupScoutControls(S, h) {
  $('sc-objectives').innerHTML = Object.entries(OBJECTIVES).map(([k, o]) =>
    `<button class="goal" data-goal="${k}" role="radio"><b>${o.name}</b><span>${o.desc}</span></button>`).join('');
  $('sc-objectives').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => h.objective(b.dataset.goal)));

  $('sc-weights').innerHTML = CRITERIA.map((c) => `
    <label class="weight" title="${esc(c.desc)}">
      <span class="w-name">${c.name}</span><output data-out="${c.k}"></output>
      <input type="range" min="0" max="5" step="1" data-w="${c.k}" aria-label="Peso: ${c.name}" />
    </label>`).join('');
  $('sc-weights').querySelectorAll('input').forEach((i) => i.addEventListener('input', () => h.weight(i.dataset.w, +i.value)));
  $('sc-reset').addEventListener('click', h.resetWeights);
  $('sc-act').addEventListener('change', (ev) => h.act(ev.target.value || null));
  $('sc-target').addEventListener('change', (ev) => h.target(ev.target.value));
  $('sc-reach').addEventListener('change', (ev) => h.reachable(ev.target.checked));

  // scelta della label: campo con elenco filtrabile
  const input = $('sc-label'), list = $('sc-label-list');
  let items = [], active = 0;
  const draw = () => {
    input.setAttribute('aria-expanded', String(items.length > 0));
    list.innerHTML = items.map((l, i) => `<li role="option" data-i="${i}" class="${i === active ? 'active' : ''}">${g(l.label)}<span>${esc(l.label.name)}</span><span class="deg">${l.usable} act</span></li>`).join('');
    list.querySelectorAll('li').forEach((li) => li.addEventListener('mousedown', (ev) => { ev.preventDefault(); pick(items[+li.dataset.i]); }));
  };
  const filter = () => {
    const q = input.value.trim().toLowerCase();
    items = S.labels.filter((l) => l.label.name.toLowerCase().includes(q));
    active = 0;
    draw();
  };
  const pick = (l) => { if (l) { h.label(l.label); input.blur(); } };
  input.addEventListener('focus', () => { input.value = ''; filter(); });
  input.addEventListener('input', filter);
  input.addEventListener('blur', () => { items = []; draw(); input.value = input.dataset.current || ''; });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      active = Math.max(0, Math.min(items.length - 1, active + (ev.key === 'ArrowDown' ? 1 : -1)));
      draw();
      list.children[active]?.scrollIntoView({ block: 'nearest' });
      ev.preventDefault();
    } else if (ev.key === 'Enter') pick(items[active]);
    else if (ev.key === 'Escape') input.blur();
  });

  const b = S.backtest;
  if (b) {
    const bar = (t, v, strong) => `<div class="bt ${strong ? 'on' : ''}"><span>${t}</span><i><u style="width:${Math.max(1, pct(v))}%"></u></i><b>${pct(v)}%</b></div>`;
    $('sc-trust').innerHTML = `
      <p class="hint">Abbiamo nascosto ${b.pairs} collaborazioni reali e chiesto al sistema di ritrovarle. Quante volte il vero partner finisce tra i primi 10 su ${fmt(b.pool)}:</p>
      ${bar('A caso', b.all.caso.hit10)}${bar('Popolarità', b.all['popolarità'].hit10)}${bar('Genere', b.all.genere.hit10)}${bar('Vicinanza', b.all.vicinanza.hit10, true)}${bar('Vicinanza, tra label diverse', b.cross.vicinanza.hit10, true)}
      <p class="hint">Solo la vicinanza prevede davvero, e molto meno tra label diverse. Gli altri criteri esprimono la tua strategia, non una previsione.</p>`;
  }
}

export function updateScoutControls(S, st) {
  const input = $('sc-label');
  input.dataset.current = st.label.name;
  if (document.activeElement !== input) input.value = st.label.name;
  const entry = S.labels.find((l) => l.label === st.label);
  $('sc-label-info').textContent = `${plural(entry.size, 'act collegato', 'act collegati')}, ${entry.usable} con dati sufficienti`;

  $('sc-objectives').querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.goal === st.objective)));

  const own = [...S.prepare(st.label).own].sort((a, b) => S.info(b).pop - S.info(a).pop);
  const must = st.objective === 'relaunch';
  $('sc-act-title').textContent = must ? 'Chi vuoi rilanciare' : 'Chi metti in campo';
  $('sc-act').innerHTML = (must ? '' : '<option value="">Il più adatto, caso per caso</option>')
    + own.map((n) => `<option value="${n.id}">${esc(n.name)}${S.info(n).start ? ` · dal ${S.info(n).start}` : ''}</option>`).join('');
  $('sc-act').value = st.act?.id || '';

  $('sc-target-box').hidden = st.objective !== 'genre';
  $('sc-target').innerHTML = Object.entries(S.freq).sort((a, b) => b[1] - a[1])
    .map(([f, c]) => `<option value="${f}">${FAMILY_LABEL[f]} · ${c} act</option>`).join('');
  $('sc-target').value = st.target;

  const preset = OBJECTIVES[st.objective].weights;
  for (const c of CRITERIA) {
    const i = $('sc-weights').querySelector(`[data-w="${c.k}"]`);
    i.value = st.weights[c.k];
    i.style.setProperty('--p', `${st.weights[c.k] * 20}%`);
    $('sc-weights').querySelector(`[data-out="${c.k}"]`).textContent = st.weights[c.k] || 'ignora';
  }
  $('sc-reset').hidden = CRITERIA.every((c) => preset[c.k] === st.weights[c.k]);
  $('sc-reach').checked = st.reachable;
}

/* ------------------------------------------------------------------ */
/* Classifica: una barra per proposta, divisa in celle (come LineUp).    */
/* Ogni criterio occupa una cella larga quanto il suo peso e riempita    */
/* quanto il suo valore: la somma dei pieni è il punteggio.              */
/* ------------------------------------------------------------------ */
export function renderRanking(S, st, res, h) {
  const host = $('sc-rank');
  const before = new Map([...host.querySelectorAll('.prop')].map((el) => [el.dataset.id, el.getBoundingClientRect().top]));
  const cols = CRITERIA.filter((c) => st.weights[c.k] > 0);
  const total = cols.reduce((s, c) => s + st.weights[c.k], 0);
  const grid = cols.map((c) => `minmax(0,${st.weights[c.k]}fr)`).join(' ');
  const idx = cols.map((c) => CRITERIA.indexOf(c));

  if (!cols.length) { host.innerHTML = '<p class="empty">Tutti i pesi sono a zero: dai importanza ad almeno un criterio.</p>'; return; }
  if (!res.rows.length) {
    host.innerHTML = `<p class="empty">Nessuna proposta con questi vincoli. ${st.reachable ? 'Prova a togliere "Solo alla mia portata"' : 'Prova un altro artista'} o a cambiare obiettivo.</p>`;
    return;
  }
  host.innerHTML = `<div class="cols" style="grid-template-columns:${grid}">${cols.map((c) => `<span title="${esc(c.name)}: ${esc(c.desc)}">${st.weights[c.k] / total >= 0.2 ? c.short : c.short.slice(0, 3)}</span>`).join('')}</div>`
    + res.rows.map((r) => {
      const pin = st.pins.indexOf(r.b);
      return `<div class="prop ${r === res.current ? 'on' : ''}" data-id="${r.b.id}" tabindex="0" role="button" aria-label="Proposta ${r.rank}: ${esc(r.b.name)}">
        <span class="n">${r.rank}</span>
        <span class="who">${g(r.b)}<b>${esc(r.b.name)}</b><em>con ${esc(r.a.name)}</em></span>
        <span class="tot">${pct(r.score)}</span>
        <button class="pin ${pin >= 0 ? 'on' : ''}" title="${pin >= 0 ? 'Togli dal confronto' : 'Aggiungi al confronto (massimo 3)'}" aria-label="Confronta">${pin >= 0 ? PIN[pin] : '+'}</button>
        <span class="cells" style="grid-template-columns:${grid}">${idx.map((i) => (Number.isNaN(r.f[i])
          ? '<i class="na"></i>' : `<i><u style="width:${pct(r.f[i])}%"></u></i>`)).join('')}</span>
      </div>`;
    }).join('');

  host.querySelectorAll('.prop').forEach((el) => {
    const r = res.rows.find((x) => x.b.id === el.dataset.id);
    el.addEventListener('click', () => h.pick(r.b));
    el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === el) h.pick(r.b); });
    el.querySelector('.pin').addEventListener('click', (ev) => { ev.stopPropagation(); h.pin(r.b); });
    el.addEventListener('mouseenter', () => h.preview(r.b));
    el.addEventListener('mouseleave', () => { h.preview(null); hideTip(); });
    const cells = el.querySelector('.cells');
    cells.addEventListener('mousemove', (ev) => showTip(
      `<div class="t-name">${esc(r.b.name)}</div>${CRITERIA.map((c, i) => `<div class="t-row">${c.name} <b>${Number.isNaN(r.f[i]) ? 'dato mancante' : `${pct(r.f[i])} su 100`}</b> × peso ${st.weights[c.k]}</div>`).join('')}`,
      ev.clientX, ev.clientY));
    cells.addEventListener('mouseleave', hideTip);
    // chi cambia posizione scivola al nuovo posto: si vede l'effetto del peso
    const y0 = before.get(el.dataset.id);
    const dy = y0 == null ? 0 : y0 - el.getBoundingClientRect().top;
    if (Math.abs(dy) > 2 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.3,.7,.2,1)' });
    }
  });
}

/* ------------------------------------------------------------------ */
/* Scheda decisione                                                     */
/* ------------------------------------------------------------------ */
/** Argomenti a favore e rischi di una proposta, ricavati solo dai dati. */
export function reasons(S, st, r) {
  const A = S.info(r.a), B = S.info(r.b), [near, genre, career] = r.f;
  const chain = S.path(r.a, r.b), steps = chain ? chain.length - 1 : null;
  const prec = S.precedents(st.label, r.b);
  const theirs = S.labelsOf(r.b);
  const pro = [], con = [];
  const shared = (A.genres || []).filter((f) => B.genres?.includes(f));
  const strong = shared.filter((f) => f !== 'pop');

  if (r.gain > 0) pro.push(`Ti avvicina a <b>${plural(r.gain, 'nodo', 'nodi')}</b> che oggi i tuoi act non raggiungono in ${S.REACH} passi.`);
  if (strong.length) pro.push(`Genere in comune: <b>${strong.map((f) => FAMILY_LABEL[f]).join(', ')}</b>.`);
  if (B.pop > A.pop) pro.push(`È più noto di ${name(r.a)}: se ne parla in <b>${B.pop}</b> edizioni di Wikipedia contro ${A.pop}.`);
  if (st.objective === 'relaunch' && B.start && A.start) pro.push(`Ha debuttato <b>${plural(B.start - A.start, 'anno', 'anni')}</b> dopo ${name(r.a)}.`);
  else if (st.objective !== 'relaunch' && career >= 0.85) pro.push(A.start === B.start ? `Stessa generazione: entrambi dal <b>${A.start}</b>.` : `Stessa generazione: debutto nel <b>${A.start}</b> e nel <b>${B.start}</b>.`);
  if (prec.length) pro.push(`Le due scuderie hanno già lavorato insieme: <b>${plural(prec.length, 'collaborazione', 'collaborazioni')}</b>, per esempio ${esc(prec[0][0].name)} e ${esc(prec[0][1].name)}.`);
  const ally = S.allied(st.label, r.b);
  if (ally) pro.push(`La sua label, ${esc(ally.name)}, è già associata alla tua.`);
  if (near >= 0.6 && steps && steps <= 3) pro.push(`Siete a soli <b>${steps} passi</b>: il contatto è facile da trovare.`);

  if (!chain) con.push('Nessun contatto in comune nella rete: si parte da zero.');
  else if (steps > 4 || near < 0.1) con.push(`Contatto debole: ${steps} passi, per strade poco battute.`);
  if (r.gain === 0) con.push('Non apre nuovi contatti: raggiungi già tutta la sua cerchia.');
  if (B.pop > 2 * A.pop + 5) con.push(`Molto più noto di ${name(r.a)} (${B.pop} a ${A.pop}): potrebbe non avere interesse.`);
  if (!shared.length && A.genres && B.genres) con.push('Nessun genere in comune.');
  else if (!strong.length && shared.length) con.push('In comune solo il pop generico: l\'affinità è poco informativa.');
  if (!theirs.length) con.push('Label sconosciuta nel dataset: non si sa con chi trattare.');
  else if (!prec.length) con.push('Nessuna collaborazione precedente tra le due scuderie nel dataset.');
  if (Number.isNaN(genre) || Number.isNaN(career)) con.push(`Dato mancante: ${[Number.isNaN(genre) && 'genere', Number.isNaN(career) && 'anno di debutto'].filter(Boolean).join(' e ')}. Conta come valore neutro.`);
  if (r.stable < 0.25) con.push('Scelta fragile: basta cambiare poco i pesi e resta fuori dalle prime 3.');
  if (B.conf === 'name') con.push('Dati esterni abbinati solo per nome: verifica che sia la persona giusta.');
  return { pro, con, chain, steps, theirs, prec };
}

export function renderSheet(S, st, res, h) {
  const host = $('sc-sheet');
  $('sc-tabs').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.tab === st.tab));
    if (b.dataset.tab === 'compare') b.textContent = `Confronto${st.pins.length ? ` (${st.pins.length})` : ''}`;
  });
  if (st.tab === 'compare') { renderCompare(S, st, res, h, host); return; }
  const r = res.current;
  if (!r) {
    host.innerHTML = `<p class="empty">${st.pick ? `${name(st.pick)} non è proponibile: ${esc(S.whyNot(st, st.pick, res.all) || 'nessun dato')}.` : 'Scegli una proposta per vedere perché conviene e che cosa può andare storto.'}</p>`;
    return;
  }
  const x = reasons(S, st, r);
  host.innerHTML = `
    <div class="eyebrow">Proposta n. ${r.rank} su ${fmt(res.all.length)} · punteggio ${pct(r.score)}/100</div>
    <p class="d-name">${esc(r.a.name)} <span class="x">×</span> ${esc(r.b.name)}</p>
    <div class="stats">
      <div class="stat" title="Nodi che i tuoi act raggiungerebbero in ${S.REACH} passi solo grazie a questa collaborazione"><div class="v">+${fmt(r.gain)}</div><div class="k">nuovi contatti</div></div>
      <div class="stat" title="Passi tra i due act nella rete di oggi"><div class="v">${x.steps ?? '–'}</div><div class="k">passi oggi</div></div>
      <div class="stat" title="Quante volte resta tra le prime 3 facendo variare ogni peso fino al ±50%"><div class="v">${pct(r.stable)}%</div><div class="k">resta in top 3</div></div>
    </div>
    <div class="actions">
      <button class="btn ${st.view === 'net' ? 'on' : 'tint'}" data-a="view">${st.view === 'net' ? 'Torna alla tavola' : 'Prima e dopo'}</button>
      <button class="btn ${st.pins.includes(r.b) ? 'on' : ''}" data-a="pin">${st.pins.includes(r.b) ? 'Nel confronto' : 'Confronta'}</button>
    </div>
    ${x.pro.length ? `<h3>Perché sì</h3><ul class="args pro">${x.pro.map((t) => `<li>${t}</li>`).join('')}</ul>` : ''}
    ${x.con.length ? `<h3>Che cosa può andare storto</h3><ul class="args con">${x.con.map((t) => `<li>${t}</li>`).join('')}</ul>` : ''}
    ${x.chain ? `<h3>Chi vi può presentare</h3><div class="chain">${x.chain.map((n) => `<span>${g(n)}${esc(n.name)}</span>`).join('<i>›</i>')}</div>` : ''}
    ${x.theirs.length ? `<h3>Con chi trattare</h3><div class="chain">${x.theirs.map((l) => `<span>${g(l.label)}${esc(l.label.name)}${l.via ? ` <em>tramite ${esc(l.via.name)}</em>` : ''}</span>`).join('')}</div>` : ''}
    ${r.also.length ? `<h3>Alternative nello stesso gruppo</h3><p class="meta">${r.also.slice(0, 6).map((n) => esc(n.name)).join(', ')}${r.also.length > 6 ? ` e altri ${r.also.length - 6}` : ''}</p>` : ''}
    <div class="actions one"><button class="btn" data-a="copy">Copia la scheda</button></div>`;
  host.querySelector('[data-a="view"]').addEventListener('click', h.toggleView);
  host.querySelector('[data-a="pin"]').addEventListener('click', () => h.pin(r.b));
  host.querySelector('[data-a="copy"]').addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    try { await navigator.clipboard.writeText(memo(S, st, r, x)); b.textContent = 'Copiata'; } catch { b.textContent = 'Copia non riuscita'; }
    setTimeout(() => { b.textContent = 'Copia la scheda'; }, 1600);
  });
}

const plain = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.textContent; };
function memo(S, st, r, x) {
  return [
    `${st.label.name}: proposta di collaborazione ${r.a.name} × ${r.b.name}`,
    `Obiettivo: ${OBJECTIVES[st.objective].name}${st.objective === 'genre' ? ` (${FAMILY_LABEL[st.target]})` : ''}. Posizione ${r.rank}, punteggio ${pct(r.score)}/100, in top 3 nel ${pct(r.stable)}% delle varianti dei pesi.`,
    `Pesi: ${CRITERIA.map((c) => `${c.name} ${st.weights[c.k]}`).join(', ')}.`,
    '', 'Perché sì:', ...x.pro.map((t) => `- ${plain(t)}`),
    '', 'Che cosa può andare storto:', ...x.con.map((t) => `- ${plain(t)}`),
    '', x.chain ? `Contatti: ${x.chain.map((n) => n.name).join(' > ')}` : 'Contatti: nessuno in comune',
    `Con chi trattare: ${x.theirs.map((l) => l.label.name).join(', ') || 'label sconosciuta'}`,
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* Confronto tra 2-3 proposte                                           */
/* ------------------------------------------------------------------ */
function renderCompare(S, st, res, h, host) {
  const rows = st.pins.map((b) => res.all.find((r) => r.b === b) || null);
  const lost = st.pins.filter((_, i) => !rows[i]);
  const on = rows.map((r, i) => r && { r, tag: PIN[i], x: reasons(S, st, r) }).filter(Boolean);
  const list = `<div class="chain">${st.pins.map((b, i) => `<span><b class="tag">${PIN[i]}</b>${esc(b.name)}<button class="un" data-id="${b.id}" aria-label="Togli ${esc(b.name)}">×</button></span>`).join('')}</div>`;
  if (on.length < 2) {
    host.innerHTML = `<p class="empty">Premi <b>+</b> accanto ad almeno due proposte per metterle a confronto.</p>${st.pins.length ? list : ''}`;
  } else {
    const best = [...on].sort((a, b) => b.r.score - a.r.score);
    const line = (t, f, better) => {
      const vals = on.map(f);
      const m = Math[better](...vals.filter((v) => typeof v === 'number'));
      return `<tr><th>${t}</th>${vals.map((v) => `<td class="${v === m && vals.some((u) => u !== v) ? 'best' : ''}">${v ?? '–'}</td>`).join('')}</tr>`;
    };
    host.innerHTML = `${list}
      <p class="verdict">${verdict(st, best)}</p>
      <table class="cmp"><thead><tr><th></th>${on.map((o) => `<th><b class="tag">${o.tag}</b></th>`).join('')}</tr></thead><tbody>
        ${line('Punteggio', (o) => pct(o.r.score), 'max')}
        ${line('Nuovi contatti', (o) => o.r.gain, 'max')}
        ${line('Passi oggi', (o) => o.x.steps, 'min')}
        ${line('Edizioni Wikipedia', (o) => S.info(o.r.b).pop, 'max')}
        ${line('Precedenti tra label', (o) => o.x.prec.length, 'max')}
        ${line('Resta in top 3 (%)', (o) => pct(o.r.stable), 'max')}
      </tbody></table>
      <h3>Rispetto a tutti i candidati</h3>${CRITERIA.map((c, i) => strip(c, i, on, res, st)).join('')}
      <p class="foot">In grigio la distribuzione dei ${fmt(res.all.length)} candidati, da 0 a 100: più il pallino si stacca verso destra, più la proposta è rara su quel criterio.</p>`;
  }
  if (lost.length) host.insertAdjacentHTML('beforeend', `<p class="foot">${lost.map((b) => esc(b.name)).join(', ')}: fuori classifica con i vincoli attuali.</p>`);
  host.querySelectorAll('.un').forEach((b) => b.addEventListener('click', () => h.pin(st.pins.find((n) => n.id === b.dataset.id))));
}

/** Un criterio: distribuzione di tutti i candidati e posizione di quelli a confronto. */
function strip(c, i, on, res, st) {
  const W = 300, H = 34, BASE = 24, x0 = 8, x1 = W - 8, GAP = 15, BINS = 40;
  const X = (v) => x0 + v * (x1 - x0);
  const bins = new Array(BINS).fill(0);
  for (const r of res.all) if (!Number.isNaN(r.f[i])) bins[Math.min(BINS - 1, Math.floor(r.f[i] * BINS))]++;
  const top = Math.max(...bins, 1);
  // pallini affiancati quando i valori quasi coincidono
  const dots = on.map((o) => ({ tag: o.tag, v: o.r.f[i] })).filter((o) => !Number.isNaN(o.v)).sort((a, b) => a.v - b.v);
  dots.forEach((o, k) => { o.x = k ? Math.max(X(o.v), dots[k - 1].x + GAP) : X(o.v); });
  for (let k = dots.length - 1; k >= 0; k--) dots[k].x = Math.min(dots[k].x, k === dots.length - 1 ? x1 : dots[k + 1].x - GAP);
  const bars = bins.map((b, k) => {
    const hgt = 22 * Math.sqrt(b / top);
    return b ? `<rect x="${X(k / BINS) + 0.5}" width="${(x1 - x0) / BINS - 1}" y="${BASE - hgt}" height="${hgt}" class="dist"/>` : '';
  }).join('');
  return `<div class="strip ${st.weights[c.k] ? '' : 'off'}"><div class="s-h"><span>${c.name}</span><em>peso ${st.weights[c.k]}</em></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${c.name}: ${dots.map((o) => `${o.tag} ${pct(o.v)}`).join(', ')}">
      ${bars}<line x1="${x0}" x2="${x1}" y1="${BASE}" y2="${BASE}" class="base"/>
      ${dots.map((o) => `<g><title>${pct(o.v)} su 100</title><circle cx="${o.x}" cy="${BASE}" r="7.5" class="dot"/><text x="${o.x}" y="${BASE}" dy=".36em" text-anchor="middle">${o.tag}</text></g>`).join('')}
    </svg></div>`;
}

/** Chi vince e quale singolo peso basterebbe cambiare per ribaltare la scelta. */
function verdict(st, best) {
  const [p, q] = best;
  const total = (r, w) => CRITERIA.reduce((s, c, i) => s + w[c.k] * (Number.isNaN(r.f[i]) ? 0.3 : r.f[i]), 0);
  let flip = null;
  for (const c of CRITERIA) for (let v = 0; v <= 5; v++) {
    const w = { ...st.weights, [c.k]: v };
    if (total(q.r, w) <= total(p.r, w)) continue;
    const d = Math.abs(v - st.weights[c.k]);
    if (!flip || d < flip.d) flip = { c, v, d };
  }
  const head = `Con le tue priorità conviene ${name(p.r.b)}.`;
  return flip
    ? `${head} ${name(q.r.b)} passa davanti se il peso di <b>${flip.c.name.toLowerCase()}</b> va da ${st.weights[flip.c.k]} a ${flip.v}.`
    : `${head} Nessun singolo peso basta a ribaltare la scelta a favore di ${name(q.r.b)}.`;
}
