"""A genome that encodes a family of basis functions, and the loss that judges it.

THE GENOME has two parts.

1. A mother function psi(u): an expression tree over one argument u, built from
       leaves   u, c (a constant)
       unary    sin cos gauss=exp(-x^2) tanh sq rat=1/(1+x^2) sabs=sqrt(x^2+.01)  (smooth)
                abs relu tri=max(0,1-|x|) box=[|x|<1/2] step=[x>0]                 (not smooth)
       binary   add sub mul
   The constants are parameters the tuner can move.

2. A lattice that turns psi into n atoms on [0, 1) for ANY n, so a family spans ever finer signals as n grows:
       harmonic    atom j = psi(A * k_j^p * (t + s/n) + phi_j)        k_j = ceil(j/2) paired, or j single;
                                                                       phi_j = phi on the second of each pair
       multiscale  atom (l, m) = psi(A * g^l * (t + s/n - b_lm))           level l has round(c0 * g^l) atoms spread
                                                                       evenly, b_lm = (m + 1/2) / count; with
                                                                       'periodic' the offset wraps around
   Atom 0 is always the constant. With n samples there are n atoms, so a family is a square, complete dictionary.
   Fourier is   harmonic, paired, psi = cos(u), A = 2 pi, p = 1, phi = -pi/2, s = 0
   the DCT is   harmonic, single, psi = cos(u), A = pi,   p = 1,             s = 1/2
   Haar is      multiscale, psi = box(2u + 1/2) - box(2u - 1/2), A = 1, g = 2, c0 = 1, s = 1/2
   so all three are points of the space, and the search can be started from them or far from them.

THE LOSS. A 2D target is coded with tensor atoms phi_i(x) phi_j(y), a 3D one with triple products. Coding keeps
the K largest coefficients (the wire budget: Landfall sends the biggest coefficients first, as land.js's
selectTop does) and refits them by least squares, which matters once atoms are not orthogonal. The error of one
case is ||x - x_K|| / ||x - mean x||. The refit never builds the big matrix: the Gram matrix of tensor atoms is the
elementwise product of the 1D Gram matrices, so a K-term fit costs one K x K solve.

The qualities a family is judged on beside the error (lower is better for all):
    smooth   derivatives missing among the first three of psi (0 = C-infinity, 1 = a kink in psi'', 2 = a kink in
             psi, 3 = a jump) over every argument the atoms use. Measured by halving the step of finite differences: a derivative that exists
             converges, one that does not grows like 1/h.
    spread   how far an atom's energy spreads over the domain, as a fraction of a uniform spread (1 = a whole-map
             wave like Fourier, small = compact, local atoms).
    cond     log10 of the dictionary's condition number (0 = orthogonal; large = atoms nearly dependent, unstable).
    cost     what one evaluation of psi costs (rough shader flops), the complexity axis of the Pareto search.
score = error + sum of weight x quality, with the weights chosen per preset on the command line.
"""
import math
import random

import numpy as np

UNARY_SMOOTH = ["sin", "cos", "gauss", "tanh", "sq", "rat", "sabs"]
UNARY_ROUGH = ["abs", "relu", "tri", "box", "step"]
UNARY = UNARY_SMOOTH + UNARY_ROUGH
BINARY = ["add", "sub", "mul"]
COST = {"u": 0, "c": 0, "add": 1, "sub": 1, "mul": 1, "sq": 1, "abs": 1, "relu": 1, "box": 2, "step": 1, "tri": 2,
        "rat": 3, "sabs": 3, "tanh": 6, "gauss": 6, "sin": 8, "cos": 8}

# lattice genes: name -> (low, high); A is kept as log A
LAT_BOUNDS = {"logA": (math.log(0.25), math.log(400.0)), "p": (0.5, 2.0), "phi": (-math.pi, math.pi), "s": (0.0, 1.0),
              "g": (1.25, 3.0), "c0": (1.0, 8.0)}
