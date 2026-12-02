// Lucy Nonogram Solver — exact DP line solving + propagation + placement branching.
//
// A nonogram line is solved exactly: for every cell the solver decides, from the
// clue alone and the cells already known, whether the cell can be filled in some
// placement of the clue and whether it can be empty in some placement.  Two
// dynamic-programming tables drive that decision.  F[i][j] says the first j
// blocks fit inside the first i cells; B[i][j] says blocks j.. fit inside the
// cells from i on.  Both tables are built in O(n * k) with prefix sums, so a
// line of 70 cells with 20 blocks costs a few thousand elementary steps.
//
// Propagation runs that exact line solver on every dirty row and column until
// nothing changes.  When propagation stalls on an unsolved puzzle the search
// branches on whole line placements: it counts, for every unfinished line, how
// many placements of its clue are still consistent with the known cells (the
// count is capped, so the count itself stays cheap), picks the line with the
// fewest placements, and tries each placement in turn, propagating after every
// try.  When no line has few placements it falls back to branching on one
// unknown cell, filled first.  The search is chronological backtracking over
// copies of the grid.
//
// Determinism is by construction: the branch order is fixed, placements are
// enumerated leftmost first, and the search is bounded by a count of work
// units, never by the wall clock.  Two runs on the same set therefore print
// byte-identical answers.  A puzzle whose budget runs out is answered with
// the best grid found so far (unknown cells written empty), which is always
// in the required format, so the run still answers every instance.
//
// Usage: node /bot/main.ts  (reads /input, writes /output; the MAKEFUN_INPUT_DIR
// and MAKEFUN_OUTPUT_DIR environment variables override both, as the kit's
// starter does, for local runs).

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// A work unit is one propagation pass over a copied grid inside the search.
// The search budget is deliberately small: exact propagation already
// finishes the puzzles it can finish in a handful of units, and the
// remaining random puzzles do not yield to blind cell branching, so a
// large budget would only burn the wall.  Budgets are tiered by size so
// the whole set stays far inside the 60-second wall even on a slower
// machine.  Work-count budgets (never the clock) keep runs deterministic.
function unitsForPuzzle(cells: number): number {
  if (cells <= 900) return 3000;
  if (cells <= 2500) return 60;
  return 30;
}
const GLOBAL_UNITS = 300;
const PLACEMENT_CAP = 96;
const PLACEMENT_BRANCH_MAX = 48;

let globalUnitsLeft = GLOBAL_UNITS;

type Clue = number[];

interface Puzzle {
  width: number;
  height: number;
  rows: Clue[];
  cols: Clue[];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (line: string): Clue => {
    const t = line.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  const rows: Clue[] = [];
  const cols: Clue[] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]!));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]!));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver
// ---------------------------------------------------------------------------

