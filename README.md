# Rubik's Cube solver — make.fun bounty entry

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/iammai0816/makefun-rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/iammai0816/makefun-rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A from-scratch implementation of Herbert Kociemba's two-phase algorithm that
solves a scrambled 3x3x3 Rubik's Cube in as few moves as possible.

Entry for the make.fun bounty
["Build the best Rubik's Cube solver, 6 December 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
($150, top 50 share, free entry).

## How it works

`main.ts` is a single self-contained program (Node 22, no dependencies, no
network, no clock reads). It reads `/input/<id>/cube.txt` (a 54-letter
facelet string in Kociemba order, faces U, R, F, D, L, B) for each of the 10
instances and writes `/output/<id>/solution.txt` (moves in the half-turn
metric, e.g. `U' L' B R2 ...`).

- **Phase 1** drives the cube into the subgroup G1 (corners and edges
  oriented, UD-slice edges in their slice) with iterative deepening over the
  phase-1 depth, pruned by combined (slice, twist) and (slice, flip)
  breadth-first tables.
- **Phase 2** finishes inside G1 (`U, D` quarter turns and `R2, L2, F2, B2`),
  pruned by combined (E-edge, UD-slice edge) and (corner, UD-slice edge)
  tables plus the separate coordinate tables.
- The search is a branch-and-bound minimisation of the total move count:
  a quick first solution seeds the bound, then a node-budgeted search looks
  for shorter ones. Move order is canonical (no face twice running;
  opposite faces only as U D, R L, F B). The search is cut off by counted
  nodes, never by the clock, so two runs produce byte-identical output.

All tables are built at runtime from the cubie model (face-turn definitions
and Kociemba coordinates), so the repository ships only this source file.

## Local check (practice set)

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Results on the practice set

| | score (of 1,000,000) |
|---|---:|
| This solver | **663,744** |
| House baseline (make.fun two-phase 1.0.0) | 585,405 |

Solutions of 18–21 moves (average 19.8) on the 10 practice cubes, in
about 11 seconds for the whole set — well inside the 60-second wall.

## License

MIT. The two-phase algorithm is Herbert Kociemba's; this implementation was
written from scratch for this bounty.
