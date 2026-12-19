"""The Pareto search: fidelity (score) against complexity (eval cost), Froglet's default engine.

Follows the pareto-search conventions (band + hypervolume survival, parameters tuned inside the loop by a
separable CMA-ES on the leader, epsilon-lexicase parents because the cases are separate targets, probability
matching over the edits credited by gain on the primary loss, a Pareto archive of everything evaluated).

    survival   keep the candidates within SPAN (5%) of the best score and under the cost budget; rank them by
               non-dominated front on (score, cost) and each front by exclusive hypervolume contribution; the rest by
               score; the best always first.
    tuner      a quarter of each generation is a sep-CMA-ES emitter on the leader's continuous parameters (tree
               constants and lattice genes), a random block of at most 8 of them. It restarts when the leader's
               structure changes or its step has collapsed; restarts never shrink the step.
    parents    epsilon-lexicase over the per-case errors, with cost as one more case (MAD epsilons).
    operators  grow, shrink, mutate, crossover; picked by probability matching on the relative gain of the child
               over its parent's score, 10% floor each.
    islands    several populations evolve apart and pass their leaders around a ring every MIGRATE generations.
    stop       when the best score has not improved by TOL (relative) for PATIENCE generations, or at MAX_GEN.

The search is deterministic for a seed (evaluation runs in worker processes but results are gathered in order).
"""
import json
import math
import random
import time

import numpy as np

import basis as B

OPS = ["grow", "shrink", "mutate", "crossover"]


_P = None


def worker_init(problem):
    """Pool initializer: each worker keeps its own copy of the problem (targets are sent once, not per task)."""
    global _P
    _P = problem


def worker_eval(g):
    return _P.evaluate(g)


class SepCMA:
    """Separable CMA-ES (Ros & Hansen 2008) in the unit box of the chosen coordinates."""

    def __init__(self, x0, lam, sigma=0.12, seed=0):
        self.d = d = len(x0)
        self.m = np.array(x0, dtype=float)
        self.sigma = sigma
        self.C = np.ones(d)
        self.pc = np.zeros(d)
        self.ps = np.zeros(d)
        self.lam = lam
        self.mu = lam // 2
        w = np.log(self.mu + 0.5) - np.log(np.arange(1, self.mu + 1))
        self.w = w / w.sum()
        self.mueff = 1 / np.sum(self.w**2)
        self.cs = (self.mueff + 2) / (d + self.mueff + 5)
        self.ds = 1 + 2 * max(0, math.sqrt((self.mueff - 1) / (d + 1)) - 1) + self.cs
        self.cc = 4 / (d + 4)
        c1 = 2 / ((d + 1.3) ** 2 + self.mueff)
        cmu = min(1 - c1, 2 * (self.mueff - 2 + 1 / self.mueff) / ((d + 2) ** 2 + self.mueff))
        self.c1 = c1 * (d + 2) / 3
        self.cmu = min(1 - self.c1, cmu * (d + 2) / 3)
        self.chi = math.sqrt(d) * (1 - 1 / (4 * d) + 1 / (21 * d * d))
        self.rng = np.random.default_rng(seed)
        self.gen = 0
        self.Z = None

    def ask(self):
        self.Z = self.rng.standard_normal((self.lam, self.d))
        X = self.m + self.sigma * self.Z * np.sqrt(self.C)
        return np.clip(X, 0.0, 1.0)

    def tell(self, X, f):
        idx = np.argsort(f)[: self.mu]
        y = (X[idx] - self.m) / self.sigma
        yw = self.w @ y
        self.m = self.m + self.sigma * yw
        self.ps = (1 - self.cs) * self.ps + math.sqrt(self.cs * (2 - self.cs) * self.mueff) * yw / np.sqrt(self.C)
        hs = np.linalg.norm(self.ps) / math.sqrt(1 - (1 - self.cs) ** (2 * (self.gen + 1))) < (1.4 + 2 / (self.d + 1)) * self.chi
        self.pc = (1 - self.cc) * self.pc + hs * math.sqrt(self.cc * (2 - self.cc) * self.mueff) * yw
        self.C = (1 - self.c1 - self.cmu) * self.C + self.c1 * self.pc**2 + self.cmu * (self.w @ (y**2))
        self.sigma *= math.exp((self.cs / self.ds) * (np.linalg.norm(self.ps) / self.chi - 1))
        self.sigma = min(self.sigma, 0.5)
        self.gen += 1