C_BOUND = 8.0  # constants live in [-8, 8]


# ------------------------------------------------------------------ expression trees (nested lists)
def ev(node, u):
    op = node[0]
    if op == "u":
        return u
    if op == "c":
        return np.full_like(u, node[1])
    if op in BINARY:
        a, b = ev(node[1], u), ev(node[2], u)
        return a + b if op == "add" else a - b if op == "sub" else a * b
    x = ev(node[1], u)
    if op == "sin":
        return np.sin(x)
    if op == "cos":
        return np.cos(x)
    if op == "gauss":
        return np.exp(-np.minimum(x * x, 60.0))
    if op == "tanh":
        return np.tanh(x)
    if op == "sq":
        return x * x
    if op == "rat":
        return 1.0 / (1.0 + x * x)
    if op == "sabs":
        return np.sqrt(x * x + 0.01)
    if op == "abs":
        return np.abs(x)
    if op == "relu":
        return np.maximum(x, 0.0)
    if op == "tri":
        return np.maximum(0.0, 1.0 - np.abs(x))
    if op == "box":
        return (np.abs(x) < 0.5).astype(np.float64)
    if op == "step":
        return (x > 0).astype(np.float64)
    raise ValueError(op)


def show(node):
    op = node[0]
    if op == "u":
        return "u"
    if op == "c":
        return f"{node[1]:.3g}"
    if op in BINARY:
        sym = {"add": "+", "sub": "-", "mul": "*"}[op]
        return f"({show(node[1])} {sym} {show(node[2])})"
    return f"{op}({show(node[1])})"


def js(node):
    """psi as a JavaScript expression in u, to drop into land.js."""
    op = node[0]
    if op == "u":
        return "u"
    if op == "c":
        return repr(round(node[1], 6))
    if op in BINARY:
        return f"({js(node[1])} {dict(add='+', sub='-', mul='*')[op]} {js(node[2])})"
    x = js(node[1])
    return {"sin": f"Math.sin({x})", "cos": f"Math.cos({x})", "gauss": f"Math.exp(-Math.min(({x})**2, 60))",
            "tanh": f"Math.tanh({x})", "sq": f"(({x})**2)", "rat": f"1 / (1 + ({x})**2)",
            "sabs": f"Math.sqrt(({x})**2 + 0.01)", "abs": f"Math.abs({x})", "relu": f"Math.max({x}, 0)",
            "tri": f"Math.max(0, 1 - Math.abs({x}))", "box": f"(Math.abs({x}) < 0.5 ? 1 : 0)",
            "step": f"(({x}) > 0 ? 1 : 0)"}[op]


def nodes(node, path=()):
    yield path, node
    for i, ch in enumerate(node[1:], 1):
        if isinstance(ch, list):
            yield from nodes(ch, path + (i,))


def get(node, path):
    for i in path:
        node = node[i]
    return node


def put(node, path, sub):
    if not path:
        return sub
    node = clone(node)
    parent = get(node, path[:-1])
    parent[path[-1]] = sub
    return node


def clone(node):
    return [clone(x) if isinstance(x, list) else x for x in node]


def size(node):
    return sum(1 for _ in nodes(node))


def tree_cost(node):
    return sum(COST[n[0]] for _, n in nodes(node)) + size(node) * 0.25


def consts(node):
    return [n for _, n in nodes(node) if n[0] == "c"]


def rand_leaf(rng):
    return ["u"] if rng.random() < 0.6 else ["c", round(rng.uniform(-3, 3), 3)]


def rand_tree(rng, depth):
    if depth <= 0 or rng.random() < 0.25:
        return rand_leaf(rng)
    if rng.random() < 0.55:
        op = rng.choice(UNARY_SMOOTH if rng.random() < 0.75 else UNARY_ROUGH)
        return [op, rand_tree(rng, depth - 1)]
    return [rng.choice(BINARY), rand_tree(rng, depth - 1), rand_tree(rng, depth - 1)]


