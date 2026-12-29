// 図の描画。全レイヤーが同じ変換 px = 基準点 + mm × 倍率 を使う。
import { arc, bearingCircle, chartK, parseDMS, toMm } from './geo.js';
import { WIDTHS } from './validate.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (parent, tag, attrs, text) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== undefined) e.textContent = text;
  return parent.appendChild(e);
};
const dm = (min, pos) => `${Math.floor(min / 60)}°${String(min % 60).padStart(2, '0')}′${pos}`;

/** 図形を基準点からの相対mmに変換（倍率・位置に依存しないので一度だけ計算） */
export function buildModel(notice, measurement) {
  const { center, from, radius, deg, end, grid, ref } = notice.geom;
  const k = chartK(parseDMS(measurement.lat1), parseDMS(measurement.lat2), measurement.mm);
  const mm = p => toMm(p, ref, k), q = bearingCircle(center, radius, from, deg);
  const mins = (a, b) => { const r = []; for (let m = Math.round(a * 60); m <= Math.round(b * 60); m++) r.push(m); return r; };
  const line = arc(center, radius, q.azFromCenter, end).map(mm);
  return {
    lats: mins(grid.south, grid.north).map(m => ({ m, y: mm({ lat: m / 60, lon: ref.lon }).y, main: m === Math.round(ref.lat * 60) })),
    lons: mins(grid.west, grid.east).map(m => ({ m, x: mm({ lat: ref.lat, lon: m / 60 }).x, main: m === Math.round(ref.lon * 60) })),
    arc: line, circle: arc(center, radius, 0, 0).map(mm),
    C: mm(center), P: mm(from), Q: mm(q.point), E: line.at(-1),
    span: { y1: mm({ lat: parseDMS(measurement.lat1), lon: ref.lon }).y, y2: mm({ lat: parseDMS(measurement.lat2), lon: ref.lon }).y, measurement },
  };
}

