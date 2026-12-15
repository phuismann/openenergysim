/** The map file's projection undone (Lambert conformal conic, GRS80, units of 100 m, y down), and a point in rings. */
const A = 6378137;
const F = 1 / 298.257222101;
const E = Math.sqrt(2 * F - F * F);
const RAD = Math.PI / 180;
const [LAT1, LAT2, LAT0, LON0] = [48.67, 53.67, 51, 10.45].map((d) => d * RAD);
const m = (p: number) => Math.cos(p) / Math.sqrt(1 - E * E * Math.sin(p) ** 2);
const t = (p: number) => Math.tan(Math.PI / 4 - p / 2) / ((1 - E * Math.sin(p)) / (1 + E * Math.sin(p))) ** (E / 2);
const N = (Math.log(m(LAT1)) - Math.log(m(LAT2))) / (Math.log(t(LAT1)) - Math.log(t(LAT2)));
const FF = m(LAT1) / (N * t(LAT1) ** N);
const RHO0 = A * FF * t(LAT0) ** N;

export function unprojectMap(x: number, y: number): [number, number] {
  const mx = x * 100;
  const my = -y * 100;
  const rho = Math.hypot(mx, RHO0 - my);
  const tt = (rho / (A * FF)) ** (1 / N);
  let phi = Math.PI / 2 - 2 * Math.atan(tt);
  for (let i = 0; i < 6; i++) {
    const es = E * Math.sin(phi);
    phi = Math.PI / 2 - 2 * Math.atan(tt * ((1 - es) / (1 + es)) ** (E / 2));
  }
  return [(Math.atan2(mx, RHO0 - my) / N + LON0) / RAD, phi / RAD];
}

/** Whether a point lies in flat rings [x, y, x, y, ...], holes counted out (even-odd). */
export function inside(rings: number[][], x: number, y: number): boolean {
  let odd = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
      if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) odd = !odd;
  return odd;
}
