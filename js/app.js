import { chartK, parseDMS, recalibrate } from './geo.js';
import { THEMES, defaultState, parsePositive, readMeasurement, readNotice, readState } from './validate.js';
import { buildModel, draw } from './render.js';

const KEY = 'charttrace-claude:v1';
const $ = id => document.getElementById(id), all = q => [...document.querySelectorAll(q)];
const svg = $('chart');
const PREVIEW = document.querySelector('meta[name=ct-preview]') !== null; // 画面確認用の版（オフライン・実寸試験は不可）
const NOMINAL = 132 / 25.4; // iPad Pro 12.9の公称264ppi・2倍表示。未校正時の仮の値で、実寸の根拠にはしない
let state = defaultState(), notice = null, model, step = 0.2, tab = 'show', saveOk = true;

/* ---------- 保存 ---------- */
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); if (!saveOk) dismiss('save'); saveOk = true; }
  catch { saveOk = false; alertBox('save', '設定を保存できません。終了すると、校正や位置が失われます。'); }
}

/* ---------- 注意表示 ---------- */
function alertBox(id, text, label = '確認した', action) {
  dismiss(id);
  const d = document.createElement('div'); d.id = `al-${id}`; d.textContent = text;
  const b = document.createElement('button'); b.textContent = label; b.onclick = () => { dismiss(id); action?.(); };
  d.append(b); $('alerts').append(d);
}
/** 画面内の確認。標準のダイアログは開き方によって使えないため使わない。 */
function ask(text, label) {
  return new Promise(resolve => {
    alertBox('ask', text, 'やめる', () => resolve(false));
    const b = document.createElement('button'); b.className = 'go'; b.textContent = label;
    b.onclick = () => { dismiss('ask'); resolve(editable()); }; // 待つ間に固定されたら実行しない
    $('al-ask').append(b);
  });
}
const dismiss = id => $(`al-${id}`)?.remove();

/* ---------- 表示条件（向き・画面寸法など） ---------- */
function condition() {
  const app = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return [innerWidth >= innerHeight ? '横' : '縦', `${innerWidth}x${innerHeight}`, `画面${screen.width}x${screen.height}`, `x${devicePixelRatio}`, app ? 'アプリ' : 'ブラウザ'].join(' ');
}
const typing = () => document.activeElement?.matches?.('input:not([type=file])');
function checkCondition() {
  if (typing()) return; // 画面キーボードによる一時的な変化は無視
  scrollTo(0, 0);
  const zoom = visualViewport?.scale ?? 1;
  if (Math.abs(zoom - 1) > 0.001) alertBox('zoom', '画面が拡大表示されています。元に戻し、100 mm線を測り直してください。');
  else dismiss('zoom');
  // 位置も倍率も自動では変えない。再確認だけを促す。
  if (condition() !== state.view.key) alertBox('cond', '表示条件（向き・画面の大きさなど）が、校正したときと違います。図の倍率は変えていません。100 mm線を測り直してください。', '校正を開く', () => openTab('cal'));
  else dismiss('cond');
  render();
}

/* ---------- 図形データと位置 ---------- */
const chartNo = () => notice?.raw.chart.number;
const measurement = () => notice && (state.charts[chartNo()] ?? notice.measurement);
function rebuild() {
  const m = measurement();
  model = m ? buildModel(notice, m) : null;
  dismiss('scale'); dismiss('nodoc');
  if (!notice) alertBox('nodoc', '図形データがまだありません。「保存」タブの「図形データを読み込む」から、ファイルを選んでください。校正は先に行えます。', '保存タブを開く', () => openTab('save'));
  else if (model) return;
  else alertBox('scale', `海図 ${chartNo()} の縮尺が未設定のため、図を表示していません。`, '設定する', () => openTab('cal'));
}
function homePosition() {
  if (!model) return;
  const s = state.view.pxPerMm;
  state.view.x = 112 - model.lons[0].x * s; state.view.y = 134 - model.lats.at(-1).y * s;
}
function loadDoc(id) { // 指定がなければ保存済みの最初のデータ、それもなければ「データなし」
  const d = state.docs[id] ?? Object.values(state.docs)[0];
  notice = d ? readNotice(d) : null; state.docId = notice?.raw.id ?? null;
  rebuild();
}
const editable = () => !state.view.locked;
function setScale(pxPerMm) { // 基準点の画面位置を保ったまま倍率だけ変える
  if (!(pxPerMm >= 1 && pxPerMm <= 30)) throw new Error('倍率が扱える範囲を超えます。実測値を確認してください');
  state.view.pxPerMm = pxPerMm; state.view.key = condition();
  state.calib[state.view.key] = { pxPerMm, check: null };
}