def has_u(node):
    return any(n[0] == "u" for _, n in nodes(node))


# ------------------------------------------------------------------ genomes
def genome(tree, mode, paired=True, periodic=True, **lat):
    g = {"tree": tree, "mode": mode, "paired": paired, "periodic": periodic,
         "logA": math.log(2 * math.pi), "p": 1.0, "phi": -math.pi / 2, "s": 0.0, "g": 2.0, "c0": 1.0}
    for k, v in lat.items():
        g["logA" if k == "A" else k] = math.log(v) if k == "A" else v
    return g


def fourier():
    return genome(["cos", ["u"]], "harmonic", paired=True, A=2 * math.pi, p=1.0, phi=-math.pi / 2, s=0.0)


def dct():
    return genome(["cos", ["u"]], "harmonic", paired=False, A=math.pi, p=1.0, s=0.5)


def haar():
    t = ["sub", ["box", ["add", ["mul", ["c", 2.0], ["u"]], ["c", 0.5]]],
         ["box", ["sub", ["mul", ["c", 2.0], ["u"]], ["c", 0.5]]]]
    return genome(t, "multiscale", periodic=False, A=1.0, g=2.0, c0=1.0, s=0.5)


SEEDS = {"fourier": fourier, "dct": dct, "haar": haar}


def lattice_genes(g):
    if g["mode"] == "harmonic":
        return ["logA", "p", "phi", "s"] if g["paired"] else ["logA", "p", "s"]
    return ["logA", "g", "c0", "s"]


def random_genome(rng):
    mode = rng.choice(["harmonic", "multiscale"])
    g = genome(rand_tree(rng, 3), mode, paired=rng.random() < 0.5, periodic=rng.random() < 0.5)
    for k in lattice_genes(g):
        lo, hi = LAT_BOUNDS[k]
        g[k] = rng.uniform(lo, hi)
    if mode == "multiscale":
        g["logA"] = rng.uniform(math.log(0.5), math.log(8.0))
    if not has_u(g["tree"]):
        g["tree"] = [rng.choice(UNARY_SMOOTH), ["u"]]
    return g


def copy(g):
    h = dict(g)
    h["tree"] = clone(g["tree"])
    return h


def params(g):
    """The continuous parameters: tree constants then lattice genes, with their bounds."""
    vals = [c[1] for c in consts(g["tree"])] + [g[k] for k in lattice_genes(g)]
    bounds = [(-C_BOUND, C_BOUND)] * len(consts(g["tree"])) + [LAT_BOUNDS[k] for k in lattice_genes(g)]
    return vals, bounds


def with_params(g, vals):
    h = copy(g)
    cs = consts(h["tree"])
    for c, v in zip(cs, vals):
        c[1] = float(v)
    for k, v in zip(lattice_genes(h), vals[len(cs):]):
        h[k] = float(v)
    return h


def structure(g):
    return f"{g['mode']}|{int(g['paired'])}|{int(g['periodic'])}|{show_struct(g['tree'])}"


def show_struct(node):
    if node[0] == "c":
        return "c"
    if node[0] == "u":
        return "u"
    return node[0] + "(" + ",".join(show_struct(x) for x in node[1:]) + ")"


def key(g):
    vals, _ = params(g)
    return structure(g) + "|" + ",".join(f"{v:.4g}" for v in vals)


def describe(g):
    lat = ", ".join(f"{k}={math.exp(g[k]) if k == 'logA' else g[k]:.4g}".replace("logA", "A") for k in lattice_genes(g))
    extra = ("paired" if g["paired"] else "single") if g["mode"] == "harmonic" else ("periodic" if g["periodic"] else "clamped")
    return f"psi(u) = {show(g['tree'])};  {g['mode']} ({extra}), {lat}"


