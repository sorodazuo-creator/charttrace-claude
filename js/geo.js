// 計算だけを行うモジュール（画面・保存に依存しない）。角度は度、距離はメートル。
export const WGS84 = { a: 6378137, f: 1 / 298.257223563 };
export const NM = 1852;
const D = Math.PI / 180;

/** "12-34-56.7N" / "123-45-06.7E" を度に変換。曖昧な入力は補完せず例外にする。 */
export function parseDMS(text, axis) {
  const m = /^(\d{1,3})-(\d{2})-(\d{2}(?:\.\d+)?)([NSEW])$/.exec(typeof text === 'string' ? text.trim() : '');
  if (!m) throw new Error(`座標の形式が不正です: ${text}`);
  const [, d, mi, s, h] = m;
  const isLat = h === 'N' || h === 'S';
  if (axis && (axis === 'lat') !== isLat) throw new Error(`緯度・経度の方位が逆です: ${text}`);
  if (+mi >= 60 || +s >= 60) throw new Error(`分・秒は60未満です: ${text}`);
  const v = +d + +mi / 60 + +s / 3600;
  if (v > (isLat ? 90 : 180)) throw new Error(`座標が範囲外です: ${text}`);
  return h === 'S' || h === 'W' ? -v : v;
}

/** 楕円体メルカトル（EPSG:3395） */
export function project({ lat, lon }) {
  const { a, f } = WGS84, e = Math.sqrt(f * (2 - f)), s = Math.sin(lat * D);
  return { X: a * lon * D, Y: a * (Math.atanh(s) - e * Math.atanh(e * s)) };
}

/** 海図の倍率 k（mm / 投影メートル）。緯度差の実測長から求める。 */
export function chartK(lat1, lat2, mm) {
  if (![lat1, lat2, mm].every(Number.isFinite) || mm <= 0) throw new Error('実測長は正の数で入力してください');
  if (lat2 <= lat1) throw new Error('緯度の上限は下限より北にしてください');
  return mm / (project({ lat: lat2, lon: 0 }).Y - project({ lat: lat1, lon: 0 }).Y);
}

/** 基準点からの相対mm。東が右、北が上（画面座標なのでyは下向きが正）。 */
export function toMm(p, ref, k) {
  const a = project(p), b = project(ref);
  return { x: (a.X - b.X) * k, y: (b.Y - a.Y) * k };
}

/** 端末校正: 100 mm線の実測値Lから新しい倍率を返す。 */
export function recalibrate(pxPerMm, measured) {
  if (!Number.isFinite(measured) || measured <= 0) throw new Error('実測値は正の数で入力してください');
  return pxPerMm * 100 / measured;
}

/** 測地線の順計算（Vincenty） */
export function direct(p, azDeg, s) {
  const { a, f } = WGS84, b = a * (1 - f);
  const az = azDeg * D, sa1 = Math.sin(az), ca1 = Math.cos(az);
  const tU1 = (1 - f) * Math.tan(p.lat * D), cU1 = 1 / Math.sqrt(1 + tU1 * tU1), sU1 = tU1 * cU1;
  const s1 = Math.atan2(tU1, ca1), sinA = cU1 * sa1, c2A = 1 - sinA * sinA;
  const u2 = c2A * (a * a - b * b) / (b * b);
  const A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  let sg = s / (b * A), prev, c2m, ss, cs, n = 0;
  do {
    c2m = Math.cos(2 * s1 + sg); ss = Math.sin(sg); cs = Math.cos(sg);
    const ds = B * ss * (c2m + B / 4 * (cs * (-1 + 2 * c2m * c2m) - B / 6 * c2m * (-3 + 4 * ss * ss) * (-3 + 4 * c2m * c2m)));
    prev = sg; sg = s / (b * A) + ds;
  } while (Math.abs(sg - prev) > 1e-13 && ++n < 100);
  c2m = Math.cos(2 * s1 + sg); ss = Math.sin(sg); cs = Math.cos(sg);
  const t = sU1 * ss - cU1 * cs * ca1;
  const lat = Math.atan2(sU1 * cs + cU1 * ss * ca1, (1 - f) * Math.sqrt(sinA * sinA + t * t));
  const lam = Math.atan2(ss * sa1, cU1 * cs - sU1 * ss * ca1);
  const C = f / 16 * c2A * (4 + f * (4 - 3 * c2A));
  const L = lam - (1 - C) * f * sinA * (sg + C * ss * (c2m + C * cs * (-1 + 2 * c2m * c2m)));
  return { lat: lat / D, lon: p.lon + L / D };
}

/** 測地線の逆計算（Vincenty）。{ s, az } を返す。 */
export function inverse(p, q) {
  const { a, f } = WGS84, b = a * (1 - f), L = (q.lon - p.lon) * D;
  const U1 = Math.atan((1 - f) * Math.tan(p.lat * D)), U2 = Math.atan((1 - f) * Math.tan(q.lat * D));
  const s1 = Math.sin(U1), c1 = Math.cos(U1), s2 = Math.sin(U2), c2 = Math.cos(U2);
  let lam = L, prev, n = 0, ss, cs, sg, c2A, c2m;
  do {
    const sl = Math.sin(lam), cl = Math.cos(lam);
    ss = Math.hypot(c2 * sl, c1 * s2 - s1 * c2 * cl);
    if (ss === 0) return { s: 0, az: 0 };
    cs = s1 * s2 + c1 * c2 * cl; sg = Math.atan2(ss, cs);
    const sinA = c1 * c2 * sl / ss; c2A = 1 - sinA * sinA;
    c2m = c2A ? cs - 2 * s1 * s2 / c2A : 0;
    const C = f / 16 * c2A * (4 + f * (4 - 3 * c2A));
    prev = lam;
    lam = L + (1 - C) * f * sinA * (sg + C * ss * (c2m + C * cs * (-1 + 2 * c2m * c2m)));
    if (++n > 200) throw new Error('測地線の計算が収束しません');
  } while (Math.abs(lam - prev) > 1e-13);
  const u2 = c2A * (a * a - b * b) / (b * b);
  const A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  const ds = B * ss * (c2m + B / 4 * (cs * (-1 + 2 * c2m * c2m) - B / 6 * c2m * (-3 + 4 * ss * ss) * (-3 + 4 * c2m * c2m)));
  const az = Math.atan2(c2 * Math.sin(lam), c1 * s2 - s1 * c2 * Math.cos(lam)) / D;
  return { s: b * A * (sg - ds), az: (az + 360) % 360 };
}

/** 円の内側の点Pから方位azに引いた測地線と円周の交点 */
export function bearingCircle(center, radius, from, az) {
  if (inverse(center, from).s >= radius) throw new Error('方位線の起点が円の外側です');
  let lo = 0, hi = 2 * radius;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (inverse(center, direct(from, az, m)).s < radius) lo = m; else hi = m;
  }
  const point = direct(from, az, lo);
  return { point, distance: lo, azFromCenter: inverse(center, point).az };
}

/** 中心から見て方位a0からa1まで時計回りの円弧 */
export function arc(center, radius, a0, a1, step = 0.5) {
  const sweep = ((a1 - a0) % 360 + 360) % 360 || 360, n = Math.ceil(sweep / step);
  return Array.from({ length: n + 1 }, (_, i) => direct(center, a0 + sweep * i / n, radius));
}
