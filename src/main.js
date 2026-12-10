import dagre from '@dagrejs/dagre';
import './style.css';
import { ACTS, NODES, EDGES, BY_ID, ENDINGS, SECRET, EDGE_LABELS } from './data.js';
import { WEAPONS, LOWE_TIP } from './weapons.js';
import { WEAPON_CLASSES, weaponClass, weaponIcon } from './icons.js';
import { OPTIONALS } from './optionals.js';
import { FIXERS, SIDE_GROUPS, GIG_LIST, JOB_LIST } from './jobs.js';
import { OUTCOME_KINDS } from './outcomes.js';

// ───────────────────────── weapons index ─────────────────────────
// gains[optionId] = weapons that need this option; losses[optionId] = weapons a sibling option needs
const weaponsAt = {};
const gains = {};
const losses = {};
for (const w of WEAPONS) {
  if (w.node && !w.needs) (weaponsAt[w.node] ||= []).push(w);
  if (w.needs) {
    for (const id of w.needs) (gains[id] ||= []).push(w);
    const parents = new Set(w.needs.map((id) => BY_ID[id].parent));
    for (const pid of parents) {
      for (const sib of BY_ID[pid].choice.options) if (!w.needs.includes(sib)) (losses[sib] ||= []).push(w);
    }
  }
}
function weaponLine(n) {
  const g = (gains[n.id] || []).map((w) => '+' + w.name);
  const l = (losses[n.id] || []).map((w) => '−' + w.name);
  return [...g, ...l];
}

// ───────────────────────── outcomes ─────────────────────────
// Everything a choice leads to: the hand-written outcomes, plus ending and
// iconic-weapon effects worked out from the rules so they never drift.
const outcomeCache = new Map();
function allOutcomes(opt) {
  if (outcomeCache.has(opt.id)) return outcomeCache.get(opt.id);
  const out = [...opt.outcomes];
  const named = new Set(out.filter((x) => x.to).map((x) => x.to));
  const st = { done: new Set(), picks: { [opt.parent]: opt.id } };
  const base = { done: new Set(), picks: {} };
  for (const def of ENDINGS) {
    if (named.has(def.id)) continue;
    const name = BY_ID[def.id].title;
    if (def.blockedBy && def.blockedBy(st)) out.push({ k: 'lock', t: `Rules out ${name}.`, to: def.id });
    else if (def.reqs.some((r) => !r.optional && r.test(st) && !r.test(base))) out.push({ k: 'ending', t: `Counts toward ${name}.`, to: def.id });
  }
  for (const w of gains[opt.id] || []) out.push({ k: 'item', t: `Iconic ${w.type.toLowerCase()}: ${w.name}.`, to: w.node !== opt.id ? w.node : undefined });
  for (const w of losses[opt.id] || []) out.push({ k: 'lock', t: `You miss the iconic ${w.name}.` });
  out.sort((a, b) => OUTCOME_KINDS[a.k].order - OUTCOME_KINDS[b.k].order);
  outcomeCache.set(opt.id, out);
  return out;
}
function outcomeKinds(opt) {
  return new Set(allOutcomes(opt).map((x) => x.k));
}

// What lights up on the map when a choice (or a decision) is selected:
// lit = what it opens or changes, lost = what it closes off.
const OPEN_STYLES = new Set(['main', 'side', 'req']);
function reachOf(id) {
  const n = BY_ID[id];
  const lit = new Set([id]);
  const lost = new Set();
  if (n.kind === 'quest' && n.choice) {
    for (const ed of EDGES) if (ed.to === id) lit.add(ed.from);
    for (const o of n.choice.options) {
      const r = reachOf(o);
      r.lit.forEach((x) => lit.add(x));
      r.lost.forEach((x) => lost.add(x));
    }
    for (const x of lost) if (lit.has(x)) lost.delete(x);
    return { lit, lost };
  }
  if (n.kind !== 'option') return { lit: relatedSet(id), lost };
  lit.add(n.parent);
  for (const x of allOutcomes(n)) if (x.to) (x.k === 'lock' ? lost : lit).add(x.to);
  // follow the questlines this choice opens: side jobs, unlocks and the
  // routes they lead into, but not the whole main story after it
  const follow = (start, into) => {
    const queue = [start];
    const seen = new Set(queue);
    while (queue.length) {
      const cur = queue.shift();
      const c = BY_ID[cur];
      for (const ed of EDGES) {
        if (ed.from !== cur || !OPEN_STYLES.has(ed.style) || seen.has(ed.to)) continue;
        if (ed.style === 'main' && !(c.kind === 'option' || c.type === 'side')) continue;
        seen.add(ed.to);
        into.add(ed.to);
        const t = BY_ID[ed.to];
        if (t.kind === 'quest' && t.choice) continue; // stop at the next decision
        queue.push(ed.to);
      }
    }
  };
  follow(id, lit);
  for (const x of [...lost]) follow(x, lost);
  for (const x of lit) lost.delete(x);
  lost.delete(id);
  return { lit, lost };
}

function outcomeList(items, { links = true } = {}) {
  return `<ul class="outs">${items.map((x) => `<li class="out out-${x.k}${x.dim ? ' dim' : ''}" title="${esc(OUTCOME_KINDS[x.k].label)}"><i aria-hidden="true">${OUTCOME_KINDS[x.k].icon}</i><span>${esc(x.t)}${links && x.to ? ' ' + nodeLink(x.to, '→ ' + BY_ID[x.to].title) : ''}</span></li>`).join('')}</ul>`;
}
function outcomeGroups(opt) {
  const groups = {};
  for (const x of allOutcomes(opt)) (groups[x.k] ||= []).push(x);
  return Object.entries(groups).map(([k, items]) => `<div class="og og-${k}"><h4><i>${OUTCOME_KINDS[k].icon}</i>${OUTCOME_KINDS[k].label}</h4>${outcomeList(items)}</div>`).join('');
}

const SVGNS = 'http://www.w3.org/2000/svg';
const STORE_KEY = 'ncdm-state-v1';

// ───────────────────────── state ─────────────────────────
function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    return {
      done: new Set(raw.done || []),
      picks: raw.picks || {},
      manual: raw.manual || {},
      spoilers: !!raw.spoilers,
      pathOnly: !!raw.pathOnly,
      got: new Set(raw.got || []),
      opt: new Set(raw.opt || []),
      jobs: new Set(raw.jobs || []),
      allJobs: !!raw.allJobs,
    };
  } catch {
    return { done: new Set(), picks: {}, manual: {}, spoilers: false, pathOnly: false, got: new Set(), opt: new Set(), jobs: new Set(), allJobs: false };
  }
}
const state = loadState();
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...state, done: [...state.done], got: [...state.got], opt: [...state.opt], jobs: [...state.jobs] }));
  } catch { /* storage unavailable: progress lives for this tab only */ }
}

const quests = NODES.filter((n) => n.kind === 'quest');

function pick(choiceId, optId) {
  if (state.picks[choiceId] === optId) {
    delete state.picks[choiceId];
  } else {
    state.picks[choiceId] = optId;
    state.done.add(choiceId);
    // picking an option implies the quests that lead to it are done
    markAncestorsDone(choiceId);
  }
  commit();
}
function toggleDone(id) {
  if (state.done.has(id)) {
    state.done.delete(id);
    delete state.picks[id];
  } else {
    state.done.add(id);
    markAncestorsDone(id);
  }
  commit();
}
function markAncestorsDone(id) {
  const seen = new Set();
  const walk = (nid) => {
    for (const ed of EDGES) {
      if (ed.to !== nid || ed.style === 'req' || ed.style === 'effect' || ed.style === 'lock' || seen.has(ed.from)) continue;
      seen.add(ed.from);
      const n = BY_ID[ed.from];
      if (n.kind === 'quest' && !n.choice) state.done.add(n.id);
      // stop at options: reaching a quest does not tell us which branch was taken
      if (n.kind !== 'option') walk(ed.from);
    }
  };
  walk(id);
}
function commit() {
  save();
  renderMapState();
  renderPanel();
  renderEndings();
  renderDecisions();
  renderList();
  renderWeapons();
  renderJobs();
  renderMeter();
  renderMinimap();
}