# ------------------------------------------------------------------ the lattice: n atoms on [0, 1)
def arguments(g, n):
    """The n x (n-1) matrix of arguments u for atoms 1..n-1 at the samples t_i = i/n."""
    t = np.arange(n, dtype=np.float64)[:, None] / n
    j = np.arange(1, n, dtype=np.float64)[None, :]
    A = math.exp(g["logA"])
    if g["mode"] == "harmonic":
        if g["paired"]:
            k = np.ceil(j / 2)
            ph = np.where(j % 2 == 0, g["phi"], 0.0)
        else:
            k = j
            ph = np.zeros_like(j)
        return A * k ** g["p"] * (t + g["s"] / n) + ph
    a, b = [], []
    lvl = 0
    while len(a) < n - 1 and lvl < 64:
        c = max(1, int(round(g["c0"] * g["g"] ** lvl)))
        c = min(c, n - 1 - len(a))
        for m in range(c):
            a.append(A * g["g"] ** lvl)
            b.append((m + 0.5) / c)
        lvl += 1
    a = np.array(a)[None, :]
    b = np.array(b)[None, :]
    d = t + g["s"] / n - b
    if g["periodic"]:
        d = (d + 0.5) % 1.0 - 0.5
    return a * d


def dictionary(g, n):
    """n x n matrix whose columns are the unit-norm atoms (column 0 the constant), or None if degenerate."""
    U = arguments(g, n)
    with np.errstate(all="ignore"):
        V = ev(g["tree"], U)
    if V.shape != U.shape or not np.all(np.isfinite(V)):
        return None
    B = np.empty((n, n))
    B[:, 0] = 1.0 / math.sqrt(n)
    nrm = np.linalg.norm(V, axis=0)
    if np.any(nrm < 1e-9):
        return None
    B[:, 1:] = V / nrm
    return B


# ------------------------------------------------------------------ coding a target with K coefficients
class Coder:
    """Codes targets with one family at one resolution n (all of a target's axes have n samples)."""

    def __init__(self, B):
        self.B = B
        self.Binv = np.linalg.inv(B)
        self.G = B.T @ B
        self.Gid = np.diag(self.Binv @ self.Binv.T)  # diag of G^-1 = diag(B^-1 B^-T)

    def coefs(self, X):
        Bi = self.Binv
        if X.ndim == 2:
            return Bi @ X @ Bi.T
        return np.einsum("ai,bj,ck,ijk->abc", Bi, Bi, Bi, X, optimize=True)

    def project(self, X):
        B = self.B
        if X.ndim == 2:
            return B.T @ X @ B
        return np.einsum("ia,jb,kc,ijk->abc", B, B, B, X, optimize=True)

    def support(self, C, K):
        """The K most useful coefficients: those whose removal alone from the full expansion would add the most
        error, c^2 / (G^-1)_jj. For an orthogonal family that is plain |c|; for a skewed one it stops near-duplicate
        atoms with huge, cancelling coefficients from crowding out the rest. The constant (the mean) is always kept."""
        w = self.Gid
        for _ in range(C.ndim - 1):
            w = np.multiply.outer(w, self.Gid)
        rank = (C * C / w).ravel()
        rank[0] = np.inf
        idx = np.argsort(-rank, kind="stable")[:K]
        return np.unravel_index(idx, C.shape)

    def fit(self, sub, R):
        K = len(sub[0])
        Gs = np.ones((K, K))
        for ax in sub:
            Gs *= self.G[np.ix_(ax, ax)]
        r = R[sub]
        Gs[np.diag_indices(K)] += 1e-12 * np.trace(Gs) / K
        return np.linalg.solve(Gs, r), r

    def errors(self, X, budgets):
        """Relative error after keeping the K most useful coefficients and refitting them by least squares."""
        C, R = self.coefs(X), self.project(X)
        Xc = X - X.mean()
        den = float(np.sum(Xc * Xc))
        xx = float(np.sum(X * X))
        out = []
        for K in budgets:
            try:
                c, r = self.fit(self.support(C, K), R)
            except np.linalg.LinAlgError:
                out.append(1.0)
                continue
            e2 = max(xx - float(c @ r), 0.0)  # at the least-squares optimum, x_K . x_K = c . r
            out.append(math.sqrt(e2 / den) if den > 0 else 0.0)
        return out

    def reconstruct(self, X, K):
        C, R = self.coefs(X), self.project(X)
        sub = self.support(C, K)
        c, _ = self.fit(sub, R)
        D = np.zeros_like(C)
        D[sub] = c
        if X.ndim == 2:
            return self.B @ D @ self.B.T
        Bm = self.B
        return np.einsum("ia,jb,kc,abc->ijk", Bm, Bm, Bm, D, optimize=True)


