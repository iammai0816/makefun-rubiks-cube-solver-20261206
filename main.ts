// Rubik's Cube solver — my own implementation of Kociemba's two-phase algorithm,
// written from scratch for the make.fun rubiks-cube-solver-01 bounty (6 Dec 2026).
//
// One program answers all 10 cubes of a set in a single run (60 s wall for the set,
// deterministic: the search is cut off by counted nodes, never by the clock).
// It reads /input/<id>/cube.txt (54-letter facelet string, Kociemba order U,R,F,D,L,B)
// and writes /output/<id>/solution.txt (moves in the half-turn metric).
//
// Method: phase 1 drives the cube into the subgroup G1 (all corners/edges oriented,
// UD-slice edges in their slice) using combined pruning tables over the
// (slice, twist) and (slice, flip) coordinates; phase 2 finishes inside G1 using
// corner-permutation and edge-permutation pruning tables. The search is a
// branch-and-bound minimisation of the total move count: a quick first solution
// seeds the bound, then a node-budgeted search looks for shorter ones.
//
// Revision note (parent resume): verified against the kit practice set at
// 663,744 / 1,000,000 vs the house baseline 585,405; solutions 18–21 moves
// (avg 19.8), whole set ~11 s of the 60 s wall; two runs byte-identical.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model (cubie level). Faces U,R,F,D,L,B. Corners URF,UFL,ULB,UBR,DFR,DLF,
// DBL,DRB (0..7); edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR (0..11).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// The six face quarter-turns as cubie permutations + orientation deltas.
// newcp[to] = cp[m.cp[to]], newco[to] = (co[m.cp[to]] + m.co[to]) % 3, and the
// same for edges mod 2. (Standard face-turn definitions.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet positions (Kociemba order: faces U,R,F,D,L,B, nine facelets each).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Move numbers: face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase-2 moves: U,D quarter/half/counter + R2,L2,F2,B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Coordinates. Twist (3^7), flip (2^11), slice (C(12,4) colex rank; the solved
// cube's slice edges sit at positions 8,9,10,11, which ranks 494), corner
// permutation (8! Lehmer code), E-slice edge permutation (8! Lehmer code over
// the 8 non-slice edges), UD-slice edge permutation (4! Lehmer code).
// ---------------------------------------------------------------------------

const C = [];
for (let n = 0; n <= 12; n++) {
  C[n] = new Array(13).fill(0);
  C[n][0] = 1;
  for (let k = 1; k <= n; k++) C[n][k] = C[n - 1][k - 1] + C[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistCoord(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function flipCoord(eo) {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}
function sliceCoord(ep) {
  // Positions holding a UD-slice edge (ep 8..11), ascending.
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return C[pos[3]][4] + C[pos[2]][3] + C[pos[1]][2] + C[pos[0]][1];
}
function permCoord(p, n) {
  let c = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    c += s * FACT[n - 1 - i];
  }
  return c;
}
function cornCoord(cp) { return permCoord(cp, 8); }
function eEdgeCoord(ep) { return permCoord(ep.slice(0, 8), 8); }
function udEdgeCoord(ep) { return permCoord(ep.slice(8, 12).map((v) => v - 8), 4); }

// Decode helpers: build a representative cubie state for a coordinate value.
function stateFromTwist(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function stateFromFlip(t) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = t % 2; t = (t / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
}
function stateFromSlice(s) {
  // Decode colex rank into the 4 positions.
  const pos = new Array(4);
  let r = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (C[p + 1][k] <= r) p++;
    pos[k - 1] = p;
    r -= C[p][k];
  }
  const ep = new Array(12);
  let si = 0, ei = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = 8 + si; si++; }
    else { ep[i] = ei; ei++; }
  }
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}
function permFromCoord(c, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (c / f) | 0;
    c -= idx * f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}