// ───────────────────────── derived status ─────────────────────────
function reqMet(id) {
  const r = BY_ID[id];
  return r.kind === 'option' ? state.picks[r.parent] === id : state.done.has(id);
}
function optionStatus(n) {
  const chosen = state.picks[n.parent];
  if (chosen === n.id) return 'picked';
  if (chosen) return 'rejected';
  if (n.requires && n.requires.some((r) => !reqMet(r))) return 'locked';
  return 'open';
}
// nodes and edges on the player's logged path
function onPath(n) {
  if (n.kind === 'option') return optionStatus(n) === 'picked';
  if (n.kind === 'ending') return endingStatus(n.id).status === 'available' && EDGES.some((ed) => ed.to === n.id && ed.style !== 'effect' && ed.style !== 'lock' && onPath(BY_ID[ed.from]));
  return state.done.has(n.id);
}
function nodeStatus(n) {
  if (n.kind === 'option') return optionStatus(n);
  if (n.kind === 'ending') return endingStatus(n.id).status;
  return state.done.has(n.id) ? 'done' : 'open';
}
function endingStatus(id) {
  const def = ENDINGS.find((x) => x.id === id);
  const results = def.reqs.map((r) => {
    const ok = r.test(state);
    return { ...r, ok, pending: r.soft && !ok };
  });
  let status = results.filter((r) => !r.soft && !r.optional).every((r) => r.ok) ? 'available' : 'locked';
  if (def.blockedBy && def.blockedBy(state)) status = 'missed';
  return { status, results, def };
}

// is a node on the player's chosen path? (used to dim alternatives)
function isMuted(n) {
  if (n.kind === 'option') return optionStatus(n) === 'rejected';
  return false;
}

// ───────────────────────── layout ─────────────────────────
function sizeOf(n) {
  const base = SIZE[n.kind];
  if (n.kind === 'option' && weaponLine(n).length) return { w: base.w, h: base.h + 22 };
  return base;
}
const SIZE = {
  quest: { w: 230, h: 70 },
  option: { w: 260, h: 112 },
  ending: { w: 210, h: 74 },
};
const FLOATING = new Set(['req', 'effect', 'lock']);
function layout() {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 18, ranksep: 64, edgesep: 12, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of NODES) g.setNode(n.id, { width: sizeOf(n).w, height: sizeOf(n).h });
  // requirement edges are drawn but don't shape the layout, so Act 3 stays compact
  for (const ed of EDGES) if (!FLOATING.has(ed.style)) g.setEdge(ed.from, ed.to, { weight: ed.style === 'side' ? 1 : 3, minlen: 1 });
  dagre.layout(g);
  const pos = {};
  for (const id of g.nodes()) pos[id] = g.node(id);
  const edges = EDGES.map((ed) => {
    if (!FLOATING.has(ed.style)) return { ...ed, points: g.edge(ed.from, ed.to).points };
    const a = pos[ed.from];
    const z = pos[ed.to];
    const sa = sizeOf(BY_ID[ed.from]);
    const sz = sizeOf(BY_ID[ed.to]);
    // anchor on the facing sides so backward links still read clearly
    const fwd = z.x >= a.x;
    return { ...ed, points: [{ x: a.x + (fwd ? sa.w / 2 : -sa.w / 2), y: a.y }, { x: z.x + (fwd ? -sz.w / 2 : sz.w / 2), y: z.y }] };
  });
  return { pos, edges, width: g.graph().width, height: g.graph().height };
}
const L = layout();

// ───────────────────────── svg helpers ─────────────────────────
function el(name, attrs = {}, parent) {
  const node = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}
function pathFrom(points) {
  // smooth curve through dagre points
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const mx = (p0.x + p1.x) / 2;
    d += ` C${mx},${p0.y} ${mx},${p1.y} ${p1.x},${p1.y}`;
  }
  return d;
}
function wrap(text, max, maxLines = 2) {
  const words = text.split(' ');
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if ((cur + ' ' + w).trim().length > max && cur) lines.push(w);
    else lines[lines.length - 1] = (cur + ' ' + w).trim();
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = lines[maxLines - 1].replace(/.{0,2}$/, '…');
  }
  return lines;
}
function shape(kind, w, h) {
  const c = 12;
  if (kind === 'ending') {
    return `M${-w / 2 + 18},${-h / 2} L${w / 2 - 18},${-h / 2} L${w / 2},0 L${w / 2 - 18},${h / 2} L${-w / 2 + 18},${h / 2} L${-w / 2},0 Z`;
  }
  if (kind === 'option') {
    return `M${-w / 2},${-h / 2} L${w / 2 - c},${-h / 2} L${w / 2},${-h / 2 + c} L${w / 2},${h / 2} L${-w / 2 + c},${h / 2} L${-w / 2},${h / 2 - c} Z`;
  }
  return `M${-w / 2},${-h / 2} L${w / 2 - c},${-h / 2} L${w / 2},${-h / 2 + c} L${w / 2},${h / 2} L${-w / 2},${h / 2} Z`;
}

// ───────────────────────── map render ─────────────────────────
const svg = document.getElementById('canvas');
const wrapEl = document.getElementById('canvas-wrap');
let view = { x: 0, y: 0, k: 1 };
let selected = null;
let actFilter = null;
const SECRET_CHIP = 'secret';
const SECRET_COLOR = '#b6ff3e';
const nodeEls = {};
const edgeEls = [];