// Solves one line exactly. `cells` holds UNKNOWN/FILLED/EMPTY per position.
// Returns 0 when the line is consistent (applying every forced deduction
// into `cells`, and pushing the changed positions into `changed`), 1 on a
// contradiction (some cell can be neither filled nor empty, or no placement
// of the clue fits at all).
function solveLine(cells: Int8Array, clue: Clue, changed: number[]): number {
  const n = cells.length;
  const k = clue.length;
  const stride = k + 1;

  // Prefix sums: ne[i] counts cells[0..i) that may be filled,
  // nf[i] counts cells[0..i) that may be empty.
  const ne = new Int32Array(n + 1);
  const nf = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    ne[i + 1] = ne[i] + (cells[i] !== EMPTY ? 1 : 0);
    nf[i + 1] = nf[i] + (cells[i] !== FILLED ? 1 : 0);
  }
  const rangeFillable = (a: number, b: number): boolean => ne[b] - ne[a] === b - a;
  const rangeEmptyable = (a: number, b: number): boolean => nf[b] - nf[a] === b - a;

  // F[i][j]: the first j blocks fit inside cells[0..i).
  const F = new Uint8Array((n + 1) * stride);
  F[0] = 1;
  for (let i = 1; i <= n; i++) F[i * stride] = cells[i - 1] !== FILLED && F[(i - 1) * stride] ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const b = clue[j - 1]!;
    for (let i = 1; i <= n; i++) {
      let v = 0;
      if (cells[i - 1] !== FILLED && F[(i - 1) * stride + j]) {
        v = 1; // block j-1 ends before i; cell i-1 stays empty
      } else {
        const s = i - b;
        if (s >= 0 && rangeFillable(s, i)) {
          // block j-1 occupies [s, i); the cell before it must stay empty
          if (s === 0 ? F[j - 1] === 1 : cells[s - 1] !== FILLED && F[(s - 1) * stride + j - 1]) v = 1;
        }
      }
      F[i * stride + j] = v;
    }
  }
  if (!F[n * stride + k]) return 1;

  // B[i][j]: blocks j..k-1 fit inside cells[i..n).
  const B = new Uint8Array((n + 1) * stride);
  B[n * stride + k] = 1;
  for (let i = n - 1; i >= 0; i--) B[i * stride + k] = cells[i] !== FILLED && B[(i + 1) * stride + k] ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const b = clue[j]!;
    for (let i = n - 1; i >= 0; i--) {
      let v = 0;
      if (cells[i] !== FILLED && B[(i + 1) * stride + j]) {
        v = 1; // cell i stays empty; blocks j.. fit from i+1 on
      } else {
        const e = i + b;
        if (e <= n && rangeFillable(i, e)) {
          // block j occupies [i, e); the cell after it must stay empty
          if (e === n ? B[n * stride + j + 1] === 1 : cells[e] !== FILLED && B[(e + 1) * stride + j + 1]) v = 1;
        }
      }
      B[i * stride + j] = v;
    }
  }

  // Which cells can be filled: mark every cell covered by some block of
  // some placement that is consistent on both sides.
  const fillable = new Uint8Array(n);
  const diff = new Int16Array(n + 1);
  for (let j = 0; j < k; j++) {
    const b = clue[j]!;
    for (let s = 0; s + b <= n; s++) {
      if (!rangeFillable(s, s + b)) continue;
      const prefixOk = s === 0 ? F[j] === 1 : cells[s - 1] !== FILLED && F[(s - 1) * stride + j];
      if (!prefixOk) continue;
      const e = s + b;
      const suffixOk = e === n ? B[n * stride + j + 1] === 1 : cells[e] !== FILLED && B[(e + 1) * stride + j + 1];
      if (!suffixOk) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    if (run > 0) fillable[p] = 1;
  }

  // Which cells can be empty, and the forced deductions.
  for (let p = 0; p < n; p++) {
    if (cells[p] !== UNKNOWN) continue;
    let emptyable = 0;
    if (cells[p] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (F[p * stride + j] && B[(p + 1) * stride + j]) {
          emptyable = 1;
          break;
        }
      }
    }
    if (!fillable[p] && !emptyable) return 1;
    if (fillable[p] && !emptyable) {
      cells[p] = FILLED;
      changed.push(p);
    } else if (!fillable[p] && emptyable) {
      cells[p] = EMPTY;
      changed.push(p);
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Propagation
// ---------------------------------------------------------------------------

// Propagates exact line solving over the whole grid until a fixed point.
// Returns 'solved' | 'stuck' | 'contradiction'.  `rowOf`/`colOf` scratch
// buffers hold the copied line; `lineChanged` collects a line's deductions.
function propagate(
  grid: Int8Array,
  puzzle: Puzzle,
  rowBuf: Int8Array,
  colBuf: Int8Array,
  lineChanged: number[],
): 'solved' | 'stuck' | 'contradiction' {
  const { width, height } = puzzle;
  const rowDirty = new Uint8Array(height).fill(1);
  const colDirty = new Uint8Array(width).fill(1);
  const rowQueue: number[] = [];
  const colQueue: number[] = [];
  for (let y = 0; y < height; y++) rowQueue.push(y);
  for (let x = 0; x < width; x++) colQueue.push(x);

  const applyRow = (y: number): number => {
    for (let x = 0; x < width; x++) rowBuf[x] = grid[y * width + x];
    lineChanged.length = 0;
    const bad = solveLine(rowBuf, puzzle.rows[y]!, lineChanged);
    if (bad) return 1;
    for (const x of lineChanged) {
      grid[y * width + x] = rowBuf[x];
      if (!colDirty[x]) {
        colDirty[x] = 1;
        colQueue.push(x);
      }
    }
    return 0;
  };
  const applyCol = (x: number): number => {
    for (let y = 0; y < height; y++) colBuf[y] = grid[y * width + x];
    lineChanged.length = 0;
    const bad = solveLine(colBuf, puzzle.cols[x]!, lineChanged);
    if (bad) return 1;
    for (const y of lineChanged) {
      grid[y * width + x] = colBuf[y];
      if (!rowDirty[y]) {
        rowDirty[y] = 1;
        rowQueue.push(y);
      }
    }
    return 0;
  };

  while (rowQueue.length > 0 || colQueue.length > 0) {
    while (rowQueue.length > 0) {
      const y = rowQueue.pop()!;
      rowDirty[y] = 0;
      if (applyRow(y)) return 'contradiction';
    }
    while (colQueue.length > 0) {
      const x = colQueue.pop()!;
      colDirty[x] = 0;
      if (applyCol(x)) return 'contradiction';
    }
  }

  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return 'solved';
}

// ---------------------------------------------------------------------------
// Placement counting / enumeration (for branching)
// ---------------------------------------------------------------------------

// Counts placements of `clue` consistent with `cells`, stopping at `cap`.
function countPlacements(
  cells: Int8Array,
  clue: Clue,
  cap: number,
  collect: number[] | null = null,
): number {
  const n = cells.length;
  const k = clue.length;
  const ne = new Int32Array(n + 1);
  const nf = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    ne[i + 1] = ne[i] + (cells[i] !== EMPTY ? 1 : 0);
    nf[i + 1] = nf[i] + (cells[i] !== FILLED ? 1 : 0);
  }
  const rangeFillable = (a: number, b: number): boolean => ne[b] - ne[a] === b - a;
  const rangeEmptyable = (a: number, b: number): boolean => nf[b] - nf[a] === b - a;
  // suffixMin[j]: cells needed from block j on (blocks + one separator each).
  const suffixMin = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j]! + 1;
  let count = 0;
  const starts: number[] = new Array(k).fill(0);

  const rec = (j: number, pos: number): void => {
    if (count >= cap) return;
    // The separator before this block (cell pos-1) must stay empty.
    if (pos > 0 && cells[pos - 1] === FILLED) return;
    if (j === k) {
      if (rangeEmptyable(pos, n)) {
        count++;
        if (collect) for (let t = 0; t < k; t++) collect[t] = starts[t];
      }
      return;
    }
    const b = clue[j]!;
    const maxS = n - suffixMin[j] + 1;
    for (let s = pos; s <= maxS; s++) {
      if (count >= cap) return;
      if (!rangeEmptyable(pos, s)) break; // a filled cell blocks every later start
      if (!rangeFillable(s, s + b)) continue;
      starts[j] = s;
      rec(j + 1, s + b + 1);
    }
  };
  rec(0, 0);
  return count;
}

