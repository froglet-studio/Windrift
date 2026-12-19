"""Target structures for the basis search: Landfall's land, as 2D height fields and 3D fields.

Every target is a numpy array with a name and a kind. The 2D ones are 64 x 64 height fields; the 3D ones are
32 x 32 x 32 truncated signed fields (the deep field's convention: negative is ground, positive is air, the land is
the zero surface). Everything is deterministic for a seed.

The terrain generator is a port of makeTerrain in game/land.js (same hash, same Perlin noise, same mix), so the
"map" and "crop" targets are the land Landfall actually starts from. Craters and rifts use the shapes of craterK and
riftK in the same file (a dip with the spoil thrown onto the rim, a trench with raised lips). The quake ring uses
besselJ0, as the game's ring wave does.
"""
import numpy as np

TAU = 2 * np.pi
M32 = 0xFFFFFFFF


def _hash2(ix, iy, s):
    """land.js hash2: Math.imul arithmetic on 32-bit patterns. ix, iy are non-negative int arrays."""
    ix = ix.astype(np.uint64)
    iy = iy.astype(np.uint64)
    h = (ix * 374761393 + iy * 668265263 + (s * 1442695041 & M32)) & M32
    h = ((h ^ (h >> 13)) * 1274126177) & M32
    return ((h ^ (h >> 16)) & M32).astype(np.float64) / 4294967296.0


def _pnoise(x, y, per, s):
    x0 = np.floor(x)
    y0 = np.floor(y)
    fx = x - x0
    fy = y - y0
    u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    v = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    x0 = x0.astype(np.int64)
    y0 = y0.astype(np.int64)

    def gr(ix, iy, dx, dy):
        a = _hash2(ix % per, iy % per, s) * TAU
        return np.cos(a) * dx + np.sin(a) * dy

    a = gr(x0, y0, fx, fy)
    b = gr(x0 + 1, y0, fx - 1, fy)
    c = gr(x0, y0 + 1, fx, fy - 1)
    d = gr(x0 + 1, y0 + 1, fx - 1, fy - 1)
    top = a + (b - a) * u
    bot = c + (d - c) * u
    return (top + (bot - top) * v) * 1.5


def make_terrain(seed, N=256):
    """Port of land.js makeTerrain: a periodic N x N height field scaled to 0..0.25 (rows are y, columns x)."""
    y, x = np.mgrid[0:N, 0:N].astype(np.float64)
    u = x / N
    v = y / N
    wx = u + 0.045 * _pnoise(u * 3, v * 3, 3, seed + 11)
    wy = v + 0.045 * _pnoise(u * 3, v * 3, 3, seed + 12)
    low = 0.6 * _pnoise(u * 2, v * 2, 2, seed + 1) + 0.4 * _pnoise(wx * 4, wy * 4, 4, seed + 2)
    amp, sm, norm, prev = 1.0, 0.0, 0.0, 1.0
    for o in range(5):
        f = 4 << o
        n = 1 - np.abs(_pnoise(wx * f, wy * f, f, seed + 20 + o))
        n = n * n
        sm = sm + n * amp * prev
        norm += amp
        prev = np.clip(n * 1.5, 0, 1)
        amp *= 0.5
    ridged = sm / norm
    cx = u - 0.5
    cy = v - 0.5
    hill = np.exp(-(cx * cx + cy * cy) / (2 * 0.12 * 0.12))
    m = np.clip(0.45 + 0.55 * low + 0.6 * hill, 0, 1.3)
    h = 0.05 * low + 0.17 * ridged * m * m + 0.075 * hill
    return (h - h.min()) * (0.25 / (h.max() - h.min()))


def besselJ0(x):
    """land.js besselJ0 (Numerical Recipes rational fits)."""
    x = np.asarray(x, dtype=np.float64)
    ax = np.abs(x)
    y = x * x
    small = (57568490574.0 + y * (-13362590354.0 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 + y * -184.9052456))))) / (
        57568490411.0 + y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y))))
    )
    axs = np.maximum(ax, 8.0)
    z = 8 / axs
    yy = z * z
    xx = axs - 0.785398164
    p = 1 + yy * (-0.1098628627e-2 + yy * (0.2734510407e-4 + yy * (-0.2073370639e-5 + yy * 0.2093887211e-6)))
    q = -0.1562499995e-1 + yy * (0.1430488765e-3 + yy * (-0.6911147651e-5 + yy * (0.7621095161e-6 - yy * 0.934935152e-7)))
    big = np.sqrt(0.636619772 / axs) * (np.cos(xx) * p - z * np.sin(xx) * q)
    return np.where(ax < 8, small, big)


# ---------------------------------------------------------------- spell shapes (craterK, riftK of land.js)
def crater(X, Y, cx, cy, r, p, eject=0.8):
    D = r * (0.22 + 0.5 * p)
    s1 = (0.42 * r) ** 2
    s2 = (0.72 * r) ** 2
    d2 = (X - cx) ** 2 + (Y - cy) ** 2
    return -D * np.exp(-0.5 * d2 / s1) + D * eject * (s1 / s2) * np.exp(-0.5 * d2 / s2)


def rift(X, Y, cx, cy, r, p, ang, eject=0.8):
    D = r * (0.2 + 0.42 * p)
    s1 = (0.13 * r) ** 2
    s2 = (0.3 * r) ** 2
    su = (0.75 * r) ** 2
    c, s = np.cos(ang), np.sin(ang)
    along = (X - cx) * c + (Y - cy) * s
    across = -(X - cx) * s + (Y - cy) * c
    env = np.exp(-0.5 * along**2 / su)
    prof = -D * np.exp(-0.5 * across**2 / s1) + D * eject * np.sqrt(s1 / s2) * np.exp(-0.5 * across**2 / s2)
    return env * prof


