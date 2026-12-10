/* Small statistics helpers for the A/B report (no dependencies). */

export function mean(xs: number[]) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** Sample variance (n - 1). */
export function variance(xs: number[]) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
}

export function quantile(xs: number[], q: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normCdf(z: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z / Math.SQRT2));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-((z / Math.SQRT2) ** 2));
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Welch comparison of a treatment mean vs control: difference, 95% interval, and the probability the treatment is
 * higher (normal approximation of the difference, i.e. the Bayesian read with a flat prior).
 */
export function welch(treat: number[], control: number[]) {
  const n1 = treat.length;
  const n0 = control.length;
  if (n1 < 2 || n0 < 2) return null;
  const diff = mean(treat) - mean(control);
  const se = Math.sqrt(variance(treat) / n1 + variance(control) / n0);
  if (!se) return { diff, low: diff, high: diff, pBeat: diff > 0 ? 1 : diff < 0 ? 0 : 0.5, se };
  return { diff, low: diff - 1.96 * se, high: diff + 1.96 * se, pBeat: normCdf(diff / se), se };
}

/** Lower regularized gamma P(a, x) (series / continued fraction). */
function gammaP(a: number, x: number) {
  if (x <= 0) return 0;
  const lnGa = lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 500; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-12) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - lnGa);
  }
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lnGa) * h;
}

function lnGamma(z: number): number {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < g.length; i++) x += g[i] / (z + i + 1);
  const t = z + g.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Chi-square goodness of fit of observed counts vs planned weights: p-value (sample-ratio check). */
export function srmPValue(observed: number[], weights: number[]) {
  const total = observed.reduce((a, b) => a + b, 0);
  const wsum = weights.reduce((a, b) => a + b, 0);
  if (!total || !wsum || observed.length < 2) return null;
  let chi = 0;
  observed.forEach((o, i) => {
    const e = (total * weights[i]) / wsum;
    if (e > 0) chi += (o - e) ** 2 / e;
  });
  return 1 - gammaP((observed.length - 1) / 2, chi / 2);
}

/** Two-proportion z-test p-value (two-sided). */
export function twoPropP(x1: number, n1: number, x0: number, n0: number) {
  if (!n1 || !n0) return null;
  const p = (x1 + x0) / (n1 + n0);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n0));
  if (!se) return null;
  const z = (x1 / n1 - x0 / n0) / se;
  return 2 * (1 - normCdf(Math.abs(z)));
}

/** Units per arm to detect `delta` on a metric with variance `v` (two-sided 5%, 80% power). */
export function requiredN(v: number, delta: number) {
  if (!(v > 0) || !(delta > 0)) return null;
  return Math.ceil((2 * (1.959964 + 0.841621) ** 2 * v) / delta ** 2);
}