export function draw(svg, model, view, display, vp) {
  svg.replaceChildren();
  const s = view.pxPerMm, X = x => view.x + x * s, Y = y => view.y + y * s;
  const c = display.colors[display.theme], ink = display.theme === 'white' ? '#000' : '#fff', L = display.layers;
  const gw = WIDTHS[display.gridWidth] * s, aw = WIDTHS[display.areaWidth] * s;
  const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(3)} ${Y(p.y).toFixed(3)}`).join('');
  if (model) {
    const x0 = X(model.lons[0].x), x1 = X(model.lons.at(-1).x), y0 = Y(model.lats.at(-1).y), y1 = Y(model.lats[0].y);
    if (L.grid) {
      const g = el(svg, 'g', { id: 'l-grid', stroke: c.grid, fill: 'none' });
      for (const l of model.lats) el(g, 'line', { id: `lat-${l.m}`, x1: x0, x2: x1, y1: Y(l.y), y2: Y(l.y), 'stroke-width': gw * (l.main ? 1.6 : 1) });
      for (const l of model.lons) el(g, 'line', { id: `lon-${l.m}`, x1: X(l.x), x2: X(l.x), y1: y0, y2: y1, 'stroke-width': gw * (l.main ? 1.6 : 1) });
      el(g, 'circle', { id: 'ref-ring', cx: X(0), cy: Y(0), r: 3.7 * s, 'stroke-width': gw });
    }
    if (L.labels) {
      const g = el(svg, 'g', { id: 'l-labels', fill: ink });
      for (const l of model.lats) el(g, 'text', { x: x0 - 8, y: Y(l.y) + 6, 'text-anchor': 'end', 'font-size': l.main ? 21 : 18 }, dm(l.m, 'N'));
      for (const l of model.lons) el(g, 'text', { x: X(l.x), y: y0 - 10, 'text-anchor': 'middle', 'font-size': l.main ? 21 : 18 }, dm(l.m, 'E'));
    }
    if (L.area) {
      const g = el(svg, 'g', { id: 'l-area', stroke: c.area, fill: 'none' });
      if (L.aux) el(g, 'path', { id: 'aux', d: path(model.circle), stroke: '#888', 'stroke-width': .25 * s, 'stroke-dasharray': `${.4 * s} ${1.2 * s}` });
      const dash = { 'stroke-width': aw, 'stroke-dasharray': `${2.6 * s} ${1.3 * s}` };
      el(g, 'path', { id: 'arc', d: path(model.arc), ...dash });
      el(g, 'path', { id: 'bearing', d: path([model.P, model.Q]), ...dash });
      const mark = (id, p, dx, dy, text, anchor = 'start') => {
        el(g, 'circle', { id: `pt-${id}`, cx: X(p.x), cy: Y(p.y), r: .65 * s, fill: c.area, stroke: 'none' });
        el(g, 'text', { x: X(p.x) + dx, y: Y(p.y) + dy, fill: c.area, stroke: display.theme === 'white' ? '#fff' : '#000', 'stroke-width': 4, 'paint-order': 'stroke', 'font-size': 17, 'text-anchor': anchor }, text);
      };
      mark('C', model.C, 9, 22, 'C 中心'); mark('P', model.P, 9, 20, 'P 起点'); mark('Q', model.Q, -8, 24, 'Q 計算点', 'end');
      el(g, 'text', { id: 'east-open', x: X(model.E.x) - 8, y: Y(model.E.y) + 20, fill: c.area, stroke: display.theme === 'white' ? '#fff' : '#000', 'stroke-width': 4, 'paint-order': 'stroke', 'font-size': 17, 'text-anchor': 'end' }, '東端 未確定（陸岸）');
    }
    if (L.points) { // 紙を透かしても点を追えるよう、中心をあけた十字を描く
      const g = el(svg, 'g', { id: 'l-points', stroke: ink, 'stroke-width': .8 * s });
      for (const id of ['C', 'P', 'Q']) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = X(model[id].x), y = Y(model[id].y);
        el(g, 'line', { 'data-pt': id, x1: x + dx * 1.5 * s, y1: y + dy * 1.5 * s, x2: x + dx * 7 * s, y2: y + dy * 7 * s });
      }
    }
    if (L.calib) { // 格子外に置く、海図縮尺の確認用寸法線
      const g = el(svg, 'g', { id: 'l-span', stroke: ink, fill: ink }), x = x1 + 4 * s, { y1: a, y2: b, measurement: m } = model.span;
      el(g, 'line', { id: 'span', x1: x, x2: x, y1: Y(a), y2: Y(b), 'stroke-width': 1.5 });
      for (const y of [a, b]) el(g, 'line', { x1: x - 8, x2: x + 8, y1: Y(y), y2: Y(y), 'stroke-width': 1.5 });
      const cy = (Y(a) + Y(b)) / 2;
      el(g, 'text', { x: x + 18, y: cy, transform: `rotate(-90 ${x + 18} ${cy})`, 'text-anchor': 'middle', 'font-size': 15, stroke: 'none' }, `${m.lat1.slice(0, 5).replace('-', '°')}′～${m.lat2.slice(3, 5)}′ ＝ ${m.mm} mm`);
    }
  }
  if (L.calib) {
    const g = el(svg, 'g', { id: 'l-calib', stroke: ink, fill: ink }), n = 100 * s;
    const hx = 230, hy = vp.h - 52, vx = Math.min(vp.w - 372, 1000), vy = 170;
    const ln = (id, a) => el(g, 'line', { ...(id && { id }), 'stroke-width': 1.5, ...a });
    ln('cal-h', { x1: hx, x2: hx + n, y1: hy, y2: hy }); ln('cal-v', { x1: vx, x2: vx, y1: vy, y2: vy + n });
    for (let i = 0; i <= 100; i += 5) {
      const t = i % 100 === 0 ? 15 : i % 50 === 0 ? 11 : i % 10 === 0 ? 7 : 4, p = i * s;
      ln('', { x1: hx + p, x2: hx + p, y1: hy - t, y2: hy + (i % 100 ? 0 : t) }); ln('', { x1: vx - t, x2: vx + (i % 100 ? 0 : t), y1: vy + p, y2: vy + p });
    }
    const txt = (x, y, t, r) => el(g, 'text', { x, y, 'text-anchor': 'middle', 'font-size': 15, stroke: 'none', ...(r && { transform: `rotate(-90 ${x} ${y})` }) }, t);
    txt(hx + n / 2, hy + 20, '横 100 mm（両端の線の中心間を測る）'); txt(vx + 18, vy + n / 2, '縦 100 mm', true);
  }
}