/* ---------- 描画 ---------- */
function render() {
  draw(svg, model, state.view, state.display, { w: innerWidth, h: innerHeight });
  const d = state.display, v = state.view, c = state.calib[v.key];
  document.body.classList.toggle('black', d.theme === 'black');
  document.body.classList.toggle('locked', v.locked);
  $('lock').classList.toggle('locked', v.locked);
  $('lock').querySelector('span').textContent = v.locked ? '固定中（2秒長押しで解除）' : '調整中 → 固定する';
  all('[data-edit]').forEach(e => { e.disabled = v.locked; });
  for (const g of ['theme', 'gridWidth', 'areaWidth']) all(`[data-group=${g}] button`).forEach(b => press(b, b.dataset.v === d[g]));
  all('[data-group=step] button').forEach(b => press(b, +b.dataset.v === step));
  all('[data-layer]').forEach(b => press(b, d.layers[b.dataset.layer]));
  for (const p of ['grid', 'area']) $(`sw-${p}`).replaceChildren(...THEMES[d.theme][p].map(col => {
    const b = document.createElement('button'); b.className = 'sw'; b.style.setProperty('--c', col); b.setAttribute('aria-label', `色 ${col}`);
    press(b, d.colors[d.theme][p] === col); b.onclick = () => { d.colors[d.theme][p] = col; commit(); }; return b;
  }));
  const diff = n => { const e = Math.round((n - 100) * 100) / 100; return `${n} mm（${e > 0 ? '＋' : e < 0 ? '−' : '±'}${Math.abs(e)} mm）`; };
  $('cal-status').textContent = !c ? '未校正です。機種の公称値による仮の倍率で表示しています。'
    : !c.check ? '倍率を変更済み。縦横の再測定がまだです。' : `再測定済み：横 ${diff(c.check.h)}、縦 ${diff(c.check.v)}`;
  const pc = Math.round((v.pxPerMm / NOMINAL - 1) * 10000) / 100;
  $('cal-scale').textContent = `現在の倍率：公称値${pc ? `から ${pc > 0 ? '＋' : '−'}${Math.abs(pc).toFixed(2)}%` : 'のまま'}`;
  $('cal-load').hidden = !(state.calib[condition()] && condition() !== v.key);
  $('ms-chart').textContent = chartNo() ?? '（図形データなし）';
  $('t-chart').textContent = chartNo() ?? '図形データなし'; $('t-item').textContent = notice?.raw.source.item ?? ''; $('t-kind').textContent = notice?.raw.kindLabel ?? '';
  $('condition').textContent = `表示条件：${condition()}`;
  for (const i of ['ms-1', 'ms-2', 'ms-mm', 'ms-save', 'doc-select', 'doc-delete']) $(i).disabled = v.locked || !notice;
}
function press(b, on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
function commit() { save(); render(); }

function fillForms() {
  const m = measurement();
  $('ms-1').value = m?.lat1 ?? ''; $('ms-2').value = m?.lat2 ?? ''; $('ms-mm').value = m?.mm ?? '';
  const box = $('tab-info'); box.replaceChildren();
  $('doc-select').replaceChildren(...Object.values(state.docs).map(d => { const o = document.createElement('option'); o.value = d.id; o.textContent = `${d.chart.number} ${d.source.item}`; return o; }));
  if (!notice) { box.textContent = '図形データを読み込むと、ここに通報の内容が出ます。'; return; }
  $('doc-select').value = state.docId;
  const r = notice.raw;
  const add = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; box.append(e); return e; };
  const list = a => { const u = add('ul', ''); for (const t of a) { const li = document.createElement('li'); li.textContent = t; u.append(li); } };
  add('p', '試験用・境界未確定・転記不可', 'warn');
  add('p', `海図 ${r.chart.number}　${r.source.item}`); add('p', r.source.title);
  add('h3', '種別'); add('p', r.kindLabel);
  if (r.kind === 'exercise-cancelled') add('p', '恒久的な区域の新設・消去を示すものではありません。', 'note');
  if (r.kind === 'training-area') add('p', '区域の形だけを示します。演習の有無・中止日・通報が有効かどうかは示しません。最新の水路通報で確認してください。', 'warn');
  if (r.dates.length) add('h3', `対象日（${r.dates.length}日・個別指定）`);
  if (r.dates.length) list(r.dates.map(d => { const [y, mo, da] = d.split('-').map(Number); return `${y}年${mo}月${da}日（${'日月火水木金土'[new Date(Date.UTC(y, mo - 1, da)).getUTCDay()]}）`; }));
  add('h3', '未確認事項'); list(r.unresolved);
  add('h3', '本文'); r.text.forEach(t => add('p', t));
  add('h3', '出典'); list([r.source.publisher, r.source.issue, r.source.cancels, r.source.origin && `出所：${r.source.origin}`, r.source.transcribedFrom, r.chart.confirmedBy].filter(x => typeof x === 'string'));
  add('p', '破線＝未確定の境界、灰色の点線＝作図用の補助円', 'note');
}
function openTab(name) {
  tab = name; document.body.classList.remove('collapsed'); syncPanel();
}
function syncPanel() {
  const c = document.body.classList.contains('collapsed');
  $('toggle-panel').textContent = c ? '操作部を開く' : '操作部を収納'; $('toggle-panel').setAttribute('aria-expanded', !c);
  all('#tabs button').forEach(b => press(b, b.dataset.tab === tab)); all('.tab').forEach(t => t.classList.toggle('on', t.id === `tab-${tab}`));
}

