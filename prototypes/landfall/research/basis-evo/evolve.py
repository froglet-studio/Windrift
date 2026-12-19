"""Evolve basis-function families for Landfall's land and compare them with Fourier.

    python3 evolve.py baselines                       score Fourier, DCT and Haar on the train and held-out targets
    python3 evolve.py run --preset smooth --seed 1    one search; writes results/<preset>-<init>-s<seed>/
    python3 evolve.py sweep                           every preset x {seeded, random} x seeds 1..3 (the A/B)
    python3 evolve.py report                          RESULTS.md and the figures, from whatever runs exist

Presets are weights on the qualities (see basis.py). Add your own with --w smooth=0.05 --w spread=0.1 ...
Needs Python 3.9+ and numpy; Pillow is optional (height-map pictures in the report).
"""
import os

for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_v, "1")  # one BLAS thread per worker: the pool is the parallelism

import argparse  # noqa: E402
import json  # noqa: E402
import multiprocessing as mp  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import basis as B  # noqa: E402
import search as S  # noqa: E402
import targets as T  # noqa: E402

TRAIN_SEEDS = [1, 2]
TEST_SEEDS = [7, 8]
PRESETS = {
    # pure fidelity: the K-term error, with a whisper of conditioning so it stays numerically sane
    "fidelity": {"cond": 0.002},
    # smooth: each derivative psi lacks (of the first three) costs as much as 3% error
    "smooth": {"smooth": 0.03, "cond": 0.002},
    # smooth and local: also pay 5% error for atoms that spread over the whole map like Fourier's
    "local": {"smooth": 0.03, "spread": 0.05, "cond": 0.002},
    # compact: locality priced high enough (0.2 x spread) that whole-map waves stop paying for themselves
    "compact": {"smooth": 0.03, "spread": 0.2, "cond": 0.002},
}
RESULTS = os.path.join(HERE, "results")


def problems(weights):
    train = B.Problem(T.build(TRAIN_SEEDS), weights)
    test = B.Problem(T.build(TEST_SEEDS), weights)
    return train, test


def summarize(g, train, test):
    rt, rh = train.evaluate(g), test.evaluate(g)
    return {"genome": g, "describe": B.describe(g), "js": B.js(g["tree"]),
            "train": {k: rt[k] for k in ("score", "err", "smooth", "spread", "cond", "cost")},
            "test": {k: rh[k] for k in ("score", "err")},
            "test_cases": dict(zip(test.case_names, rh["cases"])),
            "train_cases": dict(zip(train.case_names, rt["cases"]))}


def cmd_baselines(args):
    w = parse_weights(args)
    train, test = problems(w)
    out = {}
    for nm, f in B.SEEDS.items():
        out[nm] = summarize(f(), train, test)
        s = out[nm]
        print(f"{nm:8s} train err {s['train']['err']:.4f}  held-out err {s['test']['err']:.4f}  "
              f"smooth {s['train']['smooth']:.2f}  spread {s['train']['spread']:.3f}  cond {s['train']['cond']:.2f}  cost {s['train']['cost']}")
    os.makedirs(RESULTS, exist_ok=True)
    with open(os.path.join(RESULTS, "baselines.json"), "w") as fh:
        json.dump(out, fh, indent=1)


def parse_weights(args):
    w = dict(PRESETS[args.preset])
    for kv in args.w or []:
        k, v = kv.split("=")
        w[k] = float(v)
    return w


def run_one(preset, init, seed, weights, args, pool=None):
    name = f"{preset}-{init}-s{seed}"
    d = os.path.join(RESULTS, name)
    os.makedirs(d, exist_ok=True)
    train, test = problems(weights)
    own = pool is None and args.workers > 1
    if own:
        pool = mp.Pool(args.workers, initializer=S.worker_init, initargs=(train,))
    print(f"[{name}] weights {weights}", flush=True)
    t0 = time.time()
    with open(os.path.join(d, "log.jsonl"), "w") as log:
        srch = S.Search(train, pool=pool, seed=seed, mu=args.mu, lam=args.lam, max_gen=args.gens,
                        patience=args.patience, islands=args.islands, init=init, log=log)
        best = srch.run()
    if own:
        pool.close()
    summ = summarize(best.g, train, test)
    front = sorted(srch.front, key=lambda i: i.cost)
    summ.update({"name": name, "preset": preset, "init": init, "seed": seed, "weights": weights,
                 "evals": srch.evals, "generations": srch.generations, "converged": srch.converged,
                 "seconds": round(time.time() - t0, 1),
                 "front": [{"score": i.score, "err": i.r["err"], "cost": i.cost, "describe": B.describe(i.g),
                            "genome": i.g} for i in front],
                 "history": [{k: h[k] for k in ("gen", "evals", "best", "err", "cost")} for h in srch.history]})
    with open(os.path.join(d, "summary.json"), "w") as fh:
        json.dump(summ, fh, indent=1)
    with open(os.path.join(d, "improvements.jsonl"), "w") as fh:
        for r in srch.improvements:
            fh.write(json.dumps(r) + "\n")
    print(f"[{name}] {'converged' if srch.converged else 'stopped'} after {srch.generations} generations, "
          f"{srch.evals} evaluations, {summ['seconds']:.0f}s", flush=True)
    print(f"[{name}] best score {summ['train']['score']:.4f}  err {summ['train']['err']:.4f}  held-out err "
          f"{summ['test']['err']:.4f}\n   {summ['describe']}", flush=True)
    return summ


def cmd_run(args):
    run_one(args.preset, args.init, args.seed, parse_weights(args), args)


def cmd_sweep(args):
    for preset in args.presets.split(","):
        for init in ("seeded", "random"):
            for seed in range(1, args.seeds + 1):
                if os.path.exists(os.path.join(RESULTS, f"{preset}-{init}-s{seed}", "summary.json")) and not args.force:
                    print(f"skip {preset}-{init}-s{seed} (done)")
                    continue
                w = dict(PRESETS[preset])
                run_one(preset, init, seed, w, args)


def cmd_report(args):
    import report

    report.write(RESULTS, PRESETS)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for nm in ("baselines", "run", "sweep", "report"):
        p = sub.add_parser(nm)
        p.add_argument("--preset", default="smooth", choices=sorted(PRESETS))
        p.add_argument("--w", action="append", help="quality weight, e.g. smooth=0.05 (smooth, spread, cond)")
        p.add_argument("--init", default="random", choices=["random", "seeded"])
        p.add_argument("--seed", type=int, default=1)
        p.add_argument("--seeds", type=int, default=3)
        p.add_argument("--presets", default=",".join(PRESETS))
        p.add_argument("--mu", type=int, default=80, help="population, over all islands")
        p.add_argument("--lam", type=int, default=80, help="children a generation, over all islands")
        p.add_argument("--islands", type=int, default=4)
        p.add_argument("--gens", type=int, default=400)
        p.add_argument("--patience", type=int, default=60)
        p.add_argument("--workers", type=int, default=os.cpu_count() or 1)
        p.add_argument("--force", action="store_true")
    args = ap.parse_args()
    {"baselines": cmd_baselines, "run": cmd_run, "sweep": cmd_sweep, "report": cmd_report}[args.cmd](args)


if __name__ == "__main__":
    main()
