"""RESULTS.md and its figures, from results/baselines.json and results/*/summary.json.

Figures are plain SVG written by hand (no plotting library), so they render on GitHub. Height-map pictures are PNG
and need Pillow; without it they are skipped.
"""
import glob
import json
import math
import os

import numpy as np

import basis as B
import targets as T

INK, MUTED, GRID = "#1f2328", "#59636e", "#d1d9e0"
# categorical slots: baselines in greys/blue, evolved presets in distinct hues
COL = {"fourier": "#2f6fdb", "dct": "#7a8ca5", "haar": "#b0b7c3", "fidelity": "#d9480f", "smooth": "#2b8a3e",
       "local": "#9c36b5", "compact": "#c2255c"}
FIG = "figures"


# ------------------------------------------------------------------ tiny SVG kit
class Plot:
    def __init__(self, w=640, h=360, title="", xlab="", ylab="", xlog=False, ylog=False):
        self.w, self.h, self.title, self.xlab, self.ylab = w, h, title, xlab, ylab
        self.xlog, self.ylog = xlog, ylog
        self.m = (60, 20, 44, 50)  # left, right, top, bottom
        self.series = []
        self.hlines = []
        self.notes = []

    def line(self, xs, ys, color, label=None, width=2.0, dash=None, dots=False):
        self.series.append((list(xs), list(ys), color, label, width, dash, dots))

    def hline(self, y, color, label):
        self.hlines.append((y, color, label))

    def _tx(self, v, lo, hi, log):
        if log:
            v, lo, hi = math.log10(v), math.log10(lo), math.log10(hi)
        return (v - lo) / (hi - lo) if hi > lo else 0.5

    def svg(self, xr=None, yr=None):
        xs = [x for s in self.series for x in s[0]]
        ys = [y for s in self.series for y in s[1]] + [h[0] for h in self.hlines]
        x0, x1 = xr or (min(xs), max(xs))
        y0, y1 = yr or (min(ys), max(ys))
        if not yr and not self.ylog:
            pad = (y1 - y0) * 0.06 or 0.01
            y0, y1 = y0 - pad, y1 + pad
        L, R, Tp, Bt = self.m
        W, H = self.w - L - R, self.h - Tp - Bt
        X = lambda v: L + W * self._tx(v, x0, x1, self.xlog)  # noqa: E731
        Y = lambda v: Tp + H * (1 - self._tx(v, y0, y1, self.ylog))  # noqa: E731
        o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" '
             f'font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="12">',
             f'<rect width="{self.w}" height="{self.h}" fill="#ffffff"/>',
             f'<text x="{L}" y="18" font-size="14" font-weight="600" fill="{INK}">{self.title}</text>']
        for t in _ticks(y0, y1, self.ylog):
            o.append(f'<line x1="{L}" x2="{L + W}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" stroke="{GRID}" stroke-width="1"/>')
            o.append(f'<text x="{L - 6}" y="{Y(t) + 4:.1f}" text-anchor="end" fill="{MUTED}">{_fmt(t)}</text>')
        for t in _ticks(x0, x1, self.xlog):
            o.append(f'<text x="{X(t):.1f}" y="{Tp + H + 16}" text-anchor="middle" fill="{MUTED}">{_fmt(t)}</text>')
        o.append(f'<line x1="{L}" x2="{L + W}" y1="{Tp + H}" y2="{Tp + H}" stroke="{MUTED}" stroke-width="1"/>')
        o.append(f'<text x="{L + W / 2}" y="{self.h - 10}" text-anchor="middle" fill="{MUTED}">{self.xlab}</text>')
        o.append(f'<text x="14" y="{Tp + H / 2}" text-anchor="middle" fill="{MUTED}" transform="rotate(-90 14 {Tp + H / 2})">{self.ylab}</text>')
        for y, c, lab in self.hlines:
            o.append(f'<line x1="{L}" x2="{L + W}" y1="{Y(y):.1f}" y2="{Y(y):.1f}" stroke="{c}" stroke-width="1.5" stroke-dasharray="5 4"/>')
            o.append(f'<text x="{L + W - 4}" y="{Y(y) - 5:.1f}" text-anchor="end" fill="{c}">{lab}</text>')
        for xs_, ys_, c, lab, wd, dash, dots in self.series:
            pts = " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in zip(xs_, ys_))
            da = f' stroke-dasharray="{dash}"' if dash else ""
            if dots:
                for x, y in zip(xs_, ys_):
                    o.append(f'<circle cx="{X(x):.1f}" cy="{Y(y):.1f}" r="4" fill="{c}" stroke="#fff" stroke-width="1"/>')
            if len(xs_) > 1:
                o.append(f'<polyline points="{pts}" fill="none" stroke="{c}" stroke-width="{wd}" stroke-linejoin="round"{da}/>')
        # legend (direct labels would collide with many runs): one row under the title
        lx = L
        seen = set()
        for _, _, c, lab, *_ in self.series:
            if lab and lab not in seen:
                seen.add(lab)
                o.append(f'<rect x="{lx}" y="28" width="10" height="10" rx="2" fill="{c}"/>')
                o.append(f'<text x="{lx + 14}" y="37" fill="{INK}">{lab}</text>')
                lx += 22 + 7 * len(lab)
        o.append("</svg>")
        return "\n".join(o)


