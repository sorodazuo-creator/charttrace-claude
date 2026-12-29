// 入力データと保存データの検証。欠落や不明な値を暗黙に補わず、理由を返す。
import { parseDMS, inverse, NM } from './geo.js';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
export function validDate(s) {
  const m = DAY.exec(s); if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toISOString().slice(0, 10) === s;
}

/** 利用者の数値入力。空欄・0・負数・単位付き・非数は拒否。全角数字は受け付ける。 */
export function parsePositive(text, min = 0, max = Infinity) {
  const s = String(text ?? '').normalize('NFKC').trim();
  if (!/^\d+(\.\d+)?$/.test(s) || !(+s > 0)) throw new Error('正の数だけを入力してください（単位は不要）');
  if (+s < min || +s > max) throw new Error(`mmで、${min}～${max} の範囲で入力してください。${+s * 10 >= min && +s < min ? `${+s} cm なら ${Math.round(+s * 1000) / 100} と入力します。` : ''}`);
  return +s;
}

/** 図形データを検証し、計算用の値 geom を付けて返す。 */
export function readNotice(raw) {
  const errors = [];
  const need = (ok, msg) => { if (!ok) errors.push(msg); return ok; };
  const str = (o, key, name) => need(typeof o?.[key] === 'string' && o[key].trim() !== '', `${name}がありません`);
  const get = (fn, name) => { try { return fn(); } catch (e) { errors.push(`${name}: ${e.message}`); return null; } };
  const point = (a, name) => get(() => {
    if (!Array.isArray(a) || a.length !== 2) throw new Error('緯度・経度の組がありません');
    return { lat: parseDMS(a[0], 'lat'), lon: parseDMS(a[1], 'lon') };
  }, name);

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('図形データではありません');
  need(raw.schema === 'charttrace/1', '対応していないデータ形式です（schema）');
  need(typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) && raw.id !== '__proto__', 'idが不正です');
  need(raw.testOnly === true, 'この版は試験用データ（testOnly: true）だけを扱います');
  for (const [k, n] of [['publisher', '出典'], ['issue', '号'], ['item', '項番号'], ['title', '内容']]) str(raw.source, k, n);
  str(raw.chart, 'number', '海図番号');
  need(raw.chart?.projection === 'mercator', '海図の図法がメルカトルと確認されていません');
  need(raw.chart?.datum === 'WGS84', '海図の測地系がWGS84と確認されていません');
  str(raw, 'kind', '通報種別'); str(raw, 'kindLabel', '通報種別の表示名');
  // 訓練区域は形だけを示すデータ。日付は持たせず、空の一覧で明示させる
  if (raw.kind === 'training-area') need(Array.isArray(raw.dates) && raw.dates.length === 0, '訓練区域のデータに日付は入れられません（dates: []）');
  else need(Array.isArray(raw.dates) && raw.dates.length > 0 && raw.dates.every(d => typeof d === 'string' && validDate(d))
    && new Set(raw.dates).size === raw.dates.length, '適用日が不正です');
  for (const k of ['text', 'unresolved'])
    need(Array.isArray(raw[k]) && raw[k].length > 0 && raw[k].every(s => typeof s === 'string'), `${k === 'text' ? '通報本文' : '未確認事項'}がありません`);

  const a = raw.area ?? {};
  need(a.type === 'arc-and-bearing', '対応していない区域の種類です');
  const center = point(a.center, '円弧中心');
  const from = point(a.bearing?.from, '方位線の起点');
  const unit = new Map([['NM', NM], ['m', 1]]).get(a.radius?.unit);
  need(unit, '半径の単位が不明です（NM または m）');
  need(Number.isFinite(a.radius?.value) && a.radius.value > 0, '半径が不正です');
  const radius = unit * a.radius?.value;
  need(!(radius > 50 * NM), '半径が大きすぎます');
  const deg = a.bearing?.deg, end = a.provisionalEndAzimuth;
  need(Number.isFinite(deg) && deg >= 0 && deg < 360, '方位が不正です（0以上360未満）');
  need(['true', 'unstated'].includes(a.bearing?.reference), '方位の基準が不明、または未対応です');
  need(['north', 'south', 'east', 'west'].includes(a.bearing?.side), '方位線の対象側がありません');
  need(a.bearing?.side === 'north', '対象側は「以北」だけに対応しています');
  need(Number.isFinite(end) && end >= 0 && end < 360, '円弧の暫定終端がありません');
  need(a.closure === 'shoreline', '区域の閉じ方が不明です');
  need(a.boundaryStatus === 'unconfirmed', 'この版は境界未確定（unconfirmed）のデータだけを扱います');

  const g = raw.grid ?? {};
  const edge = (k, ax, n) => get(() => parseDMS(g[k], ax), n);
  const grid = { south: edge('south', 'lat', '格子南端'), north: edge('north', 'lat', '格子北端'), west: edge('west', 'lon', '格子西端'), east: edge('east', 'lon', '格子東端') };
  const ref = point(raw.reference, '基準点');
  const ms = raw.chart?.measurement;
  const measurement = ms === undefined ? null : get(() => readMeasurement(ms), '海図の実測長');

  if (!errors.length) {
    const inside = p => p.lat >= grid.south && p.lat <= grid.north && p.lon >= grid.west && p.lon <= grid.east;
    const whole = v => Math.abs(v * 60 - Math.round(v * 60)) < 1e-6;
    need(Math.abs(grid.south) <= 80 && Math.abs(grid.north) <= 80, '緯度80°を超える範囲は扱えません');
    need(grid.north > grid.south && grid.east > grid.west, '格子の範囲が逆です');
    need(grid.north - grid.south <= 0.5 && grid.east - grid.west <= 0.5, '格子の範囲は30′以内にしてください');
    need(Object.values(grid).every(whole) && whole(ref.lat) && whole(ref.lon), '格子と基準点は1′単位にしてください');
    need(inside(center) && inside(ref) && inside(from), '中心・起点・基準点が格子の範囲外です');
    need(inverse(center, from).s < radius, '方位線の起点が円の外側です');
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { raw, geom: { center, from, radius, deg, end, grid, ref }, measurement };
}