function buildMap() {
  const defs = el('defs', {}, svg);
  defs.innerHTML = `
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M40 0H0V40" fill="none" stroke="var(--grid)" stroke-width="1"/>
    </pattern>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/>
    </marker>`;
  el('rect', { x: -5000, y: -5000, width: 20000, height: 20000, fill: 'url(#grid)', class: 'bg' }, svg);
  const world = el('g', { id: 'world' }, svg);

  // act column headers: placed at the left-most node of each act
  const heads = el('g', { class: 'act-heads' }, world);
  for (const [act, meta] of Object.entries(ACTS)) {
    const xs = NODES.filter((n) => n.act === act).map((n) => L.pos[n.id].x - sizeOf(n).w / 2);
    if (!xs.length || act === 'side') continue;
    const x = Math.min(...xs);
    const t = el('text', { x, y: 14, class: 'act-head', fill: meta.color }, heads);
    t.textContent = meta.label.toUpperCase();
  }

  const eg = el('g', { class: 'edges' }, world);
  for (const ed of L.edges) {
    const p = el('path', { d: pathFrom(ed.points), class: `edge edge-${ed.style}`, 'marker-end': 'url(#arrow)' }, eg);
    if (EDGE_LABELS[ed.style]) {
      const title = el('title', {}, p);
      title.textContent = `${EDGE_LABELS[ed.style]}: ${BY_ID[ed.from].title} → ${BY_ID[ed.to].title}`;
    }
    edgeEls.push({ ed, p });
  }

  const ng = el('g', { class: 'nodes' }, world);
  for (const n of NODES) {
    const { x, y } = L.pos[n.id];
    const { w, h } = sizeOf(n);
    const color = ACTS[n.act].color;
    const g = el('g', { class: `node node-${n.kind}${n.secret ? ' node-secret' : ''}${n.missable ? ' node-missable' : ''}`, transform: `translate(${x},${y})`, tabindex: 0, role: 'button', 'aria-label': n.title, 'data-id': n.id, style: `--c:${color}` }, ng);
    el('path', { d: shape(n.kind, w, h), class: 'node-body' }, g);
    if (n.kind !== 'ending') el('rect', { x: -w / 2, y: -h / 2, width: 4, height: h, class: 'node-accent' }, g);

    const lines = wrap(n.title, n.kind === 'option' ? 28 : 24);
    let tag = n.kind === 'quest' ? (n.choice ? 'DECISION' : n.type === 'side' ? 'SIDE JOB' : 'MAIN JOB') : n.kind === 'option' ? 'CHOICE' : 'ENDING';
    if (n.secret) tag = n.choice ? '✦ SECRET · DECISION' : '✦ SECRET JOB';
    else if (n.missable) tag += ' · MISSABLE';
    const tx = n.kind === 'ending' ? 0 : -w / 2 + 14;
    const anchor = n.kind === 'ending' ? 'middle' : 'start';
    const tagY = -h / 2 + 16;
    const tagEl = el('text', { x: tx, y: tagY, class: 'node-tag', 'text-anchor': anchor }, g);
    tagEl.textContent = tag;
    const startY = lines.length === 1 ? tagY + 25 : tagY + 20;
    lines.forEach((line, i) => {
      const t = el('text', { x: tx, y: startY + i * 17, class: 'node-title', 'text-anchor': anchor }, g);
      t.textContent = line;
    });
    // implications, printed right on the choice card
    if (n.kind === 'option' && n.consequences) {
      const y0 = startY + lines.length * 17 + 4;
      const impl = wrap(n.consequences.join(' '), 38, lines.length === 1 ? 4 : 3);
      el('line', { x1: tx, x2: w / 2 - 12, y1: y0 - 12, y2: y0 - 12, class: 'impl-rule' }, g);
      impl.forEach((line, i) => {
        const t = el('text', { x: tx, y: y0 + i * 15, class: 'node-impl' }, g);
        t.textContent = (i === 0 ? '→ ' : '   ') + line;
      });
      const wl = weaponLine(n);
      if (wl.length) {
        const wt = el('text', { x: tx, y: h / 2 - 12, class: 'node-weapon' }, g);
        let s = '⚔ ';
        let used = 2;
        for (let i = 0; i < wl.length; i++) {
          const part = wl[i];
          if (used + part.length > 40) {
            const more = el('tspan', { class: 'w-more' }, wt);
            more.textContent = `+${wl.length - i} more`;
            break;
          }
          const span = el('tspan', { class: part.startsWith('+') ? 'w-gain' : 'w-loss' }, wt);
          span.textContent = s + part + '  ';
          used += part.length + 2;
          s = '';
        }
      }
      const tip = el('title', {}, g);
      tip.textContent = `${n.title}\n${n.consequences.map((c) => '• ' + c).join('\n')}`;
    }
    if (OPTIONALS[n.id]) {
      const ob = el('g', { class: 'obadge', transform: `translate(${-w / 2 + 14},${h / 2 - 8})` }, g);
      const ot = el('text', {}, ob);
      const story = OPTIONALS[n.id].some((x) => x.impact === 'story');
      ot.textContent = `◇ ${OPTIONALS[n.id].length} optional${story ? ' · matters' : ''}`;
      if (story) ob.classList.add('obadge-story');
      const tt = el('title', {}, ob);
      tt.textContent = 'Optional objectives:\n' + OPTIONALS[n.id].map((x) => '• ' + x.task).join('\n');
    }
    if (n.kind === 'quest' && weaponsAt[n.id]) {
      const wb = el('g', { class: 'wbadge', transform: `translate(${w / 2 - 30},${h / 2 - 12})` }, g);
      const wt = el('text', { 'text-anchor': 'middle', x: 12 }, wb);
      wt.textContent = `⚔ ${weaponsAt[n.id].length}`;
      const tt = el('title', {}, wb);
      tt.textContent = 'Iconics here: ' + weaponsAt[n.id].map((x) => x.name).join(', ');
    }
    // status badge
    const badge = el('g', { class: 'badge', transform: `translate(${w / 2 - 16},${-h / 2 + 14})` }, g);
    el('circle', { r: 8 }, badge);
    el('text', { 'text-anchor': 'middle', y: 4 }, badge);

    g.addEventListener('click', (ev) => { ev.stopPropagation(); select(n.id); });
    g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(n.id); } });
    nodeEls[n.id] = g;
  }
}

// act chips filter by act; the extra "Secret" chip picks out hidden and lifepath-only jobs
function inFilter(n) {
  if (actFilter === SECRET_CHIP) return !!(n.secret || BY_ID[n.parent]?.secret);
  return n.act === actFilter;
}
function renderMapState() {
  const reach = selected ? reachOf(selected) : null;
  const related = reach ? new Set([...reach.lit, ...reach.lost]) : null;
  const path = new Set(NODES.filter(onPath).map((n) => n.id));
  const pathMode = state.pathOnly && path.size > 0;
  svg.classList.toggle('path-mode', pathMode);
  for (const n of NODES) {
    const g = nodeEls[n.id];
    const st = nodeStatus(n);
    g.dataset.status = st;
    g.classList.toggle('on-path', path.has(n.id));
    g.classList.toggle('off-path', pathMode && !path.has(n.id) && !(n.kind === 'option' && st === 'open' && path.has(n.parent)));
    g.classList.toggle('muted', isMuted(n));
    g.classList.toggle('selected', selected === n.id);
    g.classList.toggle('lost', !!reach && reach.lost.has(n.id));
    g.classList.toggle('reached', !!reach && reach.lit.has(n.id) && selected !== n.id);
    g.classList.toggle('faded', (actFilter && !inFilter(n)) || (related && !related.has(n.id)));
    g.classList.toggle('shield', state.spoilers && n.kind !== 'quest' && st !== 'picked');
    const badgeText = g.querySelector('.badge text');
    badgeText.textContent = { done: '✓', picked: '✓', locked: '🔒', available: '◆', missed: '✕', rejected: '–' }[st] || '';
  }
  for (const { ed, p } of edgeEls) {
    const from = BY_ID[ed.from];
    const to = BY_ID[ed.to];
    const active = !FLOATING.has(ed.style) && path.has(ed.from) && path.has(ed.to);
    p.classList.toggle('active', active);
    p.classList.toggle('off-path', pathMode && !active && !(ed.style === 'choice' && path.has(ed.from)));
    p.classList.toggle('muted', isMuted(from) || isMuted(to));
    p.classList.toggle('lit', FLOATING.has(ed.style) && !!selected && (ed.from === selected || ed.to === selected || BY_ID[ed.from].parent === selected || (related.has(ed.from) && related.has(ed.to))));
    p.classList.toggle('faded', (actFilter && !inFilter(from) && !inFilter(to)) || (related && !(related.has(ed.from) && related.has(ed.to))));
  }
}

function relatedSet(id) {
  const set = new Set([id]);
  for (const ed of EDGES) {
    if (ed.from === id) set.add(ed.to);
    if (ed.to === id) set.add(ed.from);
  }
  return set;
}