# ------------------------------------------------------------------ qualities
def smoothness(g, n=64):
    """Derivatives missing among psi', psi'', psi''' (0 = smooth, up to 3), over every argument the family's atoms
    use at n samples. Measured where the atoms live, not on a fixed window: an early version tested u in [-6, 6]
    and the search parked a kink at u = 9.4, outside the window but inside the atoms."""
    miss = 0.0
    U = arguments(g, n)
    lo, hi = float(U.min()) - 1.0, float(U.max()) + 1.0
    est = []
    for h in ((hi - lo) / 16384, (hi - lo) / 32768):
        u = np.arange(lo, hi + h / 2, h)
        with np.errstate(all="ignore"):
            f = ev(g["tree"], u)
        if not np.all(np.isfinite(f)):
            return 3.0
        sc = max(np.max(np.abs(f)), 1e-9)
        f = f / sc
        d = [f]
        for _ in range(3):
            d.append(np.diff(d[-1]) / h)
        est.append([np.max(np.abs(x)) for x in d[1:]])
    for k in range(3):
        a, b = est[0][k], est[1][k]
        if b < 1e-6:
            continue
        r = math.log2(b / max(a, 1e-12))
        miss += min(max(r, 0.0), 1.0)
    return miss


def spread(B):
    """Mean energy spread of atoms 1..n-1 around their circular centroid, 1 = spread like a uniform wave."""
    n = B.shape[0]
    P = B[:, 1:] ** 2
    P = P / P.sum(axis=0, keepdims=True)
    th = 2 * np.pi * np.arange(n) / n
    z = (P * np.exp(1j * th)[:, None]).sum(axis=0)
    mu = np.angle(z) / (2 * np.pi)
    t = np.arange(n)[:, None] / n
    d = (t - mu[None, :] + 0.5) % 1.0 - 0.5
    s = np.sqrt((P * d * d).sum(axis=0))
    uni = math.sqrt(1 / 12 - 1 / (12 * n * n))
    return float(np.mean(s) / uni)


def condition(B):
    sv = np.linalg.svd(B, compute_uv=False)
    return float(math.log10(sv[0] / max(sv[-1], 1e-300)))


# ------------------------------------------------------------------ the problem
BAD = 1e3


class Problem:
    """Judges genomes against a list of targets (2D at n2, 3D at n3) with K-term budgets per dimension."""

    def __init__(self, targets, weights, budgets2=(24, 96), budgets3=(64, 256), cond_max=8.0, cost_cap=80.0):
        self.targets = targets
        self.w = dict(weights)
        self.b2, self.b3 = budgets2, budgets3
        self.cond_max = cond_max
        self.cost_cap = cost_cap
        self.case_names = [f"{nm}@{K}" for nm, X in targets for K in (budgets2 if X.ndim == 2 else budgets3)]

    def evaluate(self, g):
        """-> dict(score, cost, err, cases, smooth, spread, cond) ; invalid genomes score BAD."""
        cost = tree_cost(g["tree"])
        res = {"cost": cost, "cases": [BAD] * len(self.case_names), "err": BAD, "score": BAD,
               "smooth": 3.0, "spread": 1.0, "cond": 99.0}
        if not has_u(g["tree"]) or cost > self.cost_cap:
            return res
        coders = {}
        for n in {X.shape[0] for _, X in self.targets}:
            B = dictionary(g, n)
            if B is None:
                return res
            try:
                cd = condition(B)
            except np.linalg.LinAlgError:
                return res
            if not math.isfinite(cd) or cd > self.cond_max:
                return res
            coders[n] = (Coder(B), cd, B)
        nq = max(coders)
        res["cond"] = coders[nq][1]
        res["spread"] = spread(coders[nq][2])
        res["smooth"] = smoothness(g)
        cases = []
        for _, X in self.targets:
            cases += coders[X.shape[0]][0].errors(X, self.b2 if X.ndim == 2 else self.b3)
        res["cases"] = cases
        res["err"] = float(np.mean(cases))
        res["score"] = res["err"] + sum(self.w.get(q, 0.0) * res[q] for q in ("smooth", "spread", "cond"))
        if not math.isfinite(res["score"]):
            res["score"] = BAD
        return res