export function readMeasurement(m) {
  const lat1 = parseDMS(m?.lat1, 'lat'), lat2 = parseDMS(m?.lat2, 'lat');
  if (lat2 <= lat1) throw new Error('緯度の上限は下限より北にしてください');
  if (Math.abs(lat1) > 80 || Math.abs(lat2) > 80) throw new Error('緯度80°を超える範囲は扱えません');
  if (typeof m.mm !== 'number' || !(m.mm > 0 && m.mm <= 2000)) throw new Error('実測長(mm)が不正です');
  return { lat1: m.lat1, lat2: m.lat2, mm: m.mm };
}

export const THEMES = {
  white: { grid: ['#000000', '#444444', '#0033aa'], area: ['#ff0000', '#c000c0', '#0050ff'] },
  black: { grid: ['#ffffff', '#ffd000', '#7dff7d'], area: ['#00ffff', '#ff5050', '#ff70ff'] },
};
export const WIDTHS = { std: 0.35, bold: 0.7, triple: 1.05 }; // mm
export const defaultDisplay = () => ({
  theme: 'white', gridWidth: 'std', areaWidth: 'triple',
  colors: { white: { grid: '#000000', area: '#ff0000' }, black: { grid: '#ffffff', area: '#00ffff' } },
  layers: { grid: true, labels: true, area: true, points: true, aux: true, calib: true },
});
export const defaultState = () => ({ v: 1, docId: null, docs: {}, charts: {}, calib: {}, view: null, display: defaultDisplay() });

const SCALE = [1, 30]; // px/mm として受け入れる範囲
const okScale = n => Number.isFinite(n) && n >= SCALE[0] && n <= SCALE[1];
const isObj = o => o !== null && typeof o === 'object' && !Array.isArray(o);

/** 保存データを読む。壊れた部分だけ捨て、捨てた内容を problems で知らせる。 */
export function readState(raw) {
  const s = defaultState(), problems = [];
  if (!isObj(raw) || raw.v !== 1) throw new Error('ChartTrace Claude版の設定ではありません');
  for (const [id, d] of Object.entries(isObj(raw.docs) ? raw.docs : {}))
    try { if (readNotice(d).raw.id !== id) throw 0; s.docs[id] = d; } catch { problems.push(`図形データ ${id}`); }
  if (typeof raw.docId === 'string') s.docId = raw.docId;
  for (const [n, m] of Object.entries(isObj(raw.charts) ? raw.charts : {}))
    try { s.charts[n] = readMeasurement(m); } catch { problems.push(`海図縮尺 ${n}`); }
  for (const [key, c] of Object.entries(isObj(raw.calib) ? raw.calib : {})) {
    if (!isObj(c) || !okScale(c.pxPerMm)) { problems.push('端末校正'); continue; }
    const k = c.check, good = isObj(k) && [k.h, k.v].every(n => Number.isFinite(n) && n > 0) && typeof k.at === 'string';
    s.calib[key] = { pxPerMm: c.pxPerMm, check: good ? { h: k.h, v: k.v, at: k.at } : null };
  }
  const v = raw.view;
  if (isObj(v) && okScale(v.pxPerMm) && [v.x, v.y].every(n => Number.isFinite(n) && Math.abs(n) < 1e4) && typeof v.key === 'string')
    s.view = { pxPerMm: v.pxPerMm, x: v.x, y: v.y, key: v.key, locked: v.locked === true };
  else if (v) problems.push('図の位置');
  const d = raw.display;
  if (isObj(d)) {
    if (THEMES[d.theme]) s.display.theme = d.theme;
    for (const w of ['gridWidth', 'areaWidth']) if (Object.hasOwn(WIDTHS, d[w])) s.display[w] = d[w];
    for (const t of ['white', 'black']) for (const p of ['grid', 'area'])
      if (THEMES[t][p].includes(d.colors?.[t]?.[p])) s.display.colors[t][p] = d.colors[t][p];
    for (const l of Object.keys(s.display.layers)) if (typeof d.layers?.[l] === 'boolean') s.display.layers[l] = d.layers[l];
  }
  return { state: s, problems: [...new Set(problems)] };
}