def _ticks(lo, hi, log):
    if log:
        out = []
        for e in range(math.floor(math.log10(lo)), math.ceil(math.log10(hi)) + 1):
            for m in (1, 2, 5):
                v = m * 10**e
                if lo <= v <= hi:
                    out.append(v)
        return out
    span = hi - lo
    step = 10 ** math.floor(math.log10(span / 5)) if span > 0 else 1
    for m in (1, 2, 5, 10):
        if span / (step * m) <= 6:
            step *= m
            break
    t = math.ceil(lo / step) * step
    out = []
    while t <= hi + 1e-12:
        out.append(round(t, 10))
        t += step
    return out


def _fmt(v):
    if v == 0:
        return "0"
    if abs(v) >= 1000:
        return f"{v / 1000:g}k"
    return f"{v:g}"


def write_svg(path, plot, **kw):
    with open(path, "w") as fh:
        fh.write(plot.svg(**kw))


# ------------------------------------------------------------------ figures
def fig_convergence(runs, base, d):
    p = Plot(title="Best score against evaluations, every run", xlab="evaluations", ylab="best score (error + quality penalties)")
    for r in runs:
        h = r["history"]
        p.line([x["evals"] for x in h], [x["best"] for x in h], COL[r["preset"]],
               label=r["preset"], width=1.4, dash="4 3" if r["init"] == "seeded" else None)
    p.hline(base["fourier"]["train"]["err"], COL["fourier"], "Fourier error")
    p.hline(base["dct"]["train"]["err"], COL["dct"], "DCT error")
    ys = [x["best"] for r in runs for x in r["history"]]
    write_svg(os.path.join(d, "convergence.svg"), p, yr=(min(ys + [base["dct"]["train"]["err"]]) * 0.97, min(0.32, max(ys))))


def fig_atoms(name, g, d, color):
    """The mother function and a spread of atoms of the family at n = 64."""
    Bm = B.dictionary(g, 64)
    p = Plot(w=640, h=300, title=f"{name}: atoms of the family (64 samples)", xlab="position t", ylab="atoms 1, 2, 5, 12, 30, 62 (stacked)")
    t = np.arange(64) / 64
    picks = [1, 2, 5, 12, 30, 62]
    shades = [color, "#495057", "#868e96", color, "#495057", "#868e96"]
    for k, j in enumerate(picks):
        p.line(t, Bm[:, j] / np.max(np.abs(Bm[:, j])) * 0.45 + (len(picks) - 1 - k) * 1.0, shades[k], width=1.6,
               label=None)
    write_svg(os.path.join(d, f"atoms-{name}.svg"), p, yr=(-0.6, len(picks) - 0.4))


