# lucy-nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/hellolucyheart/lucy-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/hellolucyheart/lucy-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Lucy Nonogram Solver is a nonogram solver in one dependency-free TypeScript file: exact line solving by dynamic programming (two feasibility tables, `O(n·k)` a line), propagation to a fixed point over rows and columns, and depth-first search that branches on whole line placements — the unfinished line with the fewest consistent placements first — falling back to a single unknown cell. The search is bounded by a count of work units, never by the wall clock, so two runs on the same set print byte-identical answers. It answers all ten puzzles of a set in about 1.6 seconds on this machine, far inside the 60-second wall.

On the kit's practice set it scores **400,000** (4 of 10 puzzles solved, every instance answered in format), twice the house baseline line-guess 1.0.0's 200,000. The four solved puzzles fall to exact propagation alone; the six larger random puzzles (40–70 a side) stall propagation at ~99% unknown — a single line there has over ten million placements — so they are left answered in format rather than guessed at.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input>/<id>/puzzle.txt` for every instance and writes `<id>/solution.txt` (`#` filled, `.` empty, one line a row). With no environment variables it reads `/input` and writes `/output`, as the grader runs it (`node /bot/main.ts`, Node 22).

---

<sub>Entered on [make.fun](https://make.fun/?ref=68wvraae&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