// ───────────────────────── pan & zoom ─────────────────────────
function applyView() {
  document.getElementById('world').setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`);
  updateMinimapView();
  svg.querySelector('.bg').setAttribute('transform', `translate(${view.x % (40 * view.k)},${view.y % (40 * view.k)}) scale(${view.k})`);
}
function fit(overview = false) {
  const r = wrapEl.getBoundingClientRect();
  const k = Math.min(r.width / (L.width + 40), r.height / (L.height + 40), 1.1);
  const kk = Math.max(k, 0.15);
  view = { k: kk, x: (r.width - L.width * kk) / 2, y: (r.height - L.height * kk) / 2 };
  if (!overview && k < 0.45) {
    // too small to read: start at the beginning of the story, readable scale
    view.k = 0.95;
    view.x = 20;
    view.y = r.height / 2 - L.pos.rescue.y * view.k;
  }
  applyView();
}
function zoomAt(factor, cx, cy) {
  const k = Math.min(2.5, Math.max(0.2, view.k * factor));
  view.x = cx - ((cx - view.x) * k) / view.k;
  view.y = cy - ((cy - view.y) * k) / view.k;
  view.k = k;
  applyView();
}
function centerOn(id, animate = true) {
  const r = wrapEl.getBoundingClientRect();
  const p = L.pos[id];
  const panelOpen = !document.getElementById('panel').hidden && r.width > 760;
  const usable = panelOpen ? r.width - 380 : r.width;
  const k = Math.max(view.k, 0.8);
  const target = { k, x: usable / 2 - p.x * k, y: r.height / 2 - p.y * k };
  if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { view = target; applyView(); return; }
  const from = { ...view };
  const t0 = performance.now();
  const step = (t) => {
    const u = Math.min(1, (t - t0) / 380);
    const ease = 1 - Math.pow(1 - u, 3);
    view = { k: from.k + (target.k - from.k) * ease, x: from.x + (target.x - from.x) * ease, y: from.y + (target.y - from.y) * ease };
    applyView();
    if (u < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const pointers = new Map();
let dragStart = null;
let pinchStart = null;
svg.addEventListener('pointerdown', (ev) => {
  pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pointers.size === 1) dragStart = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y, moved: false };
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchStart = { d: Math.hypot(a.x - b.x, a.y - b.y), k: view.k };
  }
});
svg.addEventListener('pointermove', (ev) => {
  if (!pointers.has(ev.pointerId)) return;
  pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pointers.size === 2 && pinchStart) {
    const [a, b] = [...pointers.values()];
    const r = svg.getBoundingClientRect();
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    zoomAt((pinchStart.k * d) / pinchStart.d / view.k, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    return;
  }
  if (!dragStart) return;
  const dx = ev.clientX - dragStart.x;
  const dy = ev.clientY - dragStart.y;
  if (!dragStart.moved && Math.hypot(dx, dy) < 4) return;
  if (!dragStart.moved) { dragStart.moved = true; svg.setPointerCapture(ev.pointerId); svg.classList.add('dragging'); }
  view.x = dragStart.vx + dx;
  view.y = dragStart.vy + dy;
  applyView();
});
const endPointer = (ev) => {
  pointers.delete(ev.pointerId);
  if (pointers.size < 2) pinchStart = null;
  if (pointers.size === 0) {
    svg.classList.remove('dragging');
    // a click on empty space (no drag) clears selection
    if (dragStart && !dragStart.moved && ev.target.closest && !ev.target.closest('.node') && ev.type === 'pointerup') select(null);
    dragStart = null;
  }
};
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
svg.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const r = svg.getBoundingClientRect();
  if (ev.ctrlKey || Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
    zoomAt(Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)), ev.clientX - r.left, ev.clientY - r.top);
  } else {
    view.x -= ev.deltaX;
    applyView();
  }
}, { passive: false });
// the click handler on nodes stops propagation, but pointerup fires first; guard drags
svg.addEventListener('click', (ev) => { if (svg.classList.contains('dragging')) ev.stopPropagation(); }, true);

document.getElementById('zoom-in').onclick = () => { const r = svg.getBoundingClientRect(); zoomAt(1.25, r.width / 2, r.height / 2); };
document.getElementById('zoom-out').onclick = () => { const r = svg.getBoundingClientRect(); zoomAt(0.8, r.width / 2, r.height / 2); };
document.getElementById('fit').onclick = () => fit(true);

// ───────────────────────── minimap ─────────────────────────
const mini = document.getElementById('minimap');
const MINI_W = 220;
const miniK = MINI_W / L.width;
const MINI_H = Math.max(60, L.height * miniK);
mini.setAttribute('viewBox', `0 0 ${MINI_W} ${MINI_H}`);
mini.style.height = `${MINI_H}px`;
const miniDots = {};
for (const n of NODES) {
  const { x, y } = L.pos[n.id];
  const { w, h } = sizeOf(n);
  miniDots[n.id] = el('rect', { x: (x - w / 2) * miniK, y: (y - h / 2) * miniK, width: Math.max(2, w * miniK), height: Math.max(2, h * miniK), fill: ACTS[n.act].color, class: 'mini-node' }, mini);
}
const miniView = el('rect', { class: 'mini-view' }, mini);
function renderMinimap() {
  for (const n of NODES) miniDots[n.id].classList.toggle('on', onPath(n));
}
function updateMinimapView() {
  const r = wrapEl.getBoundingClientRect();
  miniView.setAttribute('x', (-view.x / view.k) * miniK);
  miniView.setAttribute('y', (-view.y / view.k) * miniK);
  miniView.setAttribute('width', (r.width / view.k) * miniK);
  miniView.setAttribute('height', (r.height / view.k) * miniK);
}
function miniJump(ev) {
  const r = mini.getBoundingClientRect();
  const wr = wrapEl.getBoundingClientRect();
  const gx = ((ev.clientX - r.left) / r.width) * MINI_W / miniK;
  const gy = ((ev.clientY - r.top) / r.height) * MINI_H / miniK;
  view.x = wr.width / 2 - gx * view.k;
  view.y = wr.height / 2 - gy * view.k;
  applyView();
}
mini.addEventListener('pointerdown', (ev) => {
  ev.stopPropagation();
  mini.setPointerCapture(ev.pointerId);
  miniJump(ev);
  const move = (e2) => miniJump(e2);
  mini.addEventListener('pointermove', move);
  mini.addEventListener('pointerup', () => mini.removeEventListener('pointermove', move), { once: true });
});

// ───────────────────────── detail panel ─────────────────────────
const panel = document.getElementById('panel');
function select(id, { center = false } = {}) {
  selected = id;
  panel.hidden = !id;
  renderPanel();
  renderMapState();
  if (id && center) centerOn(id);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function nodeLink(id, label) {
  const n = BY_ID[id];
  return `<button class="node-link" data-goto="${id}" style="--c:${ACTS[n.act].color}">${esc(label || n.title)}</button>`;
}

function reqItem(r) {
  const cls = r.ok ? 'ok' : r.pending ? 'later' : r.optional ? 'opt' : 'no';
  const hint = r.pending && !r.ok ? 'Decided at the end' : r.optional && !r.ok ? 'Optional' : r.hint;
  return `<li class="${cls}">${r.node ? nodeLink(r.node, r.label) : esc(r.label)}${hint ? `<small>${esc(hint)}</small>` : ''}</li>`;
}

function renderPanel() {
  if (!selected) { panel.innerHTML = ''; return; }
  const n = BY_ID[selected];
  const act = ACTS[n.act];
  const st = nodeStatus(n);
  const hide = state.spoilers && n.kind !== 'quest' && st !== 'picked';
  const parts = [];
  parts.push(`<button class="panel-close" aria-label="Close">×</button>`);
  parts.push(`<div class="panel-act" style="--c:${act.color}">${esc(act.label)} · ${n.kind === 'option' ? 'Choice' : n.kind === 'ending' ? 'Ending' : n.type === 'side' ? 'Side job' : 'Main job'}${n.secret ? ' · <span class="secret-tag">✦ Secret</span>' : ''}</div>`);
  parts.push(`<h2 class="panel-title">${esc(n.title)}</h2>`);
  if (n.also) parts.push(`<p class="panel-also">Also covers: ${n.also.map(esc).join(', ')}</p>`);

  if (n.kind === 'option') {
    const parent = BY_ID[n.parent];
    parts.push(`<p class="panel-q">Answer to ${nodeLink(parent.id)}: <em>${esc(parent.choice.q)}</em></p>`);
  }
  if (n.missable) parts.push(`<p class="missable-note">Missable: check the tips below before moving on.</p>`);
  if (n.summary) parts.push(`<p class="panel-summary ${hide ? 'blurred' : ''}">${esc(n.summary)}</p>`);
  if (n.pick) parts.push(`<div class="howto"><span>In game</span>${esc(n.pick)}</div>`);

  if (n.kind === 'option') {
    parts.push(`<h3>What it leads to</h3><div class="outgroups ${hide ? 'blurred' : ''}">${outcomeGroups(n)}</div>`);
    const sibs = BY_ID[n.parent].choice.options.filter((o) => o !== n.id);
    if (sibs.length) parts.push(`<p class="hint">Compare with ${sibs.map((o) => nodeLink(o)).join(' ')}</p>`);
  }
  if (n.requires && n.requires.length) {
    parts.push(`<h3>Requires</h3><ul class="reqs">${n.requires.map((r) => `<li class="${state.done.has(r) ? 'ok' : 'no'}">${nodeLink(r)}</li>`).join('')}</ul>`);
  }

  if (n.choice) {
    parts.push(`<h3>Decision · ${esc(n.choice.q)}</h3><div class="options">`);
    for (const optId of n.choice.options) {
      const opt = BY_ID[optId];
      const os = optionStatus(opt);
      parts.push(`<button class="opt opt-${os}" data-pick="${optId}" aria-pressed="${os === 'picked'}">
        <span class="opt-title">${esc(opt.title)}${os === 'locked' ? ' <span class="opt-lock">locked</span>' : ''}</span>
        <span class="opt-pick">${esc(opt.pick || '')}</span>
        <span class="opt-outs ${state.spoilers && os !== 'picked' ? 'blurred' : ''}">${outcomeList(allOutcomes(opt), { links: false })}</span>
      </button>`);
    }
    parts.push(`</div><p class="hint">Click your choice to log it. Click again to undo. On the map, everything these choices open is lit and everything they can close off is marked in red.</p>`);
  } else if (n.kind === 'quest') {
    parts.push(`<button class="cta ${state.done.has(n.id) ? 'on' : ''}" data-done="${n.id}">${state.done.has(n.id) ? '✓ Completed' : 'Mark as completed'}</button>`);
  } else if (n.kind === 'option') {
    parts.push(`<button class="cta ${st === 'picked' ? 'on' : ''}" data-pick="${n.id}" ${st === 'locked' ? 'disabled' : ''}>${st === 'picked' ? '✓ This is my choice' : st === 'locked' ? 'Locked: finish the requirements' : 'I chose this'}</button>`);
  } else if (n.kind === 'ending') {
    const es = endingStatus(n.id);
    const label = { available: 'Reachable with your current progress', locked: 'Not reachable yet', missed: 'Ruled out by a choice you made' }[es.status];
    parts.push(`<div class="ending-state es-${es.status}">${label}</div>`);
    parts.push(`<p class="panel-route">Route: ${esc(es.def.route)}</p>`);
    parts.push(`<ul class="reqs">${es.results.map((r) => reqItem(r)).join('')}</ul>`);
  }

  if (OPTIONALS[n.id]) {
    const tag = { story: 'Changes the story', loot: 'Loot or money', none: 'No lasting effect' };
    parts.push(`<h3>Optional objectives</h3><ul class="optlist">${OPTIONALS[n.id].map((x) => `<li class="oi-${x.impact}">
      <label><input type="checkbox" data-opt="${x.id}" ${state.opt.has(x.id) ? 'checked' : ''}/> <strong>${esc(x.task)}</strong></label>
      <span class="otag">${tag[x.impact]}</span>
      <p>${esc(x.effect)}</p></li>`).join('')}</ul>`);
  }
  const wHere = [...(weaponsAt[n.id] || []).map((w) => ({ w, kind: 'here' })), ...(gains[n.id] || []).map((w) => ({ w, kind: 'gain' })), ...(losses[n.id] || []).map((w) => ({ w, kind: 'loss' }))];
  if (wHere.length) {
    parts.push(`<h3>Iconics</h3><ul class="pweapons">${wHere.map(({ w, kind }) => `<li class="pw-${kind}">${weaponIcon(weaponClass(w.type), 'wicon-sm')}<strong>${kind === 'loss' ? 'Lose' : kind === 'gain' ? 'Unlocks' : ''} ${esc(w.name)}</strong> <small>${esc(w.type)}</small><span>${esc(w.how)}</span></li>`).join('')}</ul>`);
  }
  if (n.tips) parts.push(`<h3>Tips</h3><ul class="tips">${n.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`);

  const prev = EDGES.filter((ed) => ed.to === n.id && ed.style !== 'choice').map((ed) => ed.from);
  const next = EDGES.filter((ed) => ed.from === n.id && ed.style !== 'choice').map((ed) => ed.to);
  if (prev.length || next.length) {
    parts.push(`<div class="nav-links">`);
    if (prev.length) parts.push(`<div><h4>Comes from</h4>${prev.map((id) => nodeLink(id)).join('')}</div>`);
    if (next.length) parts.push(`<div><h4>Leads to</h4>${next.map((id) => nodeLink(id)).join('')}</div>`);
    parts.push(`</div>`);
  }
  panel.innerHTML = parts.join('');
}

panel.addEventListener('change', (ev) => {
  const id = ev.target.dataset.opt;
  if (!id) return;
  if (ev.target.checked) state.opt.add(id); else state.opt.delete(id);
  commit();
});
panel.addEventListener('click', (ev) => {
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.classList.contains('panel-close')) return select(null);
  if (t.dataset.goto) return select(t.dataset.goto, { center: true });
  if (t.dataset.done) return toggleDone(t.dataset.done);
  if (t.dataset.pick) {
    const opt = BY_ID[t.dataset.pick];
    if (optionStatus(opt) === 'locked') return;
    pick(opt.parent, opt.id);
  }
});

// ───────────────────────── search & filters ─────────────────────────
const searchEl = document.getElementById('search');
const resultsEl = document.getElementById('search-results');
let resultIdx = 0;
function runSearch() {
  const qv = searchEl.value.trim().toLowerCase();
  if (!qv) { resultsEl.hidden = true; return; }
  const hits = NODES.filter((n) => (n.title + ' ' + (n.also || []).join(' ') + ' ' + (n.summary || '') + ' ' + (n.choice?.q || '')).toLowerCase().includes(qv))
    .sort((a, b) => (b.title.toLowerCase().includes(qv) ? 1 : 0) - (a.title.toLowerCase().includes(qv) ? 1 : 0))
    .slice(0, 8);
  resultIdx = 0;
  resultsEl.innerHTML = hits.length
    ? hits.map((n, i) => `<li role="option" data-id="${n.id}" class="${i === 0 ? 'hl' : ''}"><i style="background:${ACTS[n.act].color}"></i>${esc(n.title)}<small>${esc(ACTS[n.act].label)}</small></li>`).join('')
    : '<li class="empty">No matches</li>';
  resultsEl.hidden = false;
}
searchEl.addEventListener('input', runSearch);
searchEl.addEventListener('keydown', (ev) => {
  const items = [...resultsEl.querySelectorAll('li[data-id]')];
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (!items.length) return;
    resultIdx = (resultIdx + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('hl', i === resultIdx));
  } else if (ev.key === 'Enter' && items[resultIdx]) {
    goTo(items[resultIdx].dataset.id);
  } else if (ev.key === 'Escape') {
    searchEl.value = ''; resultsEl.hidden = true; searchEl.blur();
  }
});
resultsEl.addEventListener('mousedown', (ev) => {
  const li = ev.target.closest('li[data-id]');
  if (li) { ev.preventDefault(); goTo(li.dataset.id); }
});
searchEl.addEventListener('blur', () => setTimeout(() => { resultsEl.hidden = true; }, 100));
function goTo(id) {
  resultsEl.hidden = true;
  searchEl.blur();
  showView('map');
  select(id, { center: true });
  const g = nodeEls[id];
  g.classList.remove('flash');
  void g.getBBox();
  g.classList.add('flash');
}

const chipsEl = document.getElementById('act-chips');
chipsEl.innerHTML = Object.entries(ACTS).map(([k, a]) => `<button class="chip" data-act="${k}" style="--c:${a.color}">${esc(a.label)}</button>`).join('')
  + `<button class="chip chip-secret" data-act="${SECRET_CHIP}" style="--c:${SECRET_COLOR}" title="Hidden, easy-to-miss and lifepath-only jobs">✦ Secret</button>`;
chipsEl.addEventListener('click', (ev) => {
  const b = ev.target.closest('.chip');
  if (!b) return;
  actFilter = actFilter === b.dataset.act ? null : b.dataset.act;
  chipsEl.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.act === actFilter));
  renderMapState();
  if (actFilter) {
    const first = NODES.filter(inFilter).sort((a, b) => L.pos[a.id].x - L.pos[b.id].x)[0];
    centerOn(first.id);
  }
});

const pathEl = document.getElementById('pathonly');
pathEl.checked = state.pathOnly;
pathEl.addEventListener('change', () => { state.pathOnly = pathEl.checked; commit(); });

const spoilerEl = document.getElementById('spoilers');
spoilerEl.checked = state.spoilers;
spoilerEl.addEventListener('change', () => { state.spoilers = spoilerEl.checked; commit(); });

// ───────────────────────── decisions view ─────────────────────────
// Every decision in the game side by side, with what each answer leads to.
const decisionsEl = document.getElementById('view-decisions');
const decisions = NODES.filter((n) => n.choice);
let decFilter = 'all';
let decQuery = '';
function decisionMatches(n) {
  const opts = n.choice.options.map((o) => BY_ID[o]);
  if (decFilter !== 'all' && !opts.some((o) => outcomeKinds(o).has(decFilter))) return false;
  if (!decQuery) return true;
  const hay = [n.title, n.choice.q, ...opts.flatMap((o) => [o.title, o.pick || '', ...allOutcomes(o).map((x) => x.t)])].join(' ').toLowerCase();
  return hay.includes(decQuery);
}
function renderDecisions() {
  if (!decisionsEl.querySelector('.dec-tools')) {
    decisionsEl.innerHTML = `<div class="page">
      <div class="page-head"><h1>Every decision</h1>
        <p>All <strong>${decisions.length} decisions</strong> and what each answer leads to: quests it opens or closes, who lives, romances, endings, gear, and who gets in touch later. Click a quest name to see it on the flowchart, or an answer to log it.</p></div>
      <div class="dec-tools">
        <input id="dec-search" type="search" placeholder="Filter decisions, e.g. Judy, Takemura, The Star" aria-label="Filter decisions" autocomplete="off" />
        <div class="dec-kinds" role="group" aria-label="Show decisions that affect">
          <button class="kchip on" data-k="all">All</button>
          ${Object.entries(OUTCOME_KINDS).map(([k, v]) => `<button class="kchip kchip-${k}" data-k="${k}"><i>${v.icon}</i>${v.label}</button>`).join('')}
        </div>
      </div>
      <div class="dec-list"></div></div>`;
    decisionsEl.querySelector('#dec-search').addEventListener('input', (ev) => { decQuery = ev.target.value.trim().toLowerCase(); renderDecisions(); });
  }
  const groups = Object.entries(ACTS).map(([k, a]) => {
    const items = decisions.filter((n) => n.act === k && decisionMatches(n)).sort((x, y) => L.pos[x.id].x - L.pos[y.id].x || L.pos[x.id].y - L.pos[y.id].y);
    if (!items.length) return '';
    return `<section class="dgroup" style="--c:${a.color}"><h2>${esc(a.label)}</h2>${items.map((n) => {
      const picked = state.picks[n.id];
      return `<article class="dcard ${picked ? 'has-pick' : ''}">
        <header><button class="dtitle" data-goto="${n.id}">${esc(n.title)}</button><p class="dq">${esc(n.choice.q)}</p></header>
        <div class="dopts">${n.choice.options.map((oid) => {
          const o = BY_ID[oid];
          const os = optionStatus(o);
          const items2 = allOutcomes(o).map((x) => ({ ...x, dim: decFilter !== 'all' && x.k !== decFilter }));
          return `<div class="dopt dopt-${os}">
            <button class="dopt-head" data-pick="${oid}" aria-pressed="${os === 'picked'}" ${os === 'locked' ? 'disabled' : ''}>
              <span class="dopt-title">${esc(o.title)}</span>${os === 'picked' ? '<span class="dopt-mine">My choice</span>' : os === 'locked' ? '<span class="opt-lock">locked</span>' : ''}
            </button>
            ${o.pick ? `<p class="dopt-pick">${esc(o.pick)}</p>` : ''}
            <div class="${state.spoilers && os !== 'picked' ? 'blurred' : ''}">${outcomeList(items2)}</div>
          </div>`;
        }).join('')}</div>
      </article>`;
    }).join('')}</section>`;
  }).join('');
  decisionsEl.querySelector('.dec-list').innerHTML = groups || '<p class="empty-note">No decisions match.</p>';
}
decisionsEl.addEventListener('click', (ev) => {
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.dataset.k) {
    decFilter = t.dataset.k;
    decisionsEl.querySelectorAll('.kchip').forEach((c) => c.classList.toggle('on', c === t));
    return renderDecisions();
  }
  if (t.dataset.goto) return goTo(t.dataset.goto);
  if (t.dataset.pick) {
    const opt = BY_ID[t.dataset.pick];
    if (optionStatus(opt) !== 'locked') pick(opt.parent, opt.id);
  }
});

// ───────────────────────── endings view ─────────────────────────
const endingsEl = document.getElementById('view-endings');
function renderEndings() {
  const cards = ENDINGS.map((def) => {
    const n = BY_ID[def.id];
    const es = endingStatus(def.id);
    const label = { available: 'Reachable', locked: 'Locked', missed: 'Ruled out' }[es.status];
    return `<article class="ecard es-${es.status}">
      <header><span class="estatus">${label}</span><h3>${esc(n.title)}</h3></header>
      <p class="eroute">${esc(def.route)}</p>
      <p class="esum ${state.spoilers ? 'blurred' : ''}">${esc(n.summary)}</p>
      <ul class="reqs">${es.results.map((r) => reqItem(r)).join('')}</ul>
      <button class="link-btn" data-goto="${def.id}">Show on flowchart →</button>
    </article>`;
  });
  const sec = SECRET.reqs.map((r) => {
    const ok = r.manual ? !!state.manual[r.manual] : r.test(state);
    const body = r.manual
      ? `<label><input type="checkbox" data-manual="${r.manual}" ${ok ? 'checked' : ''}/> ${esc(r.label)}</label>`
      : nodeLink(r.node, r.label);
    return `<li class="${ok ? 'ok' : 'no'}">${body}</li>`;
  });
  const secretOk = SECRET.reqs.every((r) => (r.manual ? state.manual[r.manual] : r.test(state)));
  const available = ENDINGS.filter((d) => endingStatus(d.id).status === 'available').length;
  endingsEl.innerHTML = `
    <div class="page">
      <div class="page-head">
        <h1>Endings</h1>
        <p>You can currently reach <strong>${available} of ${ENDINGS.length}</strong> endings. Requirements update as you log quests and choices on the flowchart or checklist. Make a manual save before <em>Nocturne Op55N1</em>, the Point of No Return, and you can reload it to see every ending you have unlocked.</p>
      </div>
      <div class="egrid">${cards.join('')}
        <article class="ecard secret es-${secretOk ? 'available' : 'locked'}">
          <header><span class="estatus">${secretOk ? 'Ready' : 'Secret'}</span><h3>${esc(SECRET.title)}</h3></header>
          <p class="esum ${state.spoilers ? 'blurred' : ''}">${esc(SECRET.summary)}</p>
          <ul class="reqs">${sec.join('')}</ul>
        </article>
      </div>
    </div>`;
}
endingsEl.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-goto]');
  if (b) goTo(b.dataset.goto);
});
endingsEl.addEventListener('change', (ev) => {
  const m = ev.target.dataset.manual;
  if (m) { state.manual[m] = ev.target.checked; commit(); }
});

// ───────────────────────── checklist view ─────────────────────────
const listEl = document.getElementById('view-list');
function renderList() {
  const groups = Object.entries(ACTS).filter(([k]) => k !== 'ending').map(([k, a]) => {
    const items = quests.filter((n) => n.act === k).sort((x, y) => L.pos[x.id].x - L.pos[y.id].x || L.pos[x.id].y - L.pos[y.id].y);
    if (!items.length) return '';
    const doneCount = items.filter((n) => state.done.has(n.id)).length;
    return `<section class="lgroup" style="--c:${a.color}">
      <h2>${esc(a.label)} <span>${doneCount}/${items.length}</span></h2>
      <ul>${items.map((n) => {
        const isDone = state.done.has(n.id);
        let choice = '';
        if (n.choice) {
          choice = `<select data-choice="${n.id}" class="${state.picks[n.id] ? 'has-pick' : ''}" aria-label="${esc(n.choice.q)}">
            <option value="">${esc(n.choice.q)}</option>
            ${n.choice.options.map((oid) => {
              const opt = BY_ID[oid];
              const locked = optionStatus(opt) === 'locked';
              return `<option value="${oid}" ${state.picks[n.id] === oid ? 'selected' : ''} ${locked ? 'disabled' : ''}>${esc(opt.title)}${locked ? ' (locked)' : ''}</option>`;
            }).join('')}
          </select>`;
          const chosen = BY_ID[state.picks[n.id]];
          if (chosen && chosen.consequences) choice += `<p class="list-impl">→ ${esc(chosen.consequences.join(' '))}</p>`;
        }
        return `<li class="${isDone ? 'is-done' : ''}">
          <label class="check"><input type="checkbox" data-done="${n.id}" ${isDone ? 'checked' : ''}/><span>${esc(n.title)}</span></label>
          ${n.type === 'side' ? '<span class="pill">side</span>' : ''}${n.secret ? '<span class="pill pill-secret">secret</span>' : ''}${n.missable ? '<span class="pill pill-miss">missable</span>' : ''}
          <button class="link-btn" data-goto="${n.id}" aria-label="Show ${esc(n.title)} on flowchart">map →</button>
          ${choice}
          ${OPTIONALS[n.id] ? `<ul class="list-opts">${OPTIONALS[n.id].map((x) => `<li class="oi-${x.impact}"><label><input type="checkbox" data-opt="${x.id}" ${state.opt.has(x.id) ? 'checked' : ''}/> ${esc(x.task)}</label><small>${esc(x.effect)}</small></li>`).join('')}</ul>` : ''}
        </li>`;
      }).join('')}</ul>
    </section>`;
  });
  listEl.innerHTML = `<div class="page"><div class="page-head"><h1>Checklist</h1><p>Every quest on the map in story order. Tick what you have finished and log your decisions; the flowchart and endings follow along.</p></div><div class="lgrid">${groups.join('')}</div></div>`;
}
listEl.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.dataset.opt) {
    if (t.checked) state.opt.add(t.dataset.opt); else state.opt.delete(t.dataset.opt);
    commit();
    return;
  }
  if (t.dataset.done) toggleDone(t.dataset.done);
  if (t.dataset.choice) {
    if (t.value) pick(t.dataset.choice, t.value);
    else { delete state.picks[t.dataset.choice]; commit(); }
  }
});
listEl.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-goto]');
  if (b) goTo(b.dataset.goto);
});

// ───────────────────────── weapons view ─────────────────────────
const weaponsEl = document.getElementById('view-weapons');
let wFilter = 'all';
let wQuery = '';
let wClass = null;
function weaponStatus(w) {
  if (!w.needs) return 'open';
  if (w.needs.some((id) => state.picks[BY_ID[id].parent] === id)) return 'unlocked';
  const parents = [...new Set(w.needs.map((id) => BY_ID[id].parent))];
  if (parents.every((pid) => state.picks[pid])) return 'lost';
  return 'pending';
}
function renderWeapons() {
  const list = WEAPONS.filter((w) => {
    if (wFilter === 'choice' && !w.needs) return false;
    if (wFilter === 'missable' && !w.missable) return false;
    if (wFilter === 'pl' && !w.dlc) return false;
    if (wFilter === 'todo' && state.got.has(w.name)) return false;
    if (wClass && weaponClass(w.type) !== wClass) return false;
    if (wQuery && !(w.name + ' ' + w.quest + ' ' + w.type).toLowerCase().includes(wQuery)) return false;
    return true;
  });
  const lost = WEAPONS.filter((w) => weaponStatus(w) === 'lost').length;
  const statusLabel = { open: '', unlocked: 'Unlocked by your choice', lost: 'Locked by your choice', pending: 'Depends on a choice' };
  const cards = list.map((w) => {
    const st = weaponStatus(w);
    const tags = [];
    if (w.needs) tags.push(`<span class="wtag wtag-choice">Needs: ${w.needs.map((id) => nodeLink(id, BY_ID[id].title)).join(' or ')}</span>`);
    if (w.missable) tags.push('<span class="wtag wtag-miss">Missable</span>');
    if (w.lowe) tags.push('<span class="wtag wtag-lowe" title="Sold by Herold Lowe if missed">Lowe sells it</span>');
    if (w.dlc) tags.push('<span class="wtag wtag-pl">Phantom Liberty</span>');
    const got = state.got.has(w.name);
    return `<article class="wcard ws-${st} ${got ? 'got' : ''}">
      <header>
        <span class="wicon-wrap" title="${esc(w.type)}">${weaponIcon(weaponClass(w.type))}</span>
        <label class="wgot" title="Mark as collected"><input type="checkbox" data-got="${esc(w.name)}" ${got ? 'checked' : ''}/></label>
        <div><h3>${esc(w.name)}</h3><span class="wtype">${esc(w.type)}</span></div>
        ${statusLabel[st] ? `<span class="wstatus">${statusLabel[st]}</span>` : ''}
      </header>
      <p class="wquest">${w.node ? nodeLink(w.node, w.quest) : esc(w.quest)}</p>
      <p class="whow">${esc(w.how)}</p>
      ${tags.length ? `<div class="wtags">${tags.join('')}</div>` : ''}
    </article>`;
  });
  const quiet = [...GIG_LIST.map((g) => [g, 'gig']), ...JOB_LIST.map((j) => [j, 'side'])]
    .filter(([j, kind]) => isQuiet(j) && jobMatches(j, kind, true)).length;
  const toggle = `<button class="chip jquiet${state.allJobs ? ' on' : ''}" id="jquiet" style="--c:var(--cyan)" aria-pressed="${state.allJobs}">${state.allJobs ? 'Hide' : 'Show'} ${quiet} job${quiet === 1 ? '' : 's'} without choices</button>`;
  const filters = [['all', 'All'], ['choice', 'Depends on a choice'], ['missable', 'Missable'], ['pl', 'Phantom Liberty'], ['todo', 'Not collected']];
  weaponsEl.innerHTML = `<div class="page">
    <div class="page-head"><h1>Iconics</h1>
      <p>Every iconic weapon and piece of iconic clothing: where to find it, and which decisions unlock or forfeit it. You have collected <strong>${state.got.size} of ${WEAPONS.length}</strong>${lost ? `, and your choices have locked <strong class="bad">${lost}</strong>` : ''}. Iconics tied to a choice also show on the flowchart.</p>
      <p class="lowe">${esc(LOWE_TIP)}</p>
    </div>
    <div class="wbar">
      <input type="search" id="wsearch" placeholder="Search iconics, quests or types" value="${esc(wQuery)}" autocomplete="off" />
      <div class="chips">${filters.map(([k, l]) => `<button class="chip ${wFilter === k ? 'on' : ''}" data-wfilter="${k}" style="--c:var(--pink)">${l}</button>`).join('')}</div>
    </div>
    <div class="wclasses" role="group" aria-label="Filter by weapon type">${Object.entries(WEAPON_CLASSES).map(([k, c]) => {
      const n = WEAPONS.filter((w) => weaponClass(w.type) === k).length;
      if (!n) return '';
      return `<button class="wclass ${wClass === k ? 'on' : ''}" data-wclass="${k}" aria-pressed="${wClass === k}">${weaponIcon(k)}<span>${c.label}</span><small>${n}</small></button>`;
    }).join('')}</div>
    <div class="wgrid">${cards.join('') || '<p class="empty">No iconics match.</p>'}</div>
  </div>`;
}
weaponsEl.addEventListener('click', (ev) => {
  const wc = ev.target.closest('[data-wclass]');
  if (wc) { wClass = wClass === wc.dataset.wclass ? null : wc.dataset.wclass; renderWeapons(); return; }
  const f = ev.target.closest('[data-wfilter]');
  if (f) { wFilter = f.dataset.wfilter; renderWeapons(); return; }
  const b = ev.target.closest('[data-goto]');
  if (b) goTo(b.dataset.goto);
});
weaponsEl.addEventListener('change', (ev) => {
  const n = ev.target.dataset.got;
  if (n === undefined) return;
  if (ev.target.checked) state.got.add(n); else state.got.delete(n);
  commit();
});
weaponsEl.addEventListener('input', (ev) => {
  if (ev.target.id !== 'wsearch') return;
  wQuery = ev.target.value.trim().toLowerCase();
  const pos = ev.target.selectionStart;
  renderWeapons();
  const inp = document.getElementById('wsearch');
  inp.focus();
  inp.setSelectionRange(pos, pos);
});

// ───────────────────────── gigs & side jobs view ─────────────────────────
const jobsEl = document.getElementById('view-jobs');
let jFilter = 'all';
let jQuery = '';
const JOB_FLAGS = { c: ['Choice', 'jtag-choice'], m: ['Missable', 'jtag-miss'], s: ['Secret', 'jtag-secret'], pl: ['Phantom Liberty', 'jtag-pl'], rogue: ['From Rogue', 'jtag-rogue'] };
// Jobs without a choice don't change the story, so they stay hidden until you ask for them.
const isQuiet = (j) => !j.flags.has('c');
function jobMatches(j, kind, ignoreQuiet = false) {
  if (!ignoreQuiet && !state.allJobs && isQuiet(j)) return false;
  if (jFilter === 'gigs' && kind !== 'gig') return false;
  if (jFilter === 'side' && kind !== 'side') return false;
  if (['c', 'm', 's', 'pl'].includes(jFilter) && !j.flags.has(jFilter)) return false;
  if (jFilter === 'todo' && state.jobs.has(j.id)) return false;
  if (jQuery && !Object.values(j).filter((v) => typeof v === 'string').join(' ').toLowerCase().includes(jQuery)) return false;
  return true;
}
function jobRow(j, { tier, where, text, tip }) {
  const done = state.jobs.has(j.id);
  const tags = [...j.flags].filter((f) => JOB_FLAGS[f] && !(f === 'pl' && j.fixer === 'dogtown')).map((f) => `<span class="jtag ${JOB_FLAGS[f][1]}">${JOB_FLAGS[f][0]}</span>`).join('');
  return `<li class="jrow${done ? ' done' : ''}">
    <label class="jcheck" title="Mark as done"><input type="checkbox" data-job="${esc(j.id)}" ${done ? 'checked' : ''} aria-label="${esc(j.title)} done" /></label>
    <div class="jmain">
      <div class="jtitle">${tier ? `<span class="jtier" title="Tier ${tier}">T${tier}</span>` : ''}<strong>${esc(j.title)}</strong>${tags}</div>
      <div class="jwhere">${esc(where)}</div>
      <p>${esc(text)}</p>
      ${tip ? `<p class="jtip">${esc(tip)}</p>` : ''}
    </div>
  </li>`;
}
function renderJobs() {
  const gigTotal = GIG_LIST.length;
  const gigDone = GIG_LIST.filter((g) => state.jobs.has(g.id)).length;
  const jobDone = JOB_LIST.filter((g) => state.jobs.has(g.id)).length;
  const sections = [];
  for (const f of FIXERS) {
    const gigs = GIG_LIST.filter((g) => g.fixer === f.id);
    const shown = gigs.filter((g) => jobMatches(g, 'gig'));
    if (!shown.length) continue;
    const n = gigs.filter((g) => state.jobs.has(g.id)).length;
    sections.push(`<section class="jgroup${f.dlc ? ' jgroup-pl' : ''}">
      <header><h2>${esc(f.district)}</h2><span class="jfixer">${esc(f.fixer)}</span><span class="jcount">${n}/${gigs.length}</span></header>
      <ul>${shown.map((g) => jobRow(g, { tier: g.tier, where: g.sub, text: g.task, tip: g.tip })).join('')}</ul>
      ${f.reward ? `<p class="jreward${n === gigs.length ? ' ready' : ''}"><strong>${esc(f.reward.title)}</strong> ${esc(f.reward.note)}</p>` : ''}
    </section>`);
  }
  for (const g of SIDE_GROUPS) {
    const shown = JOB_LIST.filter((j) => j.group === g.title && jobMatches(j, 'side'));
    if (!shown.length) continue;
    const all = JOB_LIST.filter((j) => j.group === g.title);
    sections.push(`<section class="jgroup jgroup-side${g.dlc ? ' jgroup-pl' : ''}">
      <header><h2>${esc(g.title)}</h2><span class="jfixer">Side and minor jobs</span><span class="jcount">${all.filter((j) => state.jobs.has(j.id)).length}/${all.length}</span></header>
      <ul>${shown.map((j) => jobRow(j, { where: [j.giver, j.where].filter(Boolean).join(' · '), text: j.note })).join('')}</ul>
    </section>`);
  }
  const quiet = [...GIG_LIST.map((g) => [g, 'gig']), ...JOB_LIST.map((j) => [j, 'side'])]
    .filter(([j, kind]) => isQuiet(j) && jobMatches(j, kind, true)).length;
  const toggle = `<button class="chip jquiet${state.allJobs ? ' on' : ''}" id="jquiet" style="--c:var(--cyan)" aria-pressed="${state.allJobs}">${state.allJobs ? 'Hide' : 'Show'} ${quiet} job${quiet === 1 ? '' : 's'} without choices</button>`;
  const filters = [['all', 'All'], ['gigs', 'Gigs'], ['side', 'Side jobs'], ['c', 'Has a choice'], ['m', 'Missable'], ['s', 'Secret'], ['pl', 'Phantom Liberty'], ['todo', 'Not done']];
  jobsEl.innerHTML = `<div class="page">
    <div class="page-head"><h1>Gigs &amp; side jobs</h1>
      <p>Every fixer gig by district, plus the side and minor jobs that aren't on the flowchart. Jobs with no choice to make don't change the story, so they are hidden until you show them. You have done <strong>${gigDone} of ${gigTotal}</strong> gigs and <strong>${jobDone} of ${JOB_LIST.length}</strong> other jobs. Fixers send the next tier once you finish the current one, and finishing a whole district earns a reward.</p>
    </div>
    <div class="wbar">
      <input type="search" id="jsearch" placeholder="Search gigs, jobs, fixers or districts" value="${esc(jQuery)}" autocomplete="off" />
      <div class="chips">${filters.map(([k, l]) => `<button class="chip ${jFilter === k ? 'on' : ''}" data-jfilter="${k}" style="--c:var(--pink)" aria-pressed="${jFilter === k}">${l}</button>`).join('')}</div>
      ${quiet ? toggle : ''}
    </div>
    <div class="jgrid">${sections.join('') || `<p class="empty-note">No jobs match${quiet && !state.allJobs ? `. ${quiet} job${quiet === 1 ? '' : 's'} without choices ${quiet === 1 ? 'is' : 'are'} hidden` : ''}.</p>`}</div>
  </div>`;
}
jobsEl.addEventListener('click', (ev) => {
  const f = ev.target.closest('[data-jfilter]');
  if (f) { jFilter = f.dataset.jfilter; renderJobs(); return; }
  if (ev.target.closest('#jquiet')) {
    state.allJobs = !state.allJobs;
    save();
    renderJobs();
    document.getElementById('jquiet')?.focus();
  }
});
jobsEl.addEventListener('change', (ev) => {
  const id = ev.target.dataset.job;
  if (id === undefined) return;
  if (ev.target.checked) state.jobs.add(id); else state.jobs.delete(id);
  save();
  renderJobs();
});
jobsEl.addEventListener('input', (ev) => {
  if (ev.target.id !== 'jsearch') return;
  jQuery = ev.target.value.trim().toLowerCase();
  const pos = ev.target.selectionStart;
  renderJobs();
  const inp = document.getElementById('jsearch');
  inp.focus();
  inp.setSelectionRange(pos, pos);
});

// ───────────────────────── meter, tabs, keys ─────────────────────────
function renderMeter() {
  const total = quests.length;
  const pct = Math.round((quests.filter((n) => state.done.has(n.id)).length / total) * 100);
  document.getElementById('meter-text').textContent = `${pct}%`;
  document.getElementById('meter-fill').style.width = `${pct}%`;
}

function showView(name) {
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on);
    if (on && t.scrollIntoView) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

document.addEventListener('keydown', (ev) => {
  if (ev.target.matches('input, select, textarea')) return;
  if (ev.key === '/') { ev.preventDefault(); showView('map'); searchEl.focus(); }
  else if (ev.key === 'f' || ev.key === 'F') { if (document.getElementById('view-map').classList.contains('active')) fit(true); }
  else if (ev.key === 'Escape') select(null);
});

document.getElementById('reset').addEventListener('click', () => {
  if (!confirm('Clear all your logged quests and choices?')) return;
  state.done.clear();
  state.picks = {};
  state.manual = {};
  state.got.clear();
  state.opt.clear();
  state.jobs.clear();
  commit();
});

window.addEventListener('resize', () => applyView());

// ───────────────────────── boot ─────────────────────────
buildMap();
commit();
const ALIASES = { iconics: 'weapons', gigs: 'jobs' };
const initial = ALIASES[location.hash.slice(1)] || location.hash.slice(1);
const VIEWS = ['map', 'decisions', 'endings', 'weapons', 'jobs', 'list', 'guide'];
showView(VIEWS.includes(initial) ? initial : 'map');
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VIEWS.includes(h)) showView(h); });
requestAnimationFrame(() => fit());