def fig_mother(fams, d):
    p = Plot(w=640, h=300, title="Mother functions psi(u), each scaled to peak 1", xlab="u", ylab="psi(u)")
    u = np.linspace(-4, 4, 801)
    for name, g, color in fams:
        with np.errstate(all="ignore"):
            v = B.ev(g["tree"], u)
        v = v / max(np.max(np.abs(v)), 1e-9)
        p.line(u, v, color, label=name, width=1.8)
    write_svg(os.path.join(d, "mother.svg"), p, yr=(-1.1, 1.1))


def fig_k_curve(fams, d):
    """Held-out error against the number of coefficients kept, mean over the held-out targets of each dimension."""
    test = T.build([7, 8])
    for dim, Ks, nm in ((2, [8, 16, 32, 64, 128, 256, 512, 1024], "2d"), (3, [16, 32, 64, 128, 256, 512, 1024, 2048], "3d")):
        p = Plot(title=f"Held-out error against coefficients kept ({dim}D targets)", xlab="coefficients kept (K)",
                 ylab="relative error", xlog=True, ylog=True)
        allv = []
        for name, g, color in fams:
            errs = []
            cds = {}
            for _, X in test:
                if X.ndim != dim:
                    continue
                n = X.shape[0]
                if n not in cds:
                    cds[n] = B.Coder(B.dictionary(g, n))
                errs.append(cds[n].errors(X, Ks))
            m = np.mean(errs, axis=0)
            allv += list(m)
            p.line(Ks, m, color, label=name, width=2, dots=True)
        write_svg(os.path.join(d, f"k-curve-{nm}.svg"), p, yr=(max(min(allv) * 0.8, 1e-3), max(allv) * 1.2))


def fig_front(runs, d):
    p = Plot(title="Pareto fronts: score against eval cost of psi", xlab="eval cost (rough flops per sample)", ylab="score")
    for r in runs:
        f = sorted(r["front"], key=lambda x: x["cost"])
        p.line([x["cost"] for x in f], [x["score"] for x in f], COL[r["preset"]], label=r["preset"], width=1.2, dots=True)
    ys = [x["score"] for r in runs for x in r["front"]]
    write_svg(os.path.join(d, "fronts.svg"), p, yr=(min(ys) * 0.97, min(0.4, max(ys))))


def pictures(fams, d):
    try:
        from PIL import Image
    except ImportError:
        return []
    X = T.targets2d(7)["battle"]
    K = 96
    tiles = [("target", X)]
    for name, g, _ in fams:
        tiles.append((name, B.Coder(B.dictionary(g, 64)).reconstruct(X, K)))
    lo, hi = X.min(), X.max()
    s = 3
    W = len(tiles) * (64 * s + 8)
    img = Image.new("RGB", (W, 64 * s), (255, 255, 255))
    for k, (_, A) in enumerate(tiles):
        v = np.clip((A - lo) / (hi - lo), 0, 1)
        # hillshade-ish: brightness from height plus a little slope, so craters read
        gy, gx = np.gradient(A)
        shade = np.clip(0.75 * v + 0.25 * (0.5 + 12 * (gx - gy)), 0, 1)
        g8 = (shade * 255).astype(np.uint8)
        im = Image.fromarray(g8, "L").resize((64 * s, 64 * s), Image.NEAREST).convert("RGB")
        img.paste(im, (k * (64 * s + 8), 0))
    path = os.path.join(d, "battle-k96.png")
    img.save(path)
    return [t[0] for t in tiles]