def quake(X, Y, cx, cy, r, k=40.0):
    d = np.hypot(X - cx, Y - cy)
    return 0.03 * besselJ0(k * d) * np.exp(-0.5 * (d / r) ** 2)


def _grid2(n):
    y, x = np.mgrid[0:n, 0:n].astype(np.float64)
    return x / n, y / n


def _down(H, f):
    n = H.shape[0] // f
    return H.reshape(n, f, n, f).mean(axis=(1, 3))


def targets2d(seed, n=64):
    """The 2D set for one seed: whole map, crop, crater field, rift, quake ring, mesa, battle-scarred land."""
    rng = np.random.default_rng(1000 + seed)
    H = make_terrain(seed, 256)
    X, Y = _grid2(n)
    out = {}
    out["map"] = _down(H, 256 // n)  # the whole periodic map, coarse
    ox, oy = rng.integers(0, 256 - n, size=2)
    crop = H[oy : oy + n, ox : ox + n].copy()  # a piece at full resolution: not periodic
    out["crop"] = crop
    c = np.zeros((n, n))
    for _ in range(3):
        c += crater(X, Y, *rng.uniform(0.2, 0.8, 2), rng.uniform(0.08, 0.2), rng.uniform(0.3, 1))
    out["craters"] = c
    out["rift"] = rift(X, Y, *rng.uniform(0.35, 0.65, 2), rng.uniform(0.25, 0.4), rng.uniform(0.4, 1), rng.uniform(0, np.pi))
    out["quake"] = quake(X, Y, *rng.uniform(0.35, 0.65, 2), rng.uniform(0.2, 0.3), rng.uniform(30, 55))
    d = np.hypot(X - rng.uniform(0.4, 0.6), (Y - rng.uniform(0.4, 0.6)) * rng.uniform(0.7, 1.4))
    out["mesa"] = 0.1 / (1 + np.exp((d - rng.uniform(0.18, 0.3)) / 0.008))  # a flat-topped butte with steep sides
    b = crop.copy()
    for _ in range(3):
        b += crater(X, Y, *rng.uniform(0.15, 0.85, 2), rng.uniform(0.05, 0.12), rng.uniform(0.3, 1))
    b += rift(X, Y, *rng.uniform(0.3, 0.7, 2), rng.uniform(0.15, 0.3), 0.8, rng.uniform(0, np.pi))
    out["battle"] = b  # the land after a fight
    return out


# ---------------------------------------------------------------- 3D: truncated signed fields of the deep land
def _tsdf(f, n, trunc=3.0):
    """Clamp a signed distance (in units of the box) to +-trunc voxels and scale to +-1."""
    t = trunc / n
    return np.clip(f, -t, t) / t


def targets3d(seed, n=32):
    """The 3D set: land as a field, land with a bored tunnel, an undercut cliff, a rock arch. Axes are (y, z, x)."""
    rng = np.random.default_rng(2000 + seed)
    H = make_terrain(seed + 50, 128)
    g = (np.arange(n) + 0.5) / n
    Yc, Zc, Xc = np.meshgrid(g, g, g, indexing="ij")
    hz = _down(H, 128 // n) * 1.6 + 0.3  # land height in the box, 0.3..0.7
    land = Yc - hz[None, :, :]
    out = {"land": _tsdf(land, n)}
    # bore: a capsule along a random heading through the hillside, carved out of the ground
    a = rng.uniform(0, np.pi)
    c, s = np.cos(a), np.sin(a)
    p0 = np.array([0.5, 0.5, 0.5]) + 0.0
    along = (Xc - 0.5) * c + (Zc - 0.5) * s
    perp_x = Xc - 0.5 - along * c
    perp_z = Zc - 0.5 - along * s
    ty = hz.mean() - 0.12
    al = np.clip(along, -0.35, 0.35)
    dist = np.sqrt((Xc - 0.5 - al * c) ** 2 + (Zc - 0.5 - al * s) ** 2 + (Yc - ty) ** 2)
    del p0, perp_x, perp_z
    out["tunnel"] = _tsdf(np.maximum(land, rng.uniform(0.07, 0.1) - dist), n)
    # undercut cliff: a high shelf whose lip overhangs a cut-back face
    shelf = np.maximum(Yc - 0.65, Xc - 0.55)  # ground under y=0.65 and left of x=0.55
    floor = Yc - 0.25
    cut = 0.12 - np.hypot(Yc - 0.45, np.maximum(Xc - 0.42, 0))  # the undercut scooped from the face
    cliff = np.maximum(np.minimum(shelf, floor), cut)
    out["overhang"] = _tsdf(cliff, n)
    # arch: half a torus standing on the floor
    R, rr = rng.uniform(0.22, 0.3), rng.uniform(0.06, 0.09)
    q = np.hypot(np.hypot(Xc - 0.5, Yc - 0.2) - R, Zc - 0.5) - rr
    out["arch"] = _tsdf(np.minimum(q, Yc - 0.2), n)
    return out


def build(seeds, n2=64, n3=32):
    """All targets for the given seeds as a list of (name, array)."""
    out = []
    for s in seeds:
        for k, v in targets2d(s, n2).items():
            out.append((f"{k}/{s}", v))
        for k, v in targets3d(s, n3).items():
            out.append((f"{k}/{s}", v))
    return out