def _norm(v, lo, hi):
    return (v - lo) / (hi - lo)


def _denorm(x, lo, hi):
    return lo + x * (hi - lo)


def nondominated_fronts(pts):
    """pts: list of (score, cost). Returns a list of fronts (lists of indices), best first."""
    rest = list(range(len(pts)))
    fronts = []
    while rest:
        front = [i for i in rest if not any(
            pts[j][0] <= pts[i][0] and pts[j][1] <= pts[i][1] and (pts[j][0] < pts[i][0] or pts[j][1] < pts[i][1]) for j in rest)]
        fronts.append(front)
        rest = [i for i in rest if i not in front]
    return fronts


def hv_contrib(front, pts, ref):
    """Exclusive 2D hypervolume contribution (minimisation) of each point of one front."""
    f = sorted(front, key=lambda i: (pts[i][0], pts[i][1]))
    out = {}
    for k, i in enumerate(f):
        s, c = pts[i]
        s_next = pts[f[k + 1]][0] if k + 1 < len(f) else ref[0]
        c_prev = pts[f[k - 1]][1] if k > 0 else ref[1]
        out[i] = max(0.0, s_next - s) * max(0.0, c_prev - c)
    return out


def hypervolume(pts, ref):
    """2D hypervolume (minimisation) dominated by pts up to the reference point."""
    pf, cbest = [], ref[1]
    for s, c in sorted(p for p in pts if p[0] < ref[0] and p[1] < ref[1]):
        if c < cbest:
            pf.append((s, c))
            cbest = c
    hv = 0.0
    for k, (s, c) in enumerate(pf):
        s_next = pf[k + 1][0] if k + 1 < len(pf) else ref[0]
        hv += (s_next - s) * (ref[1] - c)
    return hv


class Ind:
    __slots__ = ("g", "r", "key", "struct", "born", "op", "parent")

    def __init__(self, g, r, born, op):
        self.g, self.r, self.born, self.op = g, r, born, op
        self.key = B.key(g)
        self.struct = B.structure(g)

    @property
    def score(self):
        return self.r["score"]

    @property
    def cost(self):
        return self.r["cost"]


class Tuner:
    """The in-loop parameter tuner of one island: a sep-CMA-ES emitter that follows the island's leader."""

    def __init__(self, rng):
        self.rng = rng
        self.cma = None
        self.struct = None
        self.idx = None
        self.age = 0
        self.X = None

    def ask(self, leader, n):
        vals, bounds = B.params(leader.g)
        if not vals or n < 4:
            self.X = None
            return []
        if self.cma is None or self.struct != leader.struct or self.cma.sigma < 2e-3 or self.age >= 25:
            d = len(vals)
            idx = list(range(d)) if d <= 8 else sorted(self.rng.sample(range(d), 8))
            self.cma = SepCMA([_norm(vals[i], *bounds[i]) for i in idx], n, seed=self.rng.randrange(1 << 30))
            self.struct, self.idx, self.age = leader.struct, idx, 0
        self.X = self.cma.ask()
        out = []
        for x in self.X:
            v = list(vals)  # the coordinates outside the block come from the current leader
            for k, i in enumerate(self.idx):
                v[i] = _denorm(x[k], *bounds[i])
            out.append(B.with_params(leader.g, v))
        return out

    def tell(self, scores):
        if self.X is not None:
            self.cma.tell(self.X, np.array(scores))
            self.age += 1