# ------------------------------------------------------------------ the write-up
def load(results):
    """Baselines and runs, every best family and front member re-scored with the current loss, so a fix to a measure
    after a run (the smoothness window, for one) is reflected everywhere in the report."""
    import evolve

    probs = {}

    def P(w):
        k = json.dumps(w, sort_keys=True)
        if k not in probs:
            probs[k] = evolve.problems(w)
        return probs[k]

    base = {nm: evolve.summarize(f(), *P(evolve.PRESETS["fidelity"])) for nm, f in B.SEEDS.items()}
    runs = [json.load(open(p)) for p in sorted(glob.glob(os.path.join(results, "*", "summary.json")))]
    for r in runs:
        tr, te = P(r["weights"])
        r.update({k: v for k, v in evolve.summarize(r["genome"], tr, te).items() if k != "genome"})
        for f in r["front"]:
            ev = tr.evaluate(f["genome"])
            f["score"], f["err"], f["cost"] = ev["score"], ev["err"], ev["cost"]
        me = {"score": r["train"]["score"], "err": r["train"]["err"], "cost": r["train"]["cost"], "describe": r["describe"]}
        r["compact"] = min([f for f in r["front"] if f["score"] <= r["train"]["score"] * 1.01] + [me], key=lambda f: f["cost"])
    return base, runs


def kind_table(entries, test=True):
    """Mean held-out error per target kind (over seeds and both budgets)."""
    kinds = ["map", "crop", "craters", "rift", "quake", "mesa", "battle", "land", "tunnel", "overhang", "arch"]
    rows = []
    for name, s in entries:
        cases = s["test_cases" if test else "train_cases"]
        row = [name]
        for k in kinds:
            v = [e for c, e in cases.items() if c.split("/")[0] == k]
            row.append(f"{np.mean(v):.3f}")
        rows.append(row)
    return ["| family | " + " | ".join(kinds) + " |", "|---" * (len(kinds) + 1) + "|"] + ["| " + " | ".join(r) + " |" for r in rows]