# ------------------------------------------------------------------ variation operators
def mutate(g, rng):
    h = copy(g)
    r = rng.random()
    if r < 0.35:  # point mutation of an operator, keeping arity
        ps = [(p, n) for p, n in nodes(h["tree"]) if n[0] in UNARY or n[0] in BINARY]
        if ps:
            p, n = rng.choice(ps)
            new = clone(n)
            new[0] = rng.choice(UNARY if n[0] in UNARY else BINARY)
            h["tree"] = put(h["tree"], p, new)
            return h
    if r < 0.6:  # move a constant or a lattice gene
        vals, bounds = params(h)
        if vals:
            i = rng.randrange(len(vals))
            lo, hi = bounds[i]
            vals[i] = min(hi, max(lo, vals[i] + rng.gauss(0, 0.15 * (hi - lo))))
            return with_params(h, vals)
    if r < 0.8:  # replace a subtree
        p, _ = rng.choice(list(nodes(h["tree"])))
        h["tree"] = put(h["tree"], p, rand_tree(rng, 2))
        if not has_u(h["tree"]):
            h["tree"] = ["mul", h["tree"], ["u"]]
        return h
    # a categorical lattice gene
    which = rng.choice(["mode", "paired", "periodic"])
    if which == "mode":
        h["mode"] = "multiscale" if h["mode"] == "harmonic" else "harmonic"
        if h["mode"] == "multiscale":
            h["logA"] = rng.uniform(math.log(0.5), math.log(8.0))
    else:
        h[which] = not h[which]
    return h


def grow(g, rng):
    h = copy(g)
    p, sub = rng.choice(list(nodes(h["tree"])))
    if rng.random() < 0.5:
        new = [rng.choice(UNARY_SMOOTH if rng.random() < 0.75 else UNARY_ROUGH), sub]
    else:
        new = [rng.choice(BINARY), sub, rand_leaf(rng)] if rng.random() < 0.5 else [rng.choice(BINARY), rand_leaf(rng), sub]
    h["tree"] = put(h["tree"], p, new)
    return h


def shrink(g, rng):
    h = copy(g)
    inner = [(p, n) for p, n in nodes(h["tree"]) if len(n) > 1 and isinstance(n[1], list)]
    if not inner:
        return mutate(g, rng)
    p, n = rng.choice(inner)
    kids = [k for k in n[1:] if isinstance(k, list)]
    h["tree"] = put(h["tree"], p, clone(rng.choice(kids)))
    if not has_u(h["tree"]):
        return mutate(g, rng)
    return h


def crossover(a, b, rng):
    h = copy(a)
    pa, _ = rng.choice(list(nodes(h["tree"])))
    _, sb = rng.choice(list(nodes(b["tree"])))
    h["tree"] = put(h["tree"], pa, clone(sb))
    if rng.random() < 0.3:  # take the other parent's lattice
        for k in ("mode", "paired", "periodic", "logA", "p", "phi", "s", "g", "c0"):
            h[k] = b[k]
    if not has_u(h["tree"]):
        return copy(a)
    return h