// Enumerates every placement (up to `cap`) as a full line state.
function enumeratePlacements(cells: Int8Array, clue: Clue, cap: number): Int8Array[] {
  const n = cells.length;
  const k = clue.length;
  const ne = new Int32Array(n + 1);
  const nf = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    ne[i + 1] = ne[i] + (cells[i] !== EMPTY ? 1 : 0);
    nf[i + 1] = nf[i] + (cells[i] !== FILLED ? 1 : 0);
  }
  const rangeFillable = (a: number, b: number): boolean => ne[b] - ne[a] === b - a;
  const rangeEmptyable = (a: number, b: number): boolean => nf[b] - nf[a] === b - a;
  const suffixMin = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j]! + 1;
  const out: Int8Array[] = [];
  const starts: number[] = new Array(k).fill(0);

  const rec = (j: number, pos: number): void => {
    if (out.length >= cap) return;
    // The separator before this block (cell pos-1) must stay empty.
    if (pos > 0 && cells[pos - 1] === FILLED) return;
    if (j === k) {
      if (!rangeEmptyable(pos, n)) return;
      const line = new Int8Array(n).fill(EMPTY);
      for (let t = 0; t < k; t++) {
        const s = starts[t];
        for (let p = s; p < s + clue[t]!; p++) line[p] = FILLED;
      }
      out.push(line);
      return;
    }
    if (pos > 0 && cells[pos - 1] === FILLED) return;
    const b = clue[j]!;
    const maxS = n - suffixMin[j] + 1;
    for (let s = pos; s <= maxS; s++) {
      if (out.length >= cap) return;
      if (!rangeEmptyable(pos, s)) break;
      if (!rangeFillable(s, s + b)) continue;
      starts[j] = s;
      rec(j + 1, s + b + 1);
    }
  };
  rec(0, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

interface SearchState {
  unitsLeft: number;
  rowBuf: Int8Array;
  colBuf: Int8Array;
  lineChanged: number[];
  tmpLine: Int8Array;
}

function gridSolved(grid: Int8Array): boolean {
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
  return true;
}

// Depth-first search over copies of the grid. Returns the solved grid, or
// null when the budget ran out or the puzzle has no solution under the
// current branch (the caller then tries the next branch or gives up).
function search(grid: Int8Array, puzzle: Puzzle, st: SearchState): Int8Array | null {
  if (st.unitsLeft <= 0 || globalUnitsLeft <= 0) return null;
  st.unitsLeft--;
  globalUnitsLeft--;
  const status = propagate(grid, puzzle, st.rowBuf, st.colBuf, st.lineChanged);
  if (status === 'contradiction') return null;
  if (status === 'solved') return grid;

  const { width, height } = puzzle;

  // Pick the unfinished line with the fewest consistent placements.
  let bestCount = PLACEMENT_CAP + 1;
  let bestIsRow = true;
  let bestIndex = -1;
  let bestUnknowns = Infinity;
  let fallbackIsRow = true;
  let fallbackIndex = -1;

  for (let y = 0; y < height; y++) {
    let unknowns = 0;
    for (let x = 0; x < width; x++) if (grid[y * width + x] === UNKNOWN) unknowns++;
    if (unknowns === 0) continue;
    if (unknowns < bestUnknowns) {
      bestUnknowns = unknowns;
      fallbackIsRow = true;
      fallbackIndex = y;
    }
    for (let x = 0; x < width; x++) st.tmpLine[x] = grid[y * width + x];
    const c = countPlacements(st.tmpLine.subarray(0, width), puzzle.rows[y]!, PLACEMENT_CAP);
    if (c > 1 && c < bestCount) {
      bestCount = c;
      bestIsRow = true;
      bestIndex = y;
      if (c === 2) break;
    }
  }
  if (bestCount > 2) {
    for (let x = 0; x < width; x++) {
      let unknowns = 0;
      for (let y = 0; y < height; y++) if (grid[y * width + x] === UNKNOWN) unknowns++;
      if (unknowns === 0) continue;
      if (unknowns < bestUnknowns) {
        bestUnknowns = unknowns;
        fallbackIsRow = false;
        fallbackIndex = x;
      }
      for (let y = 0; y < height; y++) st.tmpLine[y] = grid[y * width + x];
      const c = countPlacements(st.tmpLine.subarray(0, height), puzzle.cols[x]!, PLACEMENT_CAP);
      if (c > 1 && c < bestCount) {
        bestCount = c;
        bestIsRow = false;
        bestIndex = x;
        if (c === 2) break;
      }
    }
  }

  // Branch on whole placements of the most constrained line.
  if (bestIndex >= 0 && bestCount <= PLACEMENT_BRANCH_MAX) {
    const len = bestIsRow ? width : height;
    const clue = bestIsRow ? puzzle.rows[bestIndex]! : puzzle.cols[bestIndex]!;
    for (let i = 0; i < len; i++) {
      st.tmpLine[i] = bestIsRow ? grid[bestIndex * width + i] : grid[i * width + bestIndex];
    }
    const placements = enumeratePlacements(st.tmpLine.subarray(0, len), clue, PLACEMENT_BRANCH_MAX + 1);
    for (const placement of placements) {
      const child = grid.slice();
      for (let i = 0; i < len; i++) {
        if (bestIsRow) child[bestIndex * width + i] = placement[i]!;
        else child[i * width + bestIndex] = placement[i]!;
      }
      const solved = search(child, puzzle, st);
      if (solved) return solved;
      if (st.unitsLeft <= 0 || globalUnitsLeft <= 0) return null;
    }
    return null;
  }

  // Fallback: branch on a single unknown cell of the line with the fewest
  // unknowns, filled first (the planted density is near one half, slightly
  // above, so filled is the likelier guess).
  const fy = fallbackIsRow ? fallbackIndex : -1;
  const fx = fallbackIsRow ? -1 : fallbackIndex;
  let cell = -1;
  if (fallbackIsRow) {
    for (let x = 0; x < width; x++) {
      if (grid[fy * width + x] === UNKNOWN) {
        cell = fy * width + x;
        break;
      }
    }
  } else {
    for (let y = 0; y < height; y++) {
      if (grid[y * width + fx] === UNKNOWN) {
        cell = y * width + fx;
        break;
      }
    }
  }
  if (cell < 0) return null;
  for (const value of [FILLED, EMPTY]) {
    const child = grid.slice();
    child[cell] = value;
    const solved = search(child, puzzle, st);
    if (solved) return solved;
    if (st.unitsLeft <= 0 || globalUnitsLeft <= 0) return null;
  }
  return null;
}

function solvePuzzle(puzzle: Puzzle): Int8Array {
  const { width, height } = puzzle;
  const grid = new Int8Array(width * height);
  const units = unitsForPuzzle(width * height);
  const st: SearchState = {
    unitsLeft: Math.min(units, globalUnitsLeft),
    rowBuf: new Int8Array(width),
    colBuf: new Int8Array(height),
    lineChanged: [],
    tmpLine: new Int8Array(Math.max(width, height)),
  };
  const solved = search(grid, puzzle, st);
  if (solved) return solved;
  // Budget out (or, in principle, no solution): answer with the propagated
  // grid so far, unknown cells written empty.  Always in format.
  const partial = grid.slice();
  const st2: SearchState = {
    unitsLeft: 0,
    rowBuf: st.rowBuf,
    colBuf: st.colBuf,
    lineChanged: [],
    tmpLine: st.tmpLine,
  };
  propagate(partial, puzzle, st2.rowBuf, st2.colBuf, st2.lineChanged);
  return partial;
}

function gridText(puzzle: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir)
    .filter((id) => {
      try {
        return statSync(join(inputDir, id)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
  for (const id of ids) {
    const puzzle = parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'));
    const grid = solvePuzzle(puzzle);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

main();