def write(results, presets):
    base, runs = load(results)
    here = os.path.dirname(results)
    d = os.path.join(here, FIG)
    os.makedirs(d, exist_ok=True)
    groups = {}
    for r in runs:
        groups.setdefault((r["preset"], r["init"]), []).append(r)
    best = {}
    for r in runs:
        if r["preset"] not in best or r["train"]["score"] < best[r["preset"]]["train"]["score"]:
            best[r["preset"]] = r
    fams = [("fourier", B.fourier(), COL["fourier"]), ("dct", B.dct(), COL["dct"])]
    fams += [(p, best[p]["genome"], COL[p]) for p in presets if p in best]
    fams_h = fams + [("haar", B.haar(), COL["haar"])]
    fig_convergence(runs, base, d)
    fig_front(runs, d)
    fig_mother(fams, d)
    fig_k_curve(fams_h, d)
    for name, g, c in fams_h:
        fig_atoms(name, g, d, c)
    tiles = pictures(fams, d)

    L = []
    L.append("# Evolved basis families for Landfall's land: results\n")
    L.append("Generated by `python3 evolve.py report` from the runs in `results/`. How the search works: [README.md](README.md).\n")
    L.append("## Baselines\n")
    L.append("| family | train error | held-out error | missing derivatives | spread | log10 cond | eval cost |")
    L.append("|---|---|---|---|---|---|---|")
    for nm in ("fourier", "dct", "haar"):
        s = base[nm]
        L.append(f"| {nm} | {s['train']['err']:.4f} | {s['test']['err']:.4f} | {s['train']['smooth']:.0f} | "
                 f"{s['train']['spread']:.3f} | {s['train']['cond']:.2f} | {s['train']['cost']:.1f} |")
    L.append("")
    L.append("## Every run\n")
    L.append("Error is the mean relative error over the targets and both coefficient budgets; score adds the preset's "
             "quality penalties. Held-out targets are other seeds of the same kinds, never seen by the search.\n")
    L.append("| preset | start | seed | score | train error | held-out error | vs Fourier (held-out) | missing derivs | spread | "
             "log10 cond | cost | generations | evaluations | converged |")
    L.append("|---" * 14 + "|")
    fo = base["fourier"]["test"]["err"]
    for r in sorted(runs, key=lambda r: (list(presets).index(r["preset"]), r["init"], r["seed"])):
        tr, te = r["train"], r["test"]
        L.append(f"| {r['preset']} | {r['init']} | {r['seed']} | {tr['score']:.4f} | {tr['err']:.4f} | {te['err']:.4f} | "
                 f"{(te['err'] / fo - 1) * 100:+.1f}% | {tr['smooth']:.2f} | {tr['spread']:.3f} | {tr['cond']:.2f} | "
                 f"{tr['cost']:.1f} | {r['generations']} | {r['evals']} | {'yes' if r['converged'] else 'no'} |")
    L.append("")
    L.append("## Seeded against random starts (mean over seeds)\n")
    L.append("| preset | start | runs | score | held-out error | missing derivs | spread |")
    L.append("|---|---|---|---|---|---|---|")
    for (p, i), rs in sorted(groups.items(), key=lambda kv: (list(presets).index(kv[0][0]), kv[0][1])):
        f = lambda k, part="train": f"{np.mean([r[part][k] for r in rs]):.4f} ± {np.std([r[part][k] for r in rs]):.4f}"  # noqa: E731
        L.append(f"| {p} | {i} | {len(rs)} | {f('score')} | {f('err', 'test')} | {f('smooth')} | {f('spread')} |")
    L.append("")
    L.append("## The best family of each preset\n")
    for p in presets:
        if p not in best:
            continue
        r = best[p]
        L.append(f"**{p}** (weights {r['weights']}; run `{r['name']}`)\n")
        L.append(f"- `{r['describe']}`")
        L.append(f"- as JavaScript: `psi = (u) => {r['js']}`")
        L.append(f"- train error {r['train']['err']:.4f}, held-out {r['test']['err']:.4f} (Fourier {fo:.4f}, DCT "
                 f"{base['dct']['test']['err']:.4f}); missing derivatives {r['train']['smooth']:.2f}, spread "
                 f"{r['train']['spread']:.3f}, log10 cond {r['train']['cond']:.2f}, cost {r['train']['cost']:.1f}\n")
        c = r["compact"]
        L.append(f"- the cheapest family on the same run's front within 1% of that score (score {c['score']:.4f}, "
                 f"error {c['err']:.4f}, cost {c['cost']:.1f}): `{c['describe']}`\n")
        L.append(f"![atoms of {p}]({FIG}/atoms-{p}.svg)\n")
    L.append("## Held-out error by kind of target (mean over seeds 7, 8 and both budgets)\n")
    L += kind_table([(n, base[n]) for n in ("fourier", "dct", "haar")] + [(p, best[p]) for p in presets if p in best])
    L.append("")
    L.append("## Figures\n")
    L.append(f"![convergence]({FIG}/convergence.svg)\n")
    L.append("Dashed runs started from Fourier, the DCT and Haar; solid runs started from random families.\n")
    L.append(f"![held-out error against K, 2D]({FIG}/k-curve-2d.svg)\n")
    L.append(f"![held-out error against K, 3D]({FIG}/k-curve-3d.svg)\n")
    L.append(f"![mother functions]({FIG}/mother.svg)\n")
    L.append(f"![Pareto fronts]({FIG}/fronts.svg)\n")
    for nm in ("fourier", "dct", "haar"):
        L.append(f"![atoms of {nm}]({FIG}/atoms-{nm}.svg)\n")
    if tiles:
        L.append("Held-out battle-scarred land (seed 7) coded with 96 of 4096 coefficients, left to right: "
                 + ", ".join(tiles) + ".\n")
        L.append(f"![battle at K=96]({FIG}/battle-k96.png)\n")
    with open(os.path.join(here, "RESULTS.md"), "w") as fh:
        fh.write("\n".join(L))
    print("wrote RESULTS.md and", FIG + "/")