/* ---------- 操作 ---------- */
const attempt = fn => async (...a) => { try { dismiss('err'); await fn(...a); } catch (e) { alertBox('err', e.message, '閉じる'); } };
const edit = fn => attempt(async (...a) => { if (editable()) await fn(...a); });

$('toggle-panel').onclick = () => { document.activeElement?.blur(); document.body.classList.toggle('collapsed'); syncPanel(); };
all('#tabs button').forEach(b => { b.onclick = () => openTab(b.dataset.tab); });
for (const g of ['theme', 'gridWidth', 'areaWidth']) all(`[data-group=${g}] button`).forEach(b => { b.onclick = () => { state.display[g] = b.dataset.v; commit(); }; });
all('[data-group=step] button').forEach(b => { b.onclick = () => { step = +b.dataset.v; render(); }; });
all('[data-layer]').forEach(b => { b.onclick = () => { state.display.layers[b.dataset.layer] = !state.display.layers[b.dataset.layer]; commit(); }; });

all('#nudge button').forEach(b => { b.onclick = edit(() => { const s = state.view.pxPerMm * step; state.view.x += b.dataset.dx * s; state.view.y += b.dataset.dy * s; commit(); }); });
$('recenter').onclick = edit(() => { homePosition(); commit(); });

$('cal-apply').onclick = edit(() => {
  setScale(recalibrate(state.view.pxPerMm, parsePositive($('cal-l').value, 50, 200)));
  $('cal-l').value = $('chk-h').value = $('chk-v').value = ''; // 同じ実測値の二重適用を防ぐ
  commit(); checkCondition();
});
$('chk-save').onclick = edit(() => {
  if (condition() !== state.view.key) throw new Error('表示条件が校正時と違います。先に「この実測値で倍率を補正」を行ってください');
  const h = parsePositive($('chk-h').value, 50, 200), v = parsePositive($('chk-v').value, 50, 200);
  state.calib[state.view.key] = { pxPerMm: state.view.pxPerMm, check: { h, v, at: new Date().toISOString() } };
  $('chk-h').value = $('chk-v').value = ''; commit();
});
all('[data-scale]').forEach(b => { b.onclick = edit(() => { setScale(state.view.pxPerMm * b.dataset.scale); commit(); checkCondition(); }); });
$('cal-load').onclick = edit(() => { const k = condition(); state.view.pxPerMm = state.calib[k].pxPerMm; state.view.key = k; commit(); checkCondition(); });
$('cal-reset').onclick = edit(async () => {
  if (!await ask('この表示条件の端末校正を消し、仮の倍率に戻しますか？', '初期化する')) return;
  delete state.calib[state.view.key]; const k = condition(); delete state.calib[k];
  state.view.pxPerMm = NOMINAL; state.view.key = k; commit(); checkCondition();
});
$('ms-save').onclick = edit(() => {
  const m = readMeasurement({ lat1: $('ms-1').value.trim(), lat2: $('ms-2').value.trim(), mm: parsePositive($('ms-mm').value, 1, 2000) });
  chartK(parseDMS(m.lat1), parseDMS(m.lat2), m.mm);
  const first = !model; state.charts[chartNo()] = m; rebuild(); if (first) homePosition(); commit();
});