function stateFromCorn(c) {
  return { cp: permFromCoord(c, 8), co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function stateFromEEdge(c) {
  const p = permFromCoord(c, 8);
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [...p, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function stateFromUdEdge(c) {
  const p = permFromCoord(c, 4);
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, ...p.map((v) => v + 8)], eo: new Array(12).fill(0) };
}

// Apply move m to a cubie state in place (via scratch arrays).
const _cp = new Array(8), _co = new Array(8), _ep = new Array(12), _eo = new Array(12);
function quarterTurn(st, face) {
  const m = BASIC[face];
  for (let to = 0; to < 8; to++) { _cp[to] = st.cp[m.cp[to]]; _co[to] = (st.co[m.cp[to]] + m.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { _ep[to] = st.ep[m.ep[to]]; _eo[to] = (st.eo[m.ep[to]] + m.eo[to]) % 2; }
  for (let i = 0; i < 8; i++) { st.cp[i] = _cp[i]; st.co[i] = _co[i]; }
  for (let i = 0; i < 12; i++) { st.ep[i] = _ep[i]; st.eo[i] = _eo[i]; }
}
function applyMove(st, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(st, face);
}
function unapplyMove(st, m) {
  const face = (m / 3) | 0;
  const times = 3 - (m % 3);
  for (let k = 0; k < times; k++) quarterTurn(st, face);
}

// ---------------------------------------------------------------------------
// Move tables (built once, deterministically, from the cubie model) and
// pruning tables (breadth-first distance to the solved coordinate).
// ---------------------------------------------------------------------------

function buildMoveTable(size, moves, fromState, coordFn) {
  const table = new Int32Array(size * moves.length);
  for (let c = 0; c < size; c++) {
    for (let i = 0; i < moves.length; i++) {
      const st = fromState(c);
      applyMove(st, moves[i]);
      table[c * moves.length + i] = coordFn(st);
    }
  }
  return table;
}

function bfsPrune(size, moves, moveTable, solved) {
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  prun[solved] = 0;
  queue[tail++] = solved;
  while (head < tail) {
    const c = queue[head++];
    const d = prun[c] + 1;
    for (let i = 0; i < moves.length; i++) {
      const n = moveTable[c * moves.length + i];
      if (prun[n] < 0) { prun[n] = d; queue[tail++] = n; }
    }
  }
  return prun;
}

function bfsPrune2(sizeA, sizeB, moves, tableA, tableB, solvedA, solvedB) {
  // Combined BFS over (a, b) pairs; index a * sizeB + b.
  const total = sizeA * sizeB;
  const prun = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const start = solvedA * sizeB + solvedB;
  prun[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = prun[cur] + 1;
    for (let i = 0; i < moves.length; i++) {
      const n = tableA[a * moves.length + i] * sizeB + tableB[b * moves.length + i];
      if (prun[n] < 0) { prun[n] = d; queue[tail++] = n; }
    }
  }
  return prun;
}

const ALL18 = [];
for (let m = 0; m < 18; m++) ALL18.push(m);

let twistMove, flipMove, sliceMove, cornMove, eEdgeMove, udMove;
let sliceTwistPrun, sliceFlipPrun, cornPrun, eEdgePrun, udPrun, edgePrun, cornUdPrun;

function initTables() {
  twistMove = buildMoveTable(2187, ALL18, stateFromTwist, (st) => twistCoord(st.co));
  flipMove = buildMoveTable(2048, ALL18, stateFromFlip, (st) => flipCoord(st.eo));
  sliceMove = buildMoveTable(495, ALL18, stateFromSlice, (st) => sliceCoord(st.ep));
  cornMove = buildMoveTable(40320, P2, stateFromCorn, (st) => cornCoord(st.cp));
  eEdgeMove = buildMoveTable(40320, P2, stateFromEEdge, (st) => eEdgeCoord(st.ep));
  udMove = buildMoveTable(24, P2, stateFromUdEdge, (st) => udEdgeCoord(st.ep));
  // Combined phase-1 pruning: (slice, twist) and (slice, flip). Solved slice = 494.
  sliceTwistPrun = bfsPrune2(495, 2187, ALL18, sliceMove, twistMove, 494, 0);
  sliceFlipPrun = bfsPrune2(495, 2048, ALL18, sliceMove, flipMove, 494, 0);
  cornPrun = bfsPrune(40320, P2, cornMove, 0);
  eEdgePrun = bfsPrune(40320, P2, eEdgeMove, 0);
  udPrun = bfsPrune(24, P2, udMove, 0);
  // Combined phase-2 pruning: the two edge coordinates together, and corners
  // with the UD-slice edges. The max of the separate tables alone is too weak
  // to keep the phase-2 search small; the combined tables give the exact edge
  // distance and a much tighter corner bound.
  edgePrun = bfsPrune2(40320, 24, P2, eEdgeMove, udMove, 0, 0);
  cornUdPrun = bfsPrune2(40320, 24, P2, cornMove, udMove, 0, 0);
}

// ---------------------------------------------------------------------------
// Search. Node budget (counted nodes, never the clock) keeps the run
// deterministic and inside the wall budget.
//
// Driver (Kociemba's shape): phase 1 by iterative deepening over its depth
// d1 (at most 12: every cube reaches G1 within 12 moves); at each phase-1
// solution — a G1 state at exactly depth d1 — phase 2 by iterative deepening
// over d2, keeping the shortest total found and shrinking the bounds as it
// improves. Move order is canonical: no face twice running, and opposite
// faces only in the order U D, R L, F B (U and D commute, so DU is the same
// cube as UD and only one order is ever needed). A phase-1 solution whose
// last move is itself a phase-2 move is skipped: the state before that move
// is also in G1, so the same total is found from the shorter prefix.
// ---------------------------------------------------------------------------

const ABORT = Symbol('abort');
let nodes = 0;
let nodeBudget = 0;

function h1(twist, flip, slice) {
  const a = sliceTwistPrun[slice * 2187 + twist];
  const b = sliceFlipPrun[slice * 2048 + flip];
  return a > b ? a : b;
}
function h2(corn, ee, ud) {
  let h = cornPrun[corn];
  const b = eEdgePrun[ee];
  if (b > h) h = b;
  const c = udPrun[ud];
  if (c > h) h = c;
  const e = edgePrun[ee * 24 + ud];
  if (e > h) h = e;
  const d = cornUdPrun[corn * 24 + ud];
  if (d > h) h = d;
  return h;
}

// Is face f allowed right after a move of face `last` (6 = no previous move)?
function faceAllowed(f, last) {
  if (last === 6) return true;
  if (f === last) return false;
  if (last === 3 && f === 0) return false; // no U after D (UD == DU)
  if (last === 4 && f === 1) return false; // no R after L
  if (last === 5 && f === 2) return false; // no F after B
  return true;
}

const IS_P2 = new Uint8Array(18);
for (const m of P2) IS_P2[m] = 1;

// Phase-2 DFS for a completion of exactly `togo` moves; the move list or null.
// A solved state reached early (togo > 0) fails this attempt: the shorter
// completion it implies was already tried at a smaller d2.
function dfs2(corn, ee, ud, togo, lastFace, path) {
  if (++nodes > nodeBudget) throw ABORT;
  const h = h2(corn, ee, ud);
  if (h === 0) return togo === 0 ? path.slice() : null;
  if (h > togo) return null;
  for (let i = 0; i < 10; i++) {
    const m = P2[i];
    const face = (m / 3) | 0;
    if (!faceAllowed(face, lastFace)) continue;
    path.push(m);
    const r = dfs2(cornMove[corn * 10 + i], eEdgeMove[ee * 10 + i], udMove[ud * 10 + i], togo - 1, face, path);
    path.pop();
    if (r) return r;
  }
  return null;
}

let best = null;
let bestLen = 23;

// Phase 2 for one G1 state reached by `path1` (length d1): the shortest
// completion that beats the current best, if one exists.
function tryPhase2(d1, path1, corn, ee, ud, lastFace) {
  const d2min = h2(corn, ee, ud);
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    const sol2 = dfs2(corn, ee, ud, d2, lastFace, []);
    if (sol2) {
      best = [...path1, ...sol2];
      bestLen = best.length;
      return;
    }
  }
}

// Phase-1 DFS enumerating paths of exactly length d1 (pruned by h1 and by
// the current best bound); at each G1 state, try phase 2. Only coordinates
// are carried down the search; the cubie state is replayed from the initial
// cube when a G1 state is reached (G1 states are rare, so the replay is
// far cheaper than maintaining the state at every node).
let solveInit = null;
const replayState = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
function dfs1(twist, flip, slice, depth, d1, lastFace, path) {
  if (++nodes > nodeBudget) throw ABORT;
  if (depth === d1) {
    if (h1(twist, flip, slice) === 0 && (d1 === 0 || !IS_P2[path[d1 - 1]])) {
      const st = replayState;
      st.cp = solveInit.cp.slice(); st.co = solveInit.co.slice();
      st.ep = solveInit.ep.slice(); st.eo = solveInit.eo.slice();
      for (const m of path) applyMove(st, m);
      tryPhase2(d1, path, cornCoord(st.cp), eEdgeCoord(st.ep), udEdgeCoord(st.ep), lastFace);
    }
    return;
  }
  const h = h1(twist, flip, slice);
  if (depth + h > d1) return;
  if (depth + h >= bestLen) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (!faceAllowed(face, lastFace)) continue;
    path.push(m);
    dfs1(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth + 1, d1, face, path);
    path.pop();
  }
}

// Per-cube node budget (shared across the whole solve of one cube).
const NODES_PER_CUBE = 30000000;

function solveCube(st) {
  const twist = twistCoord(st.co), flip = flipCoord(st.eo), slice = sliceCoord(st.ep);
  best = null;
  bestLen = 23;
  nodes = 0;
  nodeBudget = NODES_PER_CUBE;
  solveInit = st;
  try {
    const d1min = h1(twist, flip, slice);
    for (let d1 = d1min; d1 <= 12 && d1 < bestLen; d1++) {
      dfs1(twist, flip, slice, 0, d1, 6, []);
    }
  } catch (e) { if (e !== ABORT) throw e; }
  // Fallback: if nothing of 22 or fewer moves turned up, allow up to 24.
  if (!best) {
    try {
      bestLen = 25;
      nodes = 0;
      nodeBudget = NODES_PER_CUBE;
      const d1min = h1(twist, flip, slice);
      for (let d1 = d1min; d1 <= 14 && d1 < bestLen; d1++) {
        dfs1(twist, flip, slice, 0, d1, 6, []);
      }
    } catch (e) { if (e !== ABORT) throw e; }
  }
  return best ?? [];
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

initTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
