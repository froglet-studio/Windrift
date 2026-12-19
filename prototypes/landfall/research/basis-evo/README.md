# Evolving basis families for Landfall's land

A learning routine that searches a large space of parametric primitives for families of basis functions, judged by
how well they rebuild Landfall's land from a few coefficients and by qualities we choose (smoothness, locality,
conditioning, cost). Fourier is the baseline to beat. Results: [RESULTS.md](RESULTS.md).

```
pip install numpy          # Pillow optional, for the height-map pictures
python3 evolve.py baselines                          # Fourier, DCT and Haar on the same loss
python3 evolve.py run --preset local --seed 1        # one search, ~2-4 min on 4 cores
python3 evolve.py run --preset smooth --w spread=0.2 # your own weights on the qualities
python3 evolve.py sweep                              # every preset, seeded and random starts, seeds 1-3
python3 evolve.py report                             # RESULTS.md and figures/ from results/
```

## What we found (2026-12-09, 24 runs, `RESULTS.md` has every number)

Errors are held-out (target seeds the search never saw), mean relative error over all 22 targets and both budgets.

| family | held-out error | smooth | spread | where it comes from |
|---|---|---|---|---|
| Fourier | 0.189 | C-infinity | 1.00 (global) | baseline |
| DCT | 0.169 | C-infinity | 0.99 | baseline: Fourier's even extension |
| Haar | 0.273 | a jump | 0.09 (local) | baseline |
| evolved, `fidelity` / `smooth` | **0.165** | C-infinity | 0.97 | `cos(u + gauss(u + 0.13))`, DCT ladder |
| evolved, `compact` | 0.193 | C-infinity | **0.08** | a smooth wavelet grown from Haar's dyadic lattice |

1. **Fourier is the easiest baseline to beat, and mostly by a neighbour.** Landfall's crops are not periodic, so the
   DCT already beats Fourier by 11%. Every seeded run (9 of 9, spread +-0.001) went on past the DCT to a cosine
   ladder with a bent phase near the edge, `psi = cos(u + gauss(u + 0.13))`: 13% under Fourier, 2% under the DCT.
2. **Smoothness is free here.** With and without the smoothness price the winners are C-infinity. The one time it
   was not free the search cheated: it parked a kink just outside the window the measure looked at (fixed: the
   measure now covers every argument the atoms use).
3. **Locality has a price, and the search finds the right point once you name it.** At 0.05 x spread the global
   waves still win. At 0.2 the search turned Haar into a smooth, nearly orthogonal wavelet (log10 cond 0.7) whose
   train error (0.186) is below Fourier's (0.203). Where Landfall's land is local it wins big: craters 0.21 vs
   Fourier's 0.33, battle-scarred land 0.23 vs 0.32, crops 0.09 vs 0.20. It loses on the quake ring (0.57 vs 0.31)
   and rifts, which are waves. Two of three random starts found a local family too; the plainest is
   `psi = tanh(tanh(gauss(u) (u + 0.31)))`, a Gaussian-derivative wavelet (held-out 0.200).
4. **Random starts are the hard case.** For `fidelity`, `smooth` and `local`, two of three random starts
   rediscovered a Fourier-like ladder from nothing and one stalled near 0.31-0.35 on a multiscale structure it never
   left. Error-led runs converge in 100-200 generations (10-20k evaluations). The `compact` runs are slower: two of
   six, including the best one, were still improving at the 400-generation cap, so that preset has headroom.
5. **The 3D fields barely separate the families** (all within ~0.01 on `land` and `tunnel`): truncated distance
   fields are smooth, so the choice of basis matters for height fields and their scars, not for the deep field.

The next step that the numbers point at: a genome with two lattices in one dictionary (a wave ladder for quakes and
rifts, a wavelet tiling for craters), since no single family wins both; then a parsimony pass, since the winners
carry dead weight (`RESULTS.md` lists the cheapest family within 1% of each winner, which reads cleanly).

## The question

Fourier's sines and cosines are a great basis: orthogonal, infinitely differentiable, cheap, and complete as the
number of frequencies grows. But they are global. A crater changes every Fourier coefficient on the map, which is
why Landfall's land engine (`game/land.js`) also carries wavelets, splat atoms and Green's-function atoms. Is there a
family that keeps Fourier's good properties where we want them and trades the ones we do not need, for the shapes
this game actually makes? Rather than pick one by hand, define what "good" means as a loss and evolve the family.

## What is searched (`basis.py`)

A **genome** is a family, not a single function:

- a **mother function** psi(u), an expression tree over smooth primitives (`sin cos gauss tanh sq rat sabs`), rough
  ones (`abs relu tri box step`), `add sub mul` and tunable constants;
- a **lattice** that turns psi into n atoms on [0, 1) for any n, so the family spans finer and finer signals as n
  grows: *harmonic* (atom j = psi(A k_j^p (t + s/n) + phi_j), the frequency ladder) or *multiscale*
  (psi(A g^l (t + s/n - b)) at level l, a scale-and-shift tiling like wavelets), periodic or clamped.

Atom 0 is always the constant and there are always exactly n atoms, so every family is a complete square dictionary
and families are compared at equal size. Fourier, the DCT and Haar are each one point of this space (see the
docstring of `basis.py`), so the search can start from them (`seeded`) or far away from them (`random`).

## What a family is judged on

**Targets** (`targets.py`), 11 kinds, two seeds for training and two other seeds held out:

| 2D height fields, 64 x 64 | 3D truncated signed fields, 32^3 (the deep field's convention) |
|---|---|
| `map` the whole periodic map (a port of land.js `makeTerrain`, value for value), `crop` a full-resolution piece (not periodic), `craters` and `rift` (the shapes of land.js `craterK` and `riftK`), `quake` (the J0 ring wave), `mesa` (a steep-sided butte), `battle` (a crop after three craters and a rift) | `land` the terrain as a field, `tunnel` land with a bored capsule, `overhang` an undercut cliff, `arch` a rock arch |

2D targets use tensor atoms phi_i(x) phi_j(y); 3D ones use triple products, so one 1D family has to serve both, at
two different resolutions.

**Error**: keep the K most useful coefficients (2D: 24 and 96 of 4096; 3D: 64 and 256 of 32768), refit them by least
squares, and measure ||x - x_K|| / ||x - mean||. This is the wire budget: Landfall sends the biggest coefficients
first. "Most useful" is c^2 / (G^-1)_jj, the error that dropping that coefficient alone would add; for an orthogonal
family it is plain |c|. The refit never forms the big matrix: the Gram matrix of tensor atoms is the elementwise
product of the 1D Gram matrices, so a K-term fit is one K x K solve.

**Qualities** (all lower is better):

| quality | meaning | Fourier |
|---|---|---|
| `smooth` | derivatives missing among psi', psi'', psi''' (0 = C-infinity, 3 = a jump), found by halving the finite-difference step: a derivative that exists converges, one that does not grows like 1/h | 0 |
| `spread` | how far each atom's energy spreads over the domain, as a fraction of a uniform spread (1 = whole-map waves, small = local atoms) | 1 |
| `cond` | log10 of the dictionary's condition number (0 = orthogonal) | 0 |
| `cost` | rough flops to evaluate psi once: the Pareto search's complexity axis, not a penalty | 8.5 |

`score = error + sum(weight x quality)`. Presets in `evolve.py`: `fidelity` (error only), `smooth` (each missing
derivative costs 0.03), `local` (smooth, plus 0.05 x spread) and `compact` (smooth, plus 0.2 x spread). Any weight
can be set with `--w name=value`.

## How it searches (`search.py`)

Froglet's Pareto-search conventions (the `pareto-search` skill), in numpy:

- **survival**: a band within 5% of the best score, ranked by non-dominated front on (score, cost) and by exclusive
  hypervolume contribution, so both the most accurate family and the cheapest near-accurate ones survive;
- **parameters in the loop**: a quarter of each island's children come from a separable CMA-ES emitter on the
  leader's constants and lattice genes (random block of at most 8), restarted when the leader's structure changes;
- **parents**: epsilon-lexicase over the per-target errors (they are separate subproblems), cost as one more case;
- **operators**: grow, shrink, mutate, crossover by probability matching on the child's gain over its parent;
- **islands**: 4 populations of 20 swapping leaders around a ring every 10 generations (a single population
  collapsed onto its first good structure and stalled at error 0.33);
- **convergence**: stop when the best score has not improved by 0.1% for 60 generations.

Each run writes `results/<preset>-<start>-s<seed>/`: `summary.json` (best family, Pareto front, per-target
errors, history), `log.jsonl` (one line a generation) and `improvements.jsonl` (which edit made each new leader,
for a steward session to read).

## Using a result in the game

`RESULTS.md` prints each best family's psi as a JavaScript arrow function. A family becomes a land set the way
`FourierSet` and `WaveletSet` are in `game/land.js`: build the n x n dictionary with the lattice above, invert it
once, and send the largest coefficients. Not done here; this folder is research only and nothing in the game
imports it.