const readJson = async input => {
  const f = input.files[0]; input.value = '';
  if (!f) return null;
  if (f.size > 2e6) throw new Error('ファイルが大きすぎます');
  try { return JSON.parse(await f.text()); } catch { throw new Error('ファイルを読み取れません（JSON形式ではありません）'); }
};
$('doc-select').onchange = edit(() => { loadDoc($('doc-select').value); homePosition(); fillForms(); commit(); });
$('doc-file').onchange = edit(async () => {
  const raw = await readJson($('doc-file')); if (!raw) return;
  const { raw: { id } } = readNotice(raw);
  if (state.docs[id] && !await ask('同じidのデータがあります。置き換えますか？', '置き換える')) return;
  state.docs[id] = raw; loadDoc(id); homePosition(); fillForms(); commit();
});
$('doc-delete').onclick = edit(async () => {
  if (!await ask('選択中の図形データを端末から削除しますか？', '削除する')) return;
  delete state.docs[state.docId]; loadDoc(null); homePosition(); fillForms(); commit();
});
$('export').onclick = attempt(async () => {
  const name = `charttrace-claude-settings-${new Date().toISOString().slice(0, 10)}.json`, text = JSON.stringify(state, null, 1);
  const file = new File([text], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') throw e; } return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
});
$('import').onchange = edit(async () => {
  const raw = await readJson($('import')); if (!raw) return;
  const r = readState(raw); if (!await ask('今の設定を、ファイルの内容に置き換えますか？', '置き換える')) return;
  start(r); state.view.locked = false; commit(); checkCondition();
});

/* ---------- 固定 ---------- */
const lock = $('lock'); let hold = 0, justUnlocked = false;
const stopHold = () => { clearTimeout(hold); hold = 0; lock.classList.remove('holding'); };
lock.addEventListener('pointerdown', () => {
  justUnlocked = false; if (!state.view.locked) return;
  stopHold(); lock.classList.add('holding');
  hold = setTimeout(() => { stopHold(); justUnlocked = true; state.view.locked = false; keepAwake(); commit(); }, 2000);
});
for (const e of ['pointerup', 'pointercancel', 'pointerleave']) lock.addEventListener(e, stopHold);
lock.onclick = () => {
  if (justUnlocked) { justUnlocked = false; return; }
  if (state.view.locked) return;
  drag = null; document.activeElement?.blur(); state.view.locked = true; keepAwake(); commit();
};

/* 調整中の1本指ドラッグだけを位置移動に使う */
let drag = null;
svg.addEventListener('pointerdown', e => {
  document.activeElement?.blur();
  if (!editable()) return;
  if (drag || !e.isPrimary) { drag = null; save(); return; } // 2本指は移動に使わない
  drag = { id: e.pointerId, dx: state.view.x - e.clientX, dy: state.view.y - e.clientY }; svg.setPointerCapture(e.pointerId);
});
svg.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id || !editable()) return;
  state.view.x = drag.dx + e.clientX; state.view.y = drag.dy + e.clientY;
  draw(svg, model, state.view, state.display, { w: innerWidth, h: innerHeight });
});
for (const e of ['pointerup', 'pointercancel']) svg.addEventListener(e, () => { if (drag) { drag = null; save(); } });