class Search:
    """Islands of band + hypervolume populations, trading their leaders around a ring every MIGRATE generations."""

    def __init__(self, problem, pool=None, seed=0, mu=40, lam=40, islands=4, migrate=10, span=0.05, cost_budget=60.0,
                 tol=1e-3, patience=50, max_gen=400, init="random", log=None, verbose=True):
        self.P = problem
        self.pool = pool
        self.rng = random.Random(seed)
        self.seed = seed
        self.mu, self.lam, self.span, self.cost_budget = mu, lam, span, cost_budget
        self.k, self.migrate = islands, migrate
        self.tol, self.patience, self.max_gen = tol, patience, max_gen
        self.init = init
        self.log = log
        self.verbose = verbose
        self.evals = 0
        self.front = []  # Pareto archive of everything evaluated: list of Ind
        self.reward = {o: 1.0 for o in OPS}
        self.rewarded = False
        self.history = []
        self.improvements = []

    # -------------------------------------------------------------- evaluation
    def evaluate(self, genomes):
        if self.pool is not None:
            rs = self.pool.map(worker_eval, genomes, chunksize=max(1, len(genomes) // 32))
        else:
            rs = [self.P.evaluate(g) for g in genomes]
        self.evals += len(genomes)
        return rs

    def _remember(self, inds):
        for i in inds:
            if i.score >= B.BAD:
                continue
            if any(j.score <= i.score and j.cost <= i.cost for j in self.front):
                continue
            self.front = [j for j in self.front if not (i.score <= j.score and i.cost <= j.cost)] + [i]

    # -------------------------------------------------------------- selection
    def lexicase(self, pop):
        valid = [p for p in pop if p.score < B.BAD]
        if len(valid) < 2:
            return self.rng.choice(pop)
        M = np.array([p.r["cases"] + [p.cost] for p in valid])
        med = np.median(M, axis=0)
        eps = np.median(np.abs(M - med), axis=0)
        cand = list(range(len(valid)))
        order = list(range(M.shape[1]))
        self.rng.shuffle(order)
        for c in order:
            col = M[cand, c]
            best = col.min()
            cand = [cand[k] for k in range(len(cand)) if col[k] <= best + eps[c]]
            if len(cand) == 1:
                break
        return valid[self.rng.choice(cand)]

    def survive(self, inds, mu):
        seen, uniq = set(), []
        for i in sorted(inds, key=lambda i: (i.score, i.cost)):
            if i.key not in seen:
                seen.add(i.key)
                uniq.append(i)
        best = uniq[0]
        thr = best.score + self.span * abs(best.score)
        band = [i for i in uniq if i.score <= thr and i.cost <= self.cost_budget]
        out = [best]
        bset = set(id(i) for i in band)
        pts = [(i.score, i.cost) for i in band]
        ref = (thr * (1 + 1e-6) + 1e-9, self.cost_budget + 1.0)
        for front in nondominated_fronts(pts):
            hv = hv_contrib(front, pts, ref)
            for k in sorted(front, key=lambda k: -hv[k]):
                if band[k] is not best:
                    out.append(band[k])
        out += [i for i in uniq if id(i) not in bset and i is not best]
        return out[:mu]

    def pick_op(self):
        tot = sum(self.reward.values())
        floor = 0.1
        probs = {o: floor + (1 - floor * len(OPS)) * self.reward[o] / tot for o in OPS}
        r, acc = self.rng.random(), 0.0
        for o in OPS:
            acc += probs[o]
            if r <= acc:
                return o
        return OPS[-1]

    # -------------------------------------------------------------- the loop
    def seed_islands(self):
        m = self.mu // self.k
        gs = []
        if self.init == "seeded":
            gs += [f() for f in B.SEEDS.values()]
        while len(gs) < self.mu * 4:
            gs.append(B.random_genome(self.rng))
        rs = self.evaluate(gs)
        inds = [Ind(g, r, 0, "init") for g, r in zip(gs, rs)]
        self._remember(inds)
        # deal the initial candidates round-robin so every island gets a share of the seeds and of the random ones
        isl = [[] for _ in range(self.k)]
        for n, i in enumerate(inds):
            isl[n % self.k].append(i)
        return [self.survive(p, m) for p in isl]

    def best_of(self, pops):
        return min((p[0] for p in pops), key=lambda i: (i.score, i.cost))

    def run(self):
        t0 = time.time()
        m = self.mu // self.k
        lam_i = max(4, self.lam // self.k)
        pops = self.seed_islands()
        tuners = [Tuner(random.Random(self.rng.randrange(1 << 30))) for _ in range(self.k)]
        best_hist = self.best_of(pops).score
        stale = 0
        gen = 0
        for gen in range(1, self.max_gen + 1):
            batch, meta = [], []
            leaders = [p[0] for p in pops]
            for k, pop in enumerate(pops):
                n_tune = lam_i // 4 if lam_i >= 16 else 0
                for _ in range(lam_i - n_tune):
                    op = self.pick_op()
                    a = self.lexicase(pop)
                    if op == "crossover":
                        b = self.lexicase(pop)
                        g = B.crossover(a.g, b.g, self.rng)
                    else:
                        g = getattr(B, op)(a.g, self.rng)
                    batch.append(g)
                    meta.append((k, op, a))
                for g in tuners[k].ask(pop[0], max(n_tune, 0)) if n_tune else []:
                    batch.append(g)
                    meta.append((k, "tune", None))
            rs = self.evaluate(batch)
            kids = [[] for _ in range(self.k)]
            tune_scores = [[] for _ in range(self.k)]
            gains = {o: [] for o in OPS}
            for g, r, (k, op, par) in zip(batch, rs, meta):
                c = Ind(g, r, gen, op)
                c.parent = par.score if par is not None else pops[k][0].score
                kids[k].append(c)
                if op == "tune":
                    tune_scores[k].append(c.score)
                elif par.score < B.BAD:
                    gains[op].append(max(0.0, (par.score - c.score) / max(abs(par.score), 1e-9)))
                else:
                    gains[op].append(0.0)
            # operator credit: relative gain of the child over its parent on the primary score
            means = {o: (float(np.mean(v)) if v else 0.0) for o, v in gains.items()}
            if not self.rewarded and sum(means.values()) > 0:
                self.reward = {o: sum(means.values()) / len(OPS) for o in OPS}  # rescale the prior
                self.rewarded = True
            for o in OPS:
                if gains[o]:
                    self.reward[o] = 0.8 * self.reward[o] + 0.2 * means[o]
                self.reward[o] = max(self.reward[o], 1e-12)
            for k in range(self.k):
                tuners[k].tell(tune_scores[k])
                self._remember(kids[k])
                pops[k] = self.survive(pops[k] + kids[k], m)
            if self.k > 1 and gen % self.migrate == 0:  # ring migration: each island receives its neighbour's leader
                lead = [p[0] for p in pops]
                for k in range(self.k):
                    pops[k] = self.survive(pops[k] + [lead[(k - 1) % self.k]], m)
            best = self.best_of(pops)
            if best.score < best_hist and best.born == gen:
                self.improvements.append({"gen": gen, "op": best.op, "score": best.score, "err": best.r["err"],
                                          "cost": best.cost, "parent": getattr(best, "parent", None),
                                          "genome": B.describe(best.g)})
            if best.score < best_hist * (1 - self.tol):
                stale = 0
            else:
                stale += 1
            best_hist = min(best_hist, best.score)
            rec = {"gen": gen, "evals": self.evals, "best": best.score, "err": best.r["err"], "cost": best.cost,
                   "islands": [round(p[0].score, 4) for p in pops], "front": len(self.front),
                   "p": {o: round(self.reward[o] / sum(self.reward.values()), 3) for o in OPS},
                   "t": round(time.time() - t0, 1)}
            self.history.append(rec)
            if self.log:
                self.log.write(json.dumps(rec) + "\n")
                self.log.flush()
            if self.verbose and (gen % 20 == 0 or gen == 1):
                print(f"  gen {gen:4d}  evals {self.evals:6d}  best {best.score:.4f} (err {best.r['err']:.4f}, "
                      f"cost {best.cost:.1f})  islands {rec['islands']}  {rec['t']:.0f}s", flush=True)
            if stale >= self.patience:
                break
        self.pops = pops
        self.generations = gen
        self.converged = stale >= self.patience
        return self.best_of(pops)
