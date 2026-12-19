# Elephants and people

The reverse of drawing an elephant with Fourier epicycles: two learned functions, one an elephant and one a person,
that still form a basis for closed curves, so a sine wave (or any closed curve) is a sum of spinning elephants and
people. Open `index.html` in a browser.

- `core.js`: the outlines, the trainer (shape loss + the basis certificate as a hinge, Adam on 2 x 49 complex
  Fourier coefficients) and the elephant transform (exact inversion by walking up the frequencies, the divisor
  structure of the dilation lattice).
- `pretrain.js`: trains from circles and writes `pretrained.js`, the state the page opens in.
- `page.html` + `build.js`: the page; `node build.js` inlines core.js and pretrained.js into `index.html`.

The certificate: atoms are psi(kt) for every nonzero integer k. If sum_{|m|>=2} |a_m| < min |a_1 +- a_-1|, the
dilates of psi are a Riesz basis (Neumann series on T = a_1 I + a_-1 J + sum a_m D_m). With elephants on odd speeds
and people on even ones it becomes sum_m max(|aE_m|, |aP_m|) < min(DE, DP). The page explains it in full.

This is the harmonic lattice of `../basis.py` (atom k = psi(A k t)) with a complex psi, trained by gradient instead
of evolved.