/* ブラウザ標準のスクロール・拡大・長押しメニューを止める */
document.addEventListener('touchmove', e => { if (e.touches.length > 1 || !e.target.closest?.('.scroll')) e.preventDefault(); }, { passive: false });
for (const t of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick', 'contextmenu', 'dragstart']) document.addEventListener(t, e => { if (!e.target.matches?.('input')) e.preventDefault(); }, { passive: false });
document.addEventListener('wheel', e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

/* 固定中は自動スリープを防ぐ（対応端末のみ） */
let wake = null;
async function keepAwake() {
  try {
    if (state.view.locked && document.visibilityState === 'visible') { if (!wake || wake.released) wake = await navigator.wakeLock.request('screen'); }
    else { await wake?.release(); wake = null; }
  } catch { wake = null; }
}

/* ---------- 起動・復帰 ---------- */
let timer; const later = () => { clearTimeout(timer); timer = setTimeout(checkCondition, 300); };
addEventListener('resize', later); visualViewport?.addEventListener('resize', later); document.addEventListener('focusout', later);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { stopHold(); save(); return; }
  alertBox('resume', 'アプリに戻りました。100 mm線と基準点のずれを確認してください。'); keepAwake(); later();
});

function start({ state: s, problems }) {
  state = s;
  state.view ??= { pxPerMm: state.calib[condition()]?.pxPerMm ?? NOMINAL, key: condition(), x: NaN, y: NaN, locked: false };
  loadDoc(state.docId);
  if (!Number.isFinite(state.view.x)) { state.view.x = 500; state.view.y = 300; homePosition(); }
  fillForms();
  if (problems.length) alertBox('broken', `保存データの一部を読めず、初期値に戻しました：${problems.join('、')}\n校正と位置を確認してください。`);
}

async function boot() {
  let r = { state: defaultState(), problems: [] }, restored = false;
  try { const t = localStorage.getItem(KEY); if (t) { r = readState(JSON.parse(t)); restored = true; } }
  catch { r.problems.push('保存データ全体'); }
  if (PREVIEW && !Object.keys(r.state.docs).length) { const d = await (await fetch('data/sample.json')).json(); r.state.docs[readNotice(d).raw.id] = d; }
  start(r); syncPanel(); commit(); checkCondition(); keepAwake();
  if (restored) alertBox('resume', '前回の設定を復元しました。100 mm線と基準点のずれを確認してください。');
  if (PREVIEW) alertBox('preview', '画面確認用です。見た目と操作だけを確かめてください。紙海図との重ね合わせや実寸の確認には使えません。');
  navigator.storage?.persist?.().catch(() => {});
  document.body.dataset.ready = '1';
  offline();
}

async function offline() {
  const out = $('offline-status');
  if (PREVIEW) { out.textContent = '画面確認用の版です。オフライン起動と、設定の書き出しは使えません。'; $('export').disabled = true; return; }
  if (!('serviceWorker' in navigator)) { out.textContent = '⚠ この開き方ではオフライン起動できません。'; return; }
  const cached = async () => {
    const c = await caches.open(self.CT_CACHE);
    return (await Promise.all(self.CT_ASSETS.map(a => c.match(a)))).every(Boolean);
  };
  const ready = async () => { out.textContent = await cached() ? '✓ オフライン準備完了' : '⚠ オフライン準備が未完了です。通信できる場所で開き直してください。'; };
  try {
    // 通信がないときは更新を確認しない（OSが通信を求める表示を出すのを減らす）
    const reg = !navigator.onLine && navigator.serviceWorker.controller ? null : await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(e => { if (!navigator.serviceWorker.controller) throw e; });
    if (reg) {
      const offer = () => { if (reg.waiting && navigator.serviceWorker.controller) $('apply-update').hidden = false; };
      offer(); reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', offer));
      $('apply-update').onclick = edit(() => {
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
        reg.waiting?.postMessage('apply');
      });
    }
    await navigator.serviceWorker.ready; await ready();
  } catch { out.textContent = '⚠ オフライン準備に失敗しました。通信できる場所で開き直してください。'; }
}

boot().catch(e => alertBox('fatal', `起動できませんでした：${e.message}`, '再読み込み', () => location.reload()));
