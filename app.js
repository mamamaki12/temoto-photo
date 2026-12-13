// てもとフォト: 写真を端末の外に出さずに編集する（読み込み・編集・保存・書き出しのすべてがこの端末の中）
import { h, add, render, $, toast, uid, download } from './lib.js';
import { initUpdate, updateButton } from './update.js';
import * as S from './state.js';
import { Engine } from './engine.js';
import { effective, LOOKS } from './presets.js';
import { geoParams, outToSrc, srcToOut, outputSize } from './geometry.js';
import { autoAdjust, histogram } from './auto.js';
import { readExif, readTiffExif } from './exif.js';
import { isRawName } from './raw.js';
import {
  LAYOUTS,
  GRID_ASPECTS,
  MAX_GRID,
  defaultGrid,
  layoutById,
  cellRects,
  coverSource,
  gridSize,
  drawGrid,
  hitCell,
  hitDivider,
  dividerRange,
  gridMetrics,
  cellEdges,
} from './grid.js';
import { applyRetouch } from './retouch.js';
import {
  warpStroke,
  warpProtect,
  warpProtectBox,
  WARP_MAP_N,
  WARP_SHAPE,
  LIP_COLORS,
  NOSE_POINTS,
} from './brushfx.js';
import { applyPortrait, portraitActive, tintSkin, PORTRAIT } from './portrait.js';
import {
  ensureSkinSeg,
  skinSegFor,
  findMouth,
  findEyes,
  findFaceAt,
  personMap,
  warmPersonSeg,
  personSeg,
  faceSeg,
  skinSeg,
  segFailedSince,
  releaseSkinSeg,
} from './skinseg.js';
import { compose, layout } from './compose.js';
import { monotoneSpline } from './curves.js';
import * as db from './db.js';
import { slider, chips, colorPicker, toggle, fmtBytes } from './ui.js';
import { ctx2d, imageData, COLOR_SPACE } from './color.js';
import { exportFull, precomputeLowlight } from './fullres.js';
import { lowMemory } from './cores.js';
import { CALC, HQ_FMT } from './calc-version.js';
import { holdScreen } from './wakelock.js';
import { makeEta, fmtEta } from './eta.js';
import {
  lowlightActive,
  lowlightOptions,
  withoutLowlight,
  enhanceCanvas,
} from './restoration-photo.js';
import { planTone } from './restoration-lowlight.js';
import { TonePreviewGL } from './tone-gl.js';
import {
  deblurActive,
  deblurAmount,
  deblurDenoise,
  deblurResidualFor,
  finishCanvas,
  releaseDeblur,
} from './deblur-photo.js';
import { bokehActive } from './bokeh.js';
import { bokehSource, bokehFromSource, bokehCanvas } from './bokeh-photo.js';
import { crispActive, crispAmount } from './crisp.js';
import { crispMapFor, crispCanvas } from './crisp-photo.js';
import { tilesNeeded, wholeCovers } from './wholeai.js';
import {
  applyFaceAI,
  autoPick,
  remergeFaces,
  detectFaces,
  faceaiActive,
  faceaiAmount,
  faceaiKey,
  faceaiWhole,
  faceThumb,
  facesFromPhoto,
  guessPerson,
  loadPeople,
  loadPending,
  matchFace,
  releaseFaceRec,
  savePeople,
  savePending,
  wholeCanvas,
  wholeResidual,
} from './face-photo.js';
import { LIBRAW_RE, decodeLibRaw, developToCanvas, pixelSource } from './rawlib.js';
import { prepareLin } from './rawdev.js';

const app = $('#app');
const MAX_PIXELS = 16_700_000; // iPhone の Safari が扱える Canvas の上限（約1,670万画素）に合わせる
const MAX_SIDE = 8192;
const VERSION = '1.36.13'; // 画面の「情報」に出す（古い版が表示されていないかの確認用）
const PREVIEW_MAX = 2048;
const ZOOM_MAX = 4096; // 拡大表示のときに描く長辺の上限
// 道具は、写真加工アプリのように、下（パソコンでは左）の列で種類（カテゴリ）を選び、その中の項目（リップ・鼻筋など）を選ぶ。
// 項目は「道具」か「道具:種類」（顔の道具のリップなど）。項目を選ぶと、写真を大きく出して、下にその項目のスライダーだけを出す
// [種類の id, アイコン（UI_ICON の名前）, 名前, 項目]
const GROUPS = [
  ['raw', 'raw', 'RAW', ['raw']], // RAW を開いたときだけ
  ['quick', 'quick', 'おまかせ', ['looks', 'auto', 'faceai']],
  [
    'face',
    'face',
    '顔',
    ['skin', 'eyes:eyes', 'eyes:lip', 'eyes:nose', 'eyes:teeth', 'eyes:gaze', 'shape', 'wrinkle'],
  ],
  ['adjust', 'adjust', '調整', ['light', 'color', 'hsl', 'curves', 'grade', 'detail', 'effects']],
  ['part', 'part', '部分', ['local', 'dodge:dodge', 'dodge:burn', 'heal', 'hide']],
  ['frame', 'frame', 'フレーム', ['frame']],
];
const TOOL_LABEL = {
  raw: 'RAW',
  looks: 'フィルター',
  auto: '自動補正',
  faceai: '顔 AI',
  light: 'ライト',
  color: 'カラー',
  hsl: 'HSL',
  curves: 'カーブ',
  grade: 'グレーディング',
  detail: 'ディテール',
  effects: '効果',
  local: '部分補正',
  skin: '美肌',
  shape: '形',
  eyes: '顔',
  dodge: '明暗',
  wrinkle: 'しわ取り',
  heal: '修復',
  hide: 'モザイク',
  frame: 'フレーム',
}; // 写真の情報は道具ではないので「⋯」メニューから（openInfo）
const ITEM_LABEL = {
  'eyes:eyes': '目元',
  'eyes:lip': 'リップ',
  'eyes:nose': '鼻筋',
  'eyes:teeth': '歯',
  'eyes:gaze': '目線',
  'dodge:dodge': '明るく',
  'dodge:burn': '暗く',
  shape: '輪郭',
};
const itemLabel = (it) => ITEM_LABEL[it] || TOOL_LABEL[it];
const itemTool = (it) => it.split(':')[0];
/** 項目のアイコン（線の絵。24×24） */
const ITEM_ICON = {
  raw: '<circle cx="12" cy="12" r="8"/><path d="M12 4l3 7M20 12l-7 3M12 20l-3-7M4 12l7-3"/>',
  looks:
    '<circle cx="9" cy="9" r="5"/><circle cx="15" cy="9" r="5"/><circle cx="12" cy="15" r="5"/>',
  auto: '<path d="M4 20 15 9M13 7l4 4"/><path d="M18 3l.7 1.6 1.6.7-1.6.7L18 7.6l-.7-1.6-1.6-.7 1.6-.7zM8 3l.5 1.1 1.1.5-1.1.5L8 6.2l-.5-1.1-1.1-.5 1.1-.5z"/>',
  faceai:
    '<circle cx="11" cy="13" r="7"/><circle cx="8.5" cy="12" r=".6"/><circle cx="13.5" cy="12" r=".6"/><path d="M8.5 15.5c1.4 1.2 3.6 1.2 5 0"/><path d="M19 2l.7 1.6 1.6.7-1.6.7L19 6.6l-.7-1.6-1.6-.7 1.6-.7z"/>',
  skin: '<circle cx="12" cy="12" r="8"/><path d="M8.5 14.5c1 1.2 2.2 1.8 3.5 1.8s2.5-.6 3.5-1.8"/><circle cx="9" cy="10" r=".6"/><circle cx="15" cy="10" r=".6"/>',
  'eyes:eyes':
    '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  'eyes:lip':
    '<path d="M3 12c3-4 5-5 7-3.6 1-.8 1.4-.9 2-.9s1 .1 2 .9C16 7 18 8 21 12c-3 4-6 6-9 6s-6-2-9-6z"/><path d="M3 12h18"/>',
  'eyes:nose':
    '<path d="M12 3c0 6-1 9-4 12.5 0 2 2 3 4 3s4-1 4-3C13 12 12 9 12 3"/><path d="M9 18c-.8 0-1.5-.6-1.5-1.5M15 18c.8 0 1.5-.6 1.5-1.5"/>',
  'eyes:teeth':
    '<path d="M7 4c-2 0-3 2-3 4 0 3 1.5 4 2 7 .4 3 1 5 2 5s1.4-2 2-4c.4-1.3 1.6-1.3 2 0 .6 2 1 4 2 4s1.6-2 2-5c.5-3 2-4 2-7 0-2-1-4-3-4-2 0-3 1-5 1S9 4 7 4z"/>',
  'eyes:gaze':
    '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="14" cy="12" r="2.6"/><path d="M5.5 12h3"/>',
  shape: '<path d="M6 5c0 7 2 13 6 15 4-2 6-8 6-15"/><path d="M2.5 11l2.5 1M21.5 11l-2.5 1"/>',
  wrinkle: '<path d="M4 8c3-2 5 2 8 0s5 2 8 0M4 13c3-2 5 2 8 0s5 2 8 0"/><path d="M5 19h14"/>',
  light:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  color: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
  hsl: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="7" cy="17" r="1.8"/>',
  curves: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M5 19C10 18 9 6 19 5"/>',
  grade: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16"/>',
  detail: '<path d="M12 3 3 20h18z"/><path d="M12 9v6"/>',
  effects:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><ellipse cx="12" cy="12" rx="6" ry="4.5"/>',
  local: '<circle cx="12" cy="12" r="8" stroke-dasharray="3 2.5"/><circle cx="12" cy="12" r="3"/>',
  'dodge:dodge':
    '<circle cx="12" cy="12" r="7"/><path d="M12 5a7 7 0 0 1 0 14z" fill="currentColor"/>',
  'dodge:burn': '<path d="M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5z"/>',
  heal: '<rect x="3" y="9" width="18" height="6" rx="3" transform="rotate(-45 12 12)"/><path d="M11 11h.01M13 13h.01M11 13h.01M13 11h.01"/>',
  hide: '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16"/>',
  frame:
    '<rect x="3" y="3" width="18" height="18" rx="1.5"/><rect x="7" y="7" width="10" height="10"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
};
/** 種類（おまかせ・顔…）と見出し・下のバーのボタンのアイコン（線の絵。24×24。文字の記号は端末によって絵文字になったり小さかったりするので使わない） */
const UI_ICON = {
  quick:
    '<path d="M11 4l1.9 4.9 4.9 1.9-4.9 1.9L11 17.6l-1.9-4.9L4.2 10.8l4.9-1.9z"/><path d="M18.5 14.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z"/>',
  face: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5c1 1.3 2.2 1.9 3.5 1.9s2.5-.6 3.5-1.9"/><circle cx="9" cy="10.3" r=".8" fill="currentColor" stroke="none"/><circle cx="15" cy="10.3" r=".8" fill="currentColor" stroke="none"/>',
  adjust:
    '<path d="M4 7h8M18 7h2M4 12h3M13 12h7M4 17h10M20 17h0"/><circle cx="15" cy="7" r="2.2"/><circle cx="8" cy="12" r="2.2"/><circle cx="17" cy="17" r="2.2"/>',
  part: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/>',
  frame:
    '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M3.5 16.5l4.5-4.5 4 4 3-3 5.5 5.5"/><circle cx="15.5" cy="8.5" r="1.5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r=".9" fill="currentColor" stroke="none"/>',
  raw: '<circle cx="12" cy="12" r="8"/><path d="M12 4l3 7M20 12l-7 3M12 20l-3-7M4 12l7-3"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  undo: '<path d="M8.5 13.5L4 9l4.5-4.5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="M15.5 13.5L20 9l-4.5-4.5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  compare:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
  more: '<circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  export:
    '<path d="M12 3.5v12M7.5 11 12 15.5l4.5-4.5M4.5 15.5v2.5A2.5 2.5 0 0 0 7 20.5h10a2.5 2.5 0 0 0 2.5-2.5v-2.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15"/>',
  grid: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M12 3.5v17M3.5 12h8.5"/>',
  margin:
    '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><rect x="7.5" y="7.5" width="9" height="9" rx="1"/>',
  photo:
    '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 15.5l4.5-4 4 3.5 3-2.5 5.5 4.5"/><circle cx="15.5" cy="9.5" r="1.3"/>',
  // スマホでボタンの文字の代わりに出すアイコン（iconize）
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/><path d="M10 11v5M14 11v5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  paste:
    '<rect x="5" y="5" width="14" height="15.5" rx="2"/><path d="M9 5V3.5h6V5M9 11h6M9 15h4"/>',
  duplicate:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5M14 11.5v5M11.5 14h5"/>',
  reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/>',
  dropper:
    '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3l-2 2-3-3z"/><path d="M14.5 7.5L6 16l-1 3.5 3.5-1L17 10"/>',
  swap: '<path d="M7 7.5h12.5M16 4l3.5 3.5L16 11"/><path d="M17 16.5H4.5M8 13l-3.5 3.5L8 20"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.8"/>',
  checkall: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12.5l3 3 5-6"/>',
  upload:
    '<path d="M12 15.5v-12M7.5 8 12 3.5 16.5 8M4.5 15.5v2.5A2.5 2.5 0 0 0 7 20.5h10a2.5 2.5 0 0 0 2.5-2.5v-2.5"/>',
  personplus:
    '<circle cx="10" cy="8" r="3.5"/><path d="M3.5 19.5c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5M18.5 8v6M15.5 11h6"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
};
const iconCache = new Map();
function svgIcon(key, body) {
  if (!iconCache.has(key))
    iconCache.set(
      key,
      new DOMParser().parseFromString(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">${body || ''}</svg>`,
        'image/svg+xml',
      ).documentElement,
    );
  return document.importNode(iconCache.get(key), true);
}
/** 項目のアイコンの SVG（アプリの中の決まった絵だけ） */
const itemIcon = (it) => svgIcon(`item:${it}`, ITEM_ICON[it]);
/** 種類・ボタンのアイコンの SVG */
const uiIcon = (k) => svgIcon(`ui:${k}`, UI_ICON[k]);
/**
 * 文字のボタンを、スマホ（幅 640px 以下・指で使う端末）ではアイコン（と 2〜4 文字の short）だけで見せる。
 * 元の文字は消さずに見えない形で残し（読み上げ・テスト用。textContent も変わらない）、名前は aria-label と title に。
 * short はCSS の ::after で出す（読み上げには入れない）。パソコンでは今までどおり文字だけ
 */
function iconize(el, icon, short = null) {
  const text = el.textContent.trim();
  const ic = uiIcon(icon);
  ic.classList.add('ib-ic');
  el.replaceChildren(ic, h('span', { class: 'lbl' }, ...el.childNodes));
  el.classList.add('ib');
  if (short) el.dataset.short = short;
  if (el.tagName === 'BUTTON' && !el.hasAttribute('aria-label'))
    el.setAttribute('aria-label', text);
  if (!el.title) el.title = text;
  return el;
}
/** 1 人あたりの本人の写真の上限（多いほど目元・歯並びが本人に近づく。1 枚あたり顔 1 つに約 0.3 秒） */
const MAX_REFS = 40;
let refsBusy = false; // 本人の写真を読み込み中（同時に 2 回は足さない）
const TOOLS = Object.keys(TOOL_LABEL);
const groupOf = (tool) => GROUPS.find((g) => g[3].some((it) => itemTool(it) === tool));
const groupTools = (items) => [...new Set(items.map(itemTool))];
/** 最初から隠しておく道具（「⋯」メニューの「表示する道具を選ぶ」で出せる。隠しても、写真に当てた編集はそのまま） */
const DEFAULT_HIDDEN = ['light', 'color', 'hsl', 'curves', 'grade', 'detail', 'effects', 'local'];
const hiddenTools = () => {
  const v = prefs.get('hiddenTools', DEFAULT_HIDDEN);
  return Array.isArray(v) ? v : DEFAULT_HIDDEN;
};
/** スペシャリストモード: 隠した道具も全部出す */
const specialist = () => prefs.get('specialist', false) === true;
/** 今見せる道具（RAW は RAW を開いたときだけ）。全部隠されていたら、フィルターだけは見せる */
function shownTools(raw) {
  const hid = specialist() ? [] : hiddenTools();
  const list = TOOLS.filter((t) => !hid.includes(t) && (t !== 'raw' || raw));
  return list.length ? list : ['looks'];
}
/** 今見せる種類と、その中の項目 */
const shownGroups = (raw) => {
  const sh = shownTools(raw);
  return GROUPS.map(([g, icon, label, items]) => [
    g,
    icon,
    label,
    items.filter((it) => sh.includes(itemTool(it))),
  ]).filter((x) => x[3].length);
};
const prefs = {
  get(k, d) {
    try {
      const v = localStorage.getItem(`temoto:${k}`);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(`temoto:${k}`, JSON.stringify(v));
    } catch {
      /* 保存できない環境 */
    }
  },
};

// ── 画面の色（自動＝端末の設定に合わせる／ライト／ダーク） ──
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
const THEMES = [
  ['auto', '自動'],
  ['light', 'ライト'],
  ['dark', 'ダーク'],
];
const DEFAULT_THEME = 'dark'; // はじめは黒い画面（写真が引き立つ）。自動・ライトにも切り替えられる
function applyTheme() {
  const t = prefs.get('theme', DEFAULT_THEME);
  const dark = t === 'dark' || (t === 'auto' && darkMQ.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#000000'); // 見出しはライトでも黒
}
const isDark = () => document.documentElement.dataset.theme === 'dark';
function setTheme(t) {
  prefs.set('theme', t);
  applyTheme();
  if (E) {
    buildPanel();
    requestRender();
  } else if (GR) gridPanel();
}
darkMQ.addEventListener?.('change', () => {
  if (prefs.get('theme', DEFAULT_THEME) === 'auto') setTheme('auto');
});
/** 画面の色のアイコン（押すたびに 自動 → ライト → ダーク → 自動 … と切り替える） */
// アイコンは絵で描く（文字の記号は端末によって小さかったり絵文字になったりする）
const SVG_NS = 'http://www.w3.org/2000/svg';
const THEME_SVG = {
  auto: [
    ['circle', { cx: 12, cy: 12, r: 8, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }],
    ['path', { d: 'M12 4a8 8 0 0 1 0 16z', fill: 'currentColor' }],
  ],
  light: [
    ['circle', { cx: 12, cy: 12, r: 4, fill: 'currentColor' }],
    [
      'path',
      {
        d: 'M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
      },
    ],
  ],
  dark: [
    ['path', { d: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z', fill: 'currentColor' }],
  ],
};
function themeSvg(t) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'theme-svg');
  for (const [tag, attrs] of THEME_SVG[t]) {
    const e = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    svg.append(e);
  }
  return svg;
}
const themeName = (t) => THEMES.find(([k]) => k === t)[1];
const nextTheme = (t) => THEMES[(THEMES.findIndex(([k]) => k === t) + 1) % THEMES.length][0];
function themeButton({ withLabel = false } = {}) {
  const icon = h('span', { class: 'theme-icon', 'aria-hidden': 'true' });
  const label = h('span', { class: 'theme-label lbl' });
  const b = h(
    'button',
    {
      type: 'button',
      class: withLabel ? 'theme-cycle labeled ib' : 'theme-cycle',
      onclick: () => {
        const t = nextTheme(prefs.get('theme', DEFAULT_THEME));
        setTheme(t);
        sync();
        toast(`画面の色: ${themeName(t)}${t === 'auto' ? '（端末の設定に合わせる）' : ''}`);
      },
    },
    icon,
    withLabel ? label : null,
  );
  function sync() {
    const t = prefs.get('theme', DEFAULT_THEME);
    icon.replaceChildren(themeSvg(t));
    label.textContent = `画面の色: ${themeName(t)}`;
    const tip = `画面の色: ${themeName(t)}（押すと${themeName(nextTheme(t))}に）`;
    b.setAttribute('aria-label', tip);
    b.title = tip;
    b.dataset.theme = t;
    if (withLabel) b.dataset.short = themeName(t);
  }
  sync();
  return b;
}

let E = null; // 編集中の写真

// ───────────────────────── 読み込み ─────────────────────────
async function decode(blob) {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    // createImageBitmap が対応していない形式は <img> 経由で
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      return await createImageBitmap(img);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}
/** 大きすぎる写真は、端末が扱える大きさに縮める */
function workSize(w, hgt, maxTex = MAX_SIDE) {
  const s = Math.min(
    1,
    Math.sqrt(MAX_PIXELS / (w * hgt)),
    Math.min(MAX_SIDE, maxTex) / Math.max(w, hgt),
  );
  return { w: Math.max(1, Math.floor(w * s)), h: Math.max(1, Math.floor(hgt * s)), scaled: s < 1 }; // 切り捨てて、上限を超えないように
}
function toCanvas(src, w, hgt) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  ctx2d(c).drawImage(src, 0, 0, w, hgt);
  return c;
}
/** 高画質で縮める（一度に半分より小さくすると細部がつぶれるので、半分ずつ段階的に） */
function shrink(src, w, hgt) {
  let cur = src;
  let cw = src.width;
  let ch = src.height;
  do {
    const nw = Math.max(w, Math.round(cw / 2));
    const nh = Math.max(hgt, Math.round(ch / 2));
    const c = document.createElement('canvas');
    c.width = nw;
    c.height = nh;
    const ctx = ctx2d(c);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, nw, nh);
    if (cur !== src) {
      cur.width = 0;
      cur.height = 0;
    } // 途中の Canvas のメモリをすぐ返す
    cur = c;
    cw = nw;
    ch = nh;
  } while (cw !== w || ch !== hgt);
  return cur;
}
/**
 * 写真一覧の見本。一覧は正方形に切り取って大きく（スマホの 1 列なら画面の幅いっぱい）出すので、
 * 短い辺を 1080px にして、高解像度の画面でもぼやけないように
 */
const THUMB_SHORT = 720;
const THUMB_LONG = 1440;
const THUMB_V = 2;
const thumbScale = (w, hgt) =>
  Math.min(1, THUMB_SHORT / Math.min(w, hgt), THUMB_LONG / Math.max(w, hgt));
async function thumbBlob(src) {
  const s = thumbScale(src.width, src.height);
  const w = Math.max(1, Math.round(src.width * s));
  const hgt = Math.max(1, Math.round(src.height * s));
  const c = s < 1 ? shrink(src, w, hgt) : toCanvas(src, w, hgt);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
}
const isImage = (f) =>
  f &&
  (f.type.startsWith('image/') ||
    /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp)$/i.test(f.name || '') ||
    isRawName(f.name));
const ACCEPT =
  'image/*,.dng,.cr2,.cr3,.crw,.nef,.nrw,.arw,.srf,.sr2,.raf,.orf,.rw2,.pef,.srw,.3fr,.fff,.iiq,.erf,.mef,.mos,.kdc,.dcr,.x3f,.tif,.tiff';

/** 向き（Exif の Orientation）に合わせて回した Canvas を作る */
function orientCanvas(img, o) {
  if (!o || o === 1) return img;
  const w = img.width;
  const hgt = img.height;
  const swap = o >= 5;
  const c = document.createElement('canvas');
  c.width = swap ? hgt : w;
  c.height = swap ? w : hgt;
  const x = ctx2d(c);
  const T = {
    2: [-1, 0, 0, 1, w, 0],
    3: [-1, 0, 0, -1, w, hgt],
    4: [1, 0, 0, -1, 0, hgt],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, hgt, 0],
    7: [0, -1, -1, 0, hgt, w],
    8: [0, -1, 1, 0, 0, w],
  }[o];
  if (T) x.setTransform(...T);
  x.drawImage(img, 0, 0);
  img.close?.();
  return c;
}

/**
 * RAW を開く。DNG は RAW データから現像、ほかはファイルの中の JPEG を使う（重い処理は Worker で）
 * @returns {Promise<{image: ImageBitmap|HTMLCanvasElement, info: object}>}
 */
async function decodeRawBlob(blob, name) {
  const buffer = await blob.arrayBuffer();
  // キヤノン・ニコン・ソニーなどは LibRaw で RAW データから現像する（編集中は半分の大きさ。書き出しで元の大きさに）。
  // 現像できないとき（対応していない機種・メモリ不足など）は、これまでどおりカメラが入れた JPEG を使う
  if (LIBRAW_RE.test(name || '')) {
    try {
      const r = await decodeLibRaw(buffer, { half: true });
      prepareLin(r.lin, r.fullW);
      return {
        image: developToCanvas(r.lin, S.defaultState().raw),
        lin: r.lin,
        info: {
          kind: 'libraw',
          format: (name.match(/\.([^.]+)$/)?.[1] || '').toUpperCase(),
          model: r.model,
          fullW: r.fullW,
          fullH: r.fullH,
        },
      };
    } catch (e) {
      console.warn('LibRaw で現像できなかったので、カメラの JPEG を使います', e);
    }
  }
  let r;
  let worker = null;
  try {
    worker = new Worker(new URL('./raw-worker.js', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  if (worker) {
    r = await new Promise((res, rej) => {
      worker.onmessage = (e) => {
        worker.terminate();
        if (e.data.ok) res(e.data);
        else rej(new Error(e.data.error));
      };
      worker.onerror = () => {
        worker.terminate();
        rej(new Error('worker'));
      };
      worker.postMessage({ buffer, name, maxPixels: MAX_PIXELS }, [buffer]);
    });
  } else {
    const { decodeRaw } = await import('./raw.js');
    const d = decodeRaw(buffer, { name, maxPixels: MAX_PIXELS });
    r =
      d.kind === 'raw'
        ? d
        : {
            ...d,
            jpegs: d.previews
              .slice(0, 3)
              .map((p) => ({ w: p.w, h: p.h, bytes: buffer.slice(p.offset, p.offset + p.length) })),
          };
  }
  if (r.kind === 'raw') {
    const img = await createImageBitmap(
      new ImageData(
        new Uint8ClampedArray(r.rgba.buffer, 0, r.width * r.height * 4),
        r.width,
        r.height,
      ),
    );
    return { image: img, info: { kind: 'raw', format: r.format, scaled: !!r.scaled } };
  }
  for (const j of r.jpegs) {
    try {
      const own = readExif(j.bytes)?.orientation || 1; // プレビュー自身に向きの情報があれば、それを使う
      const bmp = await createImageBitmap(new Blob([j.bytes], { type: 'image/jpeg' }), {
        imageOrientation: own > 1 ? 'from-image' : 'none',
      });
      return {
        image: own > 1 ? bmp : orientCanvas(bmp, r.orientation),
        info: { kind: 'preview', format: r.format, previewW: j.w, previewH: j.h },
      };
    } catch {
      /* 次の候補へ */
    }
  }
  throw new Error('no preview');
}
/** ふつうの画像も RAW も開ける */
async function decodeAny(blob, name, proj) {
  if (isRawName(name || proj?.fileName) || proj?.raw)
    return decodeRawBlob(blob, name || proj.fileName);
  return { image: await decode(blob), info: null };
}

async function importFiles(files) {
  const list = [...files].filter(isImage);
  if (!list.length) {
    toast('画像ファイルを選んでください');
    return;
  }
  db.persist();
  let first = null;
  let ok = 0;
  for (const f of list) {
    try {
      const raw = isRawName(f.name);
      if (raw) toast(`${f.name} を読み込んでいます（RAW）…`);
      const { image: bmp, info } = await decodeAny(f, f.name); // RAW（LibRaw）は半分の大きさで現像したもの
      const id = uid();
      const exif = raw
        ? readTiffExif(await f.slice(0, 4 * 1024 * 1024).arrayBuffer())
        : /jpe?g$/i.test(f.type) || /\.jpe?g$/i.test(f.name)
          ? readExif(await f.slice(0, 512 * 1024).arrayBuffer())
          : null;
      await db.addProject(
        {
          id,
          name: (f.name || '写真').replace(/\.[^.]+$/, '').slice(0, 80) || '写真',
          fileName: (f.name || '').slice(0, 200),
          raw: info,
          created: Date.now(),
          updated: Date.now(),
          w: info?.fullW || bmp.width,
          h: info?.fullH || bmp.height,
          size: f.size,
          type: f.type || (raw ? 'image/x-raw' : ''),
          exif,
          state: S.defaultState(),
          thumb: await thumbBlob(bmp),
          thumbV: THUMB_V,
        },
        f,
      );
      bmp.close?.();
      first ??= id;
      ok++;
    } catch (e) {
      // 端末の空きが足りない（作り直せる仕上げの保存を消しても入らない）ときは、そう伝えて残りも止める（写真が壊れているのではない）
      if (db.isFull(e)) {
        toast(
          '端末の空きが足りないので、写真を入れられませんでした。使わない写真を削除してから、もう一度お試しください',
          7000,
        );
        break;
      }
      toast(
        /heic|heif/i.test(f.type + f.name)
          ? 'HEIC はこのブラウザでは開けません（Safari なら開けます）'
          : isRawName(f.name)
            ? `${f.name} は開けませんでした（このRAWの形式には対応していません）`
            : `${f.name || '画像'} を読み込めませんでした`,
      );
    }
  }
  if (ok === 1 && first) openEditor(first);
  else showLibrary();
  if (ok > 1) toast(`${ok}枚を追加しました`);
}

/** 写真と編集内容から、描画に必要なもの（元画像・修復後の画像・マスク）を用意する */
async function prepare(proj, blob, maxTex, { keepFull = false } = {}) {
  const d = await decodeAny(blob, proj.fileName, proj);
  let bmp = d.image;
  // RAW（LibRaw）: 保存してある「RAW の露出」で現像し直す。16bit のデータは、露出を変えたときのために残す
  if (d.lin) bmp = developToCanvas(d.lin, S.validateState(proj.state).raw, bmp);
  const ws = workSize(bmp.width, bmp.height, maxTex);
  let base = bmp;
  if (ws.w !== bmp.width || ws.h !== bmp.height) {
    // createImageBitmap の縮小は、ブラウザによっては画質の指定が効かず粗くなるので、Canvas で高画質に縮める
    base = shrink(bmp, ws.w, ws.h);
    if (!keepFull) bmp.close?.();
  }
  // keepFull: 元の大きさで書き出すために、縮める前の写真も返す
  return {
    base,
    W: ws.w,
    H: ws.h,
    scaled: ws.scaled || !!d.lin,
    origW: proj.w,
    origH: proj.h,
    lin: d.lin && ws.w === bmp.width ? d.lin : null,
    full: keepFull && !d.lin ? bmp : null,
  };
}

/** 修復・モザイクと美肌を元写真の画素に当てる（美肌が先。あとから足す修復は、美肌の後の画素にそのまま重ねられる） */
function retouchCanvas(base, ops, portrait, cache) {
  const c = toCanvas(base, base.width, base.height);
  if (!ops.length && !portraitActive(portrait)) return { canvas: c, data: null };
  const ctx = ctx2d(c, { willReadFrequently: true });
  let data;
  if (!portraitActive(portrait)) data = ctx.getImageData(0, 0, c.width, c.height);
  else {
    // 美肌は重いので、同じ強さなら前の結果を使い回す（修復の取り消しなどで計算し直さない）
    const key = JSON.stringify(portrait);
    if (cache?.key !== key) {
      const pd = ctx.getImageData(0, 0, c.width, c.height);
      applyPortrait(pd, portrait);
      if (cache) {
        cache.key = key;
        cache.data = pd;
      }
      data = cache ? imageData(new Uint8ClampedArray(pd.data), pd.width, pd.height) : pd;
    } else
      data = imageData(new Uint8ClampedArray(cache.data.data), cache.data.width, cache.data.height);
  }
  applyRetouch(data, ops);
  ctx.putImageData(data, 0, 0);
  return { canvas: c, data };
}

/** ブラシの部分補正のマスク（RGBA 各チャンネルに1つずつ、元写真の座標で） */
function buildMask(state, W, H, cache = new Map()) {
  const brushes = state.locals.filter((l) => l.type === 'brush').slice(0, 4);
  const s = Math.min(1, 1024 / Math.max(W, H));
  const mw = Math.max(1, Math.round(W * s));
  const mh = Math.max(1, Math.round(H * s));
  // Canvas に入れると透明度で色が消える（乗算済みアルファ）ので、生の画素の配列のまま GPU に送る
  const out = { width: mw, height: mh, data: new Uint8Array(mw * mh * 4) };
  brushes.forEach((l, ch) => {
    const c = brushCanvas(l, mw, mh, cache);
    const d = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, mw, mh).data;
    for (let i = 0; i < mw * mh; i++) out.data[i * 4 + ch] = d[i * 4 + 3];
  });
  return out;
}
function brushCanvas(l, mw, mh, cache) {
  const key = `${l.id}:${mw}x${mh}`;
  let ent = cache.get(key);
  if (!ent) {
    const c = document.createElement('canvas');
    c.width = mw;
    c.height = mh;
    ent = { c, n: 0 };
    cache.set(key, ent);
  }
  if (ent.n > l.strokes.length) {
    ctx2d(ent.c).clearRect(0, 0, mw, mh);
    ent.n = 0;
  }
  const ctx = ctx2d(ent.c);
  for (; ent.n < l.strokes.length; ent.n++) paintStroke(ctx, l.strokes[ent.n], mw, mh);
  return ent.c;
}
function paintStroke(ctx, st, mw, mh, from = 0) {
  const r = Math.max(1, st.size * Math.min(mw, mh));
  ctx.save();
  ctx.globalCompositeOperation = st.erase ? 'destination-out' : 'source-over';
  const dab = (x, y) => {
    const g = ctx.createRadialGradient(x, y, r * st.hard * 0.95, x, y, r);
    g.addColorStop(0, `rgba(255,255,255,${st.flow})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  let prev = null;
  for (let i = Math.max(0, from - 1); i < st.pts.length; i++) {
    const [x, y] = [st.pts[i][0] * mw, st.pts[i][1] * mh];
    if (prev) {
      const d = Math.hypot(x - prev[0], y - prev[1]);
      const n = Math.floor(d / (r * 0.3));
      for (let k = 1; k <= n; k++)
        dab(prev[0] + ((x - prev[0]) * k) / (n + 1), prev[1] + ((y - prev[1]) * k) / (n + 1));
    }
    if (i >= from || from === 0) dab(x, y);
    prev = [x, y];
  }
  ctx.restore();
}

// ───────────────────────── 写真一覧 ─────────────────────────
let libUrls = [];
let selecting = new Set();
let selbarRO = null; // 選択バーの高さを見張る（お知らせをバーの上に出すため）
let libGen = 0; // 一覧を作り直すたびに増やす（裏の見本の作り直しを止める目印）
async function showLibrary() {
  closeEditor();
  prefs.set('editing', null);
  document.title = 'てもとフォト';
  libUrls.forEach((u) => URL.revokeObjectURL(u));
  libUrls = [];
  const projects = await db.listProjects().catch(() => []);
  const fileIn = h('input', {
    type: 'file',
    accept: ACCEPT,
    multiple: true,
    class: 'vh',
    id: 'open-file',
    onchange: () => {
      importFiles(fileIn.files);
      fileIn.value = '';
    },
  });
  const gen = ++libGen;
  const thumbImgs = new Map();
  const sel = () => projects.filter((p) => selecting.has(p.id));
  const bar = h('div', { class: 'lib-actions', role: 'toolbar', 'aria-label': '選んだ写真の操作' });
  const drawBar = () => {
    render(
      bar,
      selecting.size
        ? [
            h('span', { class: 'muted' }, `${selecting.size}枚を選択中`),
            iconize(
              h(
                'button',
                {
                  type: 'button',
                  class: 'primary',
                  disabled: selecting.size < 2 || selecting.size > MAX_GRID,
                  title: selecting.size > MAX_GRID ? `グリッドは${MAX_GRID}枚まで` : '',
                  onclick: () => showGrid(sel()),
                },
                `▦ グリッドを作る${selecting.size > MAX_GRID ? `（${MAX_GRID}枚まで）` : ''}`,
              ),
              'grid',
              'グリッド',
            ),
            iconize(
              h(
                'button',
                { type: 'button', onclick: () => openExport({ batch: sel() }) },
                'まとめて書き出し',
              ),
              'export',
              'まとめて',
            ),
            iconize(
              h(
                'button',
                {
                  type: 'button',
                  disabled: !prefs.get('clip', null),
                  onclick: async () => {
                    const clip = prefs.get('clip', null);
                    try {
                      for (const p of sel())
                        await db.putProject({
                          ...p,
                          state: S.applyPreset(S.validateState(p.state), clip),
                          updated: Date.now(),
                        });
                    } catch (e) {
                      toast(
                        db.isFull(e)
                          ? '端末の空きが足りないので、貼り付けられませんでした'
                          : '貼り付けられませんでした',
                      );
                      showLibrary();
                      return;
                    }
                    toast('編集を貼り付けました');
                    selecting.clear();
                    showLibrary();
                  },
                },
                '編集を貼り付け',
              ),
              'paste',
              '貼り付け',
            ),
            iconize(
              h(
                'button',
                {
                  type: 'button',
                  class: 'danger',
                  onclick: () =>
                    confirmBox(
                      `${selecting.size}枚の写真と編集内容を、この端末から削除します。元に戻せません。`,
                      '削除する',
                      async () => {
                        for (const p of sel()) await db.deleteProject(p.id);
                        selecting.clear();
                        showLibrary();
                      },
                    ),
                },
                '削除',
              ),
              'trash',
              '削除',
            ),
            iconize(
              h(
                'button',
                {
                  type: 'button',
                  class: 'ghost',
                  onclick: () => {
                    selecting.clear();
                    showLibrary();
                  },
                },
                '選択をやめる',
              ),
              'close',
            ),
          ]
        : null,
    );
  };
  drawBar();
  // スマホでは選択バーが画面の下に固定されるので、その高さを覚えておき、お知らせ（トースト）をバーの上に出す（重ねない）
  selbarRO?.disconnect();
  selbarRO = globalThis.ResizeObserver
    ? new ResizeObserver(() => {
        if (bar.isConnected && bar.offsetHeight)
          document.documentElement.style.setProperty('--selbar-h', `${bar.offsetHeight}px`);
      })
    : null;
  selbarRO?.observe(bar);
  const grid = h(
    'ul',
    { class: 'lib-grid' },
    projects.map((p) => {
      // 見本が Blob でない記録（壊れた・途中で落ちた）があっても、一覧は出す（前は 1 枚のために一覧が真っ白になった）
      const url = p.thumb instanceof Blob ? URL.createObjectURL(p.thumb) : '';
      if (url) libUrls.push(url);
      const img = h('img', { src: url || null, alt: '', loading: 'lazy', hidden: !url });
      thumbImgs.set(p.id, img);
      const edited = S.isEdited(S.validateState(p.state));
      let li;
      const check = h('input', {
        type: 'checkbox',
        class: 'lib-check',
        checked: selecting.has(p.id),
        'aria-label': `${p.name}を選択`,
        onchange: (e) => {
          if (e.target.checked) selecting.add(p.id);
          else selecting.delete(p.id);
          li.classList.toggle('selected', e.target.checked);
          drawBar();
          grid.classList.toggle('selecting', selecting.size > 0);
        },
      });
      // 写真を小さく敷き詰める。選ぶ丸は写真の右上（写真の中で選べる）。名前と大きさは、長押しの説明と読み上げに
      li = h(
        'li',
        {
          class: `lib-item${selecting.has(p.id) ? ' selected' : ''}`,
          title: `${p.name}（${p.w}×${p.h}）`,
        },
        h(
          'button',
          {
            type: 'button',
            class: 'lib-open',
            onclick: () => (selecting.size ? check.click() : openEditor(p.id)),
            'aria-label': `${p.name}を編集`,
          },
          img,
          url ? null : h('span', { class: 'lib-noimg' }, '?'),
          edited
            ? h(
                'span',
                { class: 'lib-badge', title: '編集済み' },
                h('span', { 'aria-hidden': 'true' }, '✎'),
                h('span', { class: 'vh' }, '編集済み'),
              )
            : null,
          p.raw ? h('span', { class: 'lib-badge raw' }, 'RAW') : null,
          h('span', { class: 'lib-name vh' }, p.name),
        ),
        h('label', { class: 'lib-pick' }, check),
      );
      return li;
    }),
  );
  if (selecting.size) grid.classList.add('selecting');
  render(
    app,
    h(
      'header',
      { class: `lib-head${projects.length ? ' compact' : ''}` },
      h('h1', {}, h('span', { class: 'logo', 'aria-hidden': 'true' }), 'てもとフォト'),
      updateButton(toast),
      themeButton(),
    ),
    h(
      'main',
      { class: 'lib-main' },
      h(
        'label',
        { class: `drop${projects.length ? ' compact' : ''}`, for: 'open-file', id: 'drop' },
        h('span', { class: 'drop-icon', 'aria-hidden': 'true' }, uiIcon('plus')),
        h('b', {}, '写真を開く'),
        h('span', { class: 'muted small drop-sub' }, 'タップ・ドラッグ・貼り付け（複数可）'),
      ),
      fileIn,
      h('div', { id: 'install-slot' }, installCard()),
      projects.length
        ? h(
            'div',
            { class: 'lib-bar' },
            h('h2', {}, '写真', h('span', { class: 'lib-count' }, String(projects.length))),
            iconize(
              h(
                'button',
                {
                  type: 'button',
                  class: 'ghost small',
                  onclick: () => {
                    projects.forEach((p) => selecting.add(p.id));
                    showLibrary();
                  },
                },
                'すべて選択',
              ),
              'checkall',
              'すべて',
            ),
          )
        : null,
      bar,
      projects.length
        ? grid
        : h(
            'div',
            { class: 'lib-empty' },
            h('h2', {}, 'スマホの中だけで、きれいに仕上げる'),
            h(
              'p',
              { class: 'muted' },
              'アップロードもアカウントも要りません。AI もこの端末の中で動きます。',
            ),
            h(
              'ul',
              { class: 'feature-list' },
              [
                ['auto', '暗い写真を明るく・ノイズ除去'],
                ['detail', 'AI ブレ補正・髪と服をくっきり'],
                ['skin', '美肌・歯・リップ・鼻筋・目線'],
                ['faceai', '顔 AI（本人の写真で本人らしく）'],
                ['local', '背景をぼかす'],
                ['raw', 'RAW 現像'],
                ['looks', 'フィルター・自動補正'],
                ['heal', '修復・モザイク'],
                ['frame', 'フレーム・グリッド'],
              ].map(([ic, t]) =>
                h(
                  'li',
                  {},
                  h('span', { class: 'feat-icon', 'aria-hidden': 'true' }, itemIcon(ic)),
                  h('span', {}, t),
                ),
              ),
            ),
            h('h3', {}, 'スペシャリストモード（「⋯」メニュー）'),
            h(
              'ul',
              { class: 'feature-list plain' },
              [
                '明るさ・色・トーンカーブ・HSL・カラーグレーディング・ディテール・効果',
                '部分補正（ブラシ・端からだんだん・丸く囲む・色や明るさで選ぶ）',
              ].map((t) => h('li', {}, t)),
            ),
          ),
    ),
  );
  const drop = $('#drop');
  for (const ev of ['dragenter', 'dragover'])
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('over');
    });
  for (const ev of ['dragleave', 'drop'])
    drop.addEventListener(ev, () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    importFiles(e.dataTransfer.files);
  });
  // 前の版の小さい見本と、見本がない写真（読み込んだときにメモリが足りず作れなかったなど。一覧で「?」になる）は作り直す
  upgradeThumbs(
    projects.filter((p) => (p.thumbV || 1) < THUMB_V || !(p.thumb instanceof Blob)),
    thumbImgs,
    gen,
  );
}
/** 前の版で作った小さい見本を、編集を当てたまま高画質に作り直す（一覧を開いている間に、1 枚ずつ裏で） */
async function upgradeThumbs(list, imgs, gen) {
  for (const p of list) {
    await new Promise((r) => setTimeout(r, 120));
    if (gen !== libGen || E || GR) return; // 一覧を離れたらやめる
    try {
      const blob = await db.getBlob(p.id);
      if (!blob) continue;
      const prep = await prepare(p, blob, THUMB_LONG);
      if (gen !== libGen || E || GR) {
        prep.base.close?.();
        return;
      }
      const state = S.validateState(p.state);
      const c = renderToCanvas({ base: prep.base, W: prep.W, H: prep.H, state }, { maxSide: 0 });
      prep.base.close?.();
      const thumb = await thumbBlob(c);
      c.width = 0;
      c.height = 0;
      if (!thumb) continue;
      const cur = await db.getProject(p.id);
      if (!cur) continue;
      await db.putProject({ ...cur, thumb, thumbV: THUMB_V });
      const img = imgs.get(p.id);
      if (img && gen === libGen) {
        const url = URL.createObjectURL(thumb);
        libUrls.push(url);
        img.src = url;
        img.hidden = false;
        img.parentElement?.querySelector('.lib-noimg')?.remove();
      }
    } catch (e) {
      console.warn('見本を作り直せませんでした', p.name, e);
    }
  }
}

// ── アプリとして入れる（パソコンの Chrome・Edge、Android）。入れると自分の窓で開き、写真を右クリック →「プログラムから開く」でも開ける ──
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  const slot = $('#install-slot');
  if (slot) render(slot, installCard());
});
addEventListener('appinstalled', () => {
  installEvt = null;
  const slot = $('#install-slot');
  if (slot) render(slot, null);
  toast('アプリとして入れました。デスクトップ・スタートメニューのアイコンから開けます', 5000);
});
function installCard() {
  if (!installEvt || prefs.get('installHidden', false)) return null;
  return h(
    'div',
    { class: 'install-card' },
    h(
      'div',
      {},
      h('b', {}, 'アプリとして入れる'),
      h('p', { class: 'muted small' }, 'デスクトップやホーム画面から開けます。'),
    ),
    iconize(
      h(
        'button',
        {
          type: 'button',
          class: 'primary',
          onclick: async () => {
            const e = installEvt;
            if (!e) return;
            installEvt = null;
            render($('#install-slot'), null);
            await e.prompt().catch(() => {});
          },
        },
        '入れる',
      ),
      'export',
      '入れる',
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'ghost icon',
        'aria-label': 'このお知らせを出さない',
        title: 'このお知らせを出さない（ブラウザのメニューからも入れられます）',
        onclick: () => {
          prefs.set('installHidden', true);
          render($('#install-slot'), null);
        },
      },
      uiIcon('close'),
    ),
  );
}

function confirmBox(msg, okLabel, onOk) {
  const dlg = h(
    'dialog',
    { class: 'dlg' },
    h('p', {}, msg),
    h(
      'div',
      { class: 'dlg-actions' },
      h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'やめる'),
      h(
        'button',
        {
          type: 'button',
          class: 'danger-fill',
          onclick: () => {
            dlg.close();
            onOk();
          },
        },
        okLabel,
      ),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// ───────────────────────── 編集画面 ─────────────────────────
function closeEditor() {
  if (!E) return;
  flushSave();
  cancelAnimationFrame(E.raf);
  E.hq?.ctrl?.abort();
  clearTimeout(hqTimer);
  E.pre?.ctrl.abort();
  E.toneWk?.terminate();
  if (E.toneGL) E.toneGL.dispose();
  E.engine?.dispose();
  E.thumbEngine?.dispose();
  E.base?.close?.();
  document.removeEventListener('pointerdown', E.closeMenu);
  E.offPointer?.();
  removeEventListener('keydown', onKey);
  removeEventListener('keyup', onKeyUp);
  removeEventListener('resize', requestRender);
  E = null;
}

async function openEditor(id) {
  closeEditor();
  const proj = await db.getProject(id);
  const blob = await db.getBlob(id);
  if (!proj || !blob) {
    toast('写真が見つかりませんでした');
    showLibrary();
    return;
  }
  const savedHq = db.getHq(id).catch(() => null);
  const peopleP = loadPeople(); // 顔 AI の鍵（本人の写真）に使う。読み終わる前に鍵を作ると、保存した結果と合わずに計算し直してしまう
  const glCanvas = document.createElement('canvas');
  let engine;
  try {
    engine = new Engine(glCanvas);
  } catch {
    render(
      app,
      h(
        'div',
        { class: 'fatal' },
        h('h1', {}, 'この端末・ブラウザでは編集できません'),
        h(
          'p',
          {},
          'WebGL2 に対応したブラウザ（最新の Chrome・Safari・Edge・Firefox）でお試しください。',
        ),
        iconize(
          h('button', { type: 'button', onclick: showLibrary }, '写真一覧に戻る'),
          'back',
          '一覧へ',
        ),
      ),
    );
    return;
  }
  render(
    app,
    h(
      'div',
      { class: 'loading' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      proj.raw ? 'RAW を現像しています…' : '写真を開いています…',
    ),
  );
  let p;
  try {
    p = await prepare(proj, blob, engine.maxSize);
  } catch {
    engine.dispose();
    toast('写真を開けませんでした');
    showLibrary();
    return;
  }
  const state = S.validateState(proj.state);
  E = {
    id,
    proj,
    engine,
    glCanvas,
    state,
    committed: S.clone(state),
    undo: [],
    redo: [],
    tool: ((t) => (shownTools(!!p.lin).includes(t) ? t : shownTools(!!p.lin)[0]))(
      prefs.get('tool', 'looks'),
    ), // 前に選んでいたタブ（なくなった・隠したタブ、RAW 以外での RAW タブは、見せている最初の道具に）
    base: p.base,
    W: p.W,
    H: p.H,
    scaled: p.scaled,
    rawLin: p.lin,
    src: null,
    srcData: null,
    maskCache: new Map(),
    skinCache: {},
    sel: null,
    showOriginal: false,
    showMask: false,
    zoom: 1,
    pan: [0, 0],
    raf: 0,
    L: null,
    hist: null,
  };
  // 前に計算した暗所補正・ブレ補正・顔 AI の結果があれば、計算し直さずにすぐ見せる（書き出しでは元の大きさで計算し直す）。
  // 読み込む間は「写真を開いています」のまま（補正前の暗い写真を一瞬見せない）
  if (E.rawLin) E.rawKey = JSON.stringify({ ...state.raw, ca: null }); // rebuildSource と同じ（hqKey に使う）
  prefs.set('editing', id); // ページが落ちて読み込み直されたとき（iPhone でメモリが足りないときなど）、写真一覧ではなくこの写真に戻る
  const e0 = E;
  await peopleP;
  if (E !== e0) return;
  const key = hqKey(state);
  const hqc = key ? await loadHq(await savedHq) : null;
  if (E !== e0) return; // 読み込む間に別の写真・一覧に移った（closeEditor が片付け済み）
  if (hqc) {
    E.hq = { key, canvas: hqc, res: null, faces: null, whole: null, ctrl: null, saved: true };
    E.hqLast = { key, canvas: hqc };
    seedHqCache(await savedHq, hqc);
  }
  // 仕上げの途中で閉じた・落ちたときは、済んだ段（保存しておいたもの）から続ける
  // 仕上がりの鍵が違うとき（本人の写真を外した直後に落ちた など）も、鍵の合う途中の結果は使う
  else if (key) {
    seedHqCache(await savedHq, null);
    const st = await db.getStage(id).catch(() => null);
    if (E !== e0) return;
    seedStage(st);
  }
  buildEditor();
  rebuildSource();
  rebuildMask();
  addEventListener('keydown', onKey);
  addEventListener('keyup', onKeyUp);
  addEventListener('resize', requestRender);
  requestRender();
  suggestDark();
  if (p.lin)
    toast(
      `RAW データから現像しました。編集中は ${p.W}×${p.H} で表示し、書き出しで元の大きさ（${p.origW}×${p.origH}）に現像し直します`,
      5000,
    );
  // 大きな写真のお知らせは、はじめての 1 回だけ（毎回出ると、道具の列を 5 秒ふさぐ。「情報」でいつでも見られる）
  else if (p.scaled && !prefs.get('scaledNote', false)) {
    prefs.set('scaledNote', true);
    toast(
      `写真が大きいので、編集中は ${p.W}×${p.H} に縮めて表示します。書き出しは元の大きさ（${p.origW}×${p.origH}）のままできます`,
      5000,
    );
  }
}

const sourceKey = (st) => JSON.stringify([st.retouch, st.portrait, st.raw]);
function rebuildSource() {
  const ops = E.state.retouch;
  // RAW の露出が変わったら、16bit のデータから現像し直す
  const rk = JSON.stringify({ ...E.state.raw, ca: null }); // 色にじみの補正は書き出しのときだけ
  if (E.rawLin && rk !== E.rawKey) {
    if (E.rawKey != null) {
      developToCanvas(E.rawLin, E.state.raw, E.base);
      E.baseData = null;
      E.skinCache = {};
      E.hqCache = {};
    }
    E.rawKey = rk;
  }
  E.toneShown = null;
  const base = srcBase();
  // 元の写真と暗所補正したものを切り替えたら、美肌の計算と肌の判定に使う画素も作り直す（暗いままの写真で計算した美肌を残さない）
  if (E.srcBaseUsed !== base) {
    E.srcBaseUsed = base;
    E.baseData = null;
    E.skinCache = {};
  }
  E.srcHQ = base !== E.base;
  if (!ops.length && !portraitActive(E.state.portrait)) {
    E.src = null;
    E.srcData = null;
    E.engine.setSource(base, E.W, E.H);
  } else {
    const r = retouchCanvas(base, ops, E.state.portrait, E.skinCache);
    E.src = r.canvas;
    E.srcData = r.data;
    E.engine.setSource(E.src, E.W, E.H);
  }
  E.engine.setResidual(E.srcHQ ? null : E.base.residual || null); // RAW は 16bit の細かさで（暗所補正を当てたものは 8bit）
  E.retouchKey = sourceKey(E.state);
  if (E.showSkin && E.tool === 'skin') E.engine.setSource(skinOverlaySource(), E.W, E.H);
  E.small = null;
  E.thumbsKey = null;
  if (portraitActive(E.state.portrait)) maybeSkinSeg();
}
// ───── 暗所補正（ノイズを取ってから明るくする）とブレ補正を、編集用の大きさの写真に裏で当てる ─────
// スライダーを動かしている間は GPU の簡易版で見せ、手を止めたら Worker で計算する（進捗は写真の上のバーに）。
// できたら、それを修復・美肌・GPU の調整の元にする（GPU の簡易版は二重にかけない）。
// 順番は「ノイズ除去 → 明るさ → ブレ補正 → 細かい粒」。途中の結果は取っておき、ブレ補正の強さだけを変えたときは AI を動かし直さない
const hqKey = (st) =>
  lowlightActive(st.adj) ||
  deblurActive(st.adj) ||
  faceaiActive(st) ||
  bokehActive(st.adj) ||
  crispActive(st.adj)
    ? JSON.stringify([
        st.adj.noise,
        st.adj.lowlight,
        st.adj.deblur,
        E.rawKey,
        faceaiKey(st),
        st.faceai.amount,
        faceaiWhole(st),
        bokehActive(st.adj),
        st.adj.crisp,
        CALC,
      ])
    : null;
function hqReady() {
  return !!E.hq?.canvas && E.hq.key === hqKey(E.state);
}
/**
 * いま見せる、暗所補正・ブレ補正をした写真。ブレ補正の強さだけを変えて計算し直している間は、前にできたものを見せる
 * （暗所補正の値が同じなら、元の写真＋GPU の簡易版に戻さない）
 */
function hqView() {
  if (hqReady()) return E.hq.canvas;
  const key = hqKey(E.state);
  const last = E.hqLast;
  if (!key || !last) return null;
  const a = JSON.parse(key);
  const b = JSON.parse(last.key);
  // 明るさ補正だけを変えたときも、見本（toneView）ができるまでは前のものを見せる
  return a[0] === b[0] && a[3] === b[3] && (a[1] === b[1] || toneReady()) ? last.canvas : null;
}
// ───── 明るさ補正のスライダーを動かしている間の見本 ─────
// ノイズを取った写真（縮めたもの。enhancePhoto の cache.pv）に、新しい明るさの曲線だけを当てて見せる（1 回 0.1 秒くらい。Worker で）。
// 元の写真＋GPU の簡易版に戻らないので、ノイズが急に出たり、色が急に変わったりしない。手を止めたら、元の大きさで仕上げ直したものに替わる
/** 見本を作れるか（ノイズ軽減の強さが、取っておいたノイズ除去と同じ） */
function toneReady() {
  const den = E.hqCache?.den;
  const adj = E.state.adj;
  return (
    !!den?.pv &&
    !!den.small &&
    lowlightActive(adj) &&
    den.key === JSON.stringify([E.W, E.H, adj.noise / 50])
  );
}
/** いまの明るさ補正の値の見本の Canvas（まだなければ作りはじめて、できるまでは null か、少し前の値の見本） */
function toneView() {
  if (hqReady() || !toneReady()) return null;
  const den = E.hqCache.den;
  const light = E.state.adj.lowlight;
  if (E.tone?.pv !== den.pv)
    E.tone = {
      pv: den.pv,
      small: den.small,
      light: null,
      want: null,
      canvas: null,
      ver: 0,
      busy: false,
    };
  const t = E.tone;
  if (t.light !== light) {
    t.want = light;
    if (!t.busy) runTone(t);
  }
  return t.canvas;
}
async function runTone(t) {
  t.busy = true;
  try {
    while (E?.tone === t && t.want !== t.light) {
      const light = t.want;
      const tone =
        light > 0
          ? planTone(t.small, light, {
              person: await personSeg(t.small),
              face: await faceSeg(t.small),
              skin: await skinSeg(t.small),
            })
          : null;
      if (E?.tone !== t) return;
      // ふつうは GPU で（1 回数ミリ秒）。使えない端末では Worker で（1 回 0.5 秒くらい）
      let gpu = null;
      if (E.toneGL !== false) {
        try {
          E.toneGL ||= new TonePreviewGL();
          E.toneGL.setPlanes(t.pv);
          gpu = E.toneGL.draw(tone);
        } catch (err) {
          console.warn('明るさ補正の見本（GPU）', err);
          E.toneGL?.dispose?.();
          E.toneGL = false;
        }
      }
      if (gpu) t.canvas = gpu;
      else {
        E.toneWk ||= new Worker(new URL('./restoration-worker.js', import.meta.url), {
          type: 'module',
        });
        const wk = E.toneWk;
        const id = (E.toneId = (E.toneId || 0) + 1);
        const data = await new Promise((resolve, reject) => {
          wk.onmessage = ({ data: m }) => {
            if (m.id === id) resolve(m.data);
          };
          wk.onerror = () => reject(new Error('見本を作れませんでした'));
          wk.postMessage({
            type: 'tone',
            id,
            pv: { w: t.pv.w, h: t.pv.h, Y: t.pv.Y, Cb: t.pv.Cb, Cr: t.pv.Cr },
            tone,
          });
        });
        if (E?.tone !== t) return;
        if (!t.canvas) {
          t.canvas = document.createElement('canvas');
          t.canvas.width = t.pv.w;
          t.canvas.height = t.pv.h;
        }
        ctx2d(t.canvas).putImageData(imageData(data, t.pv.w, t.pv.h), 0, 0);
      }
      t.light = light;
      t.ver++;
      requestRender();
    }
  } catch (err) {
    console.warn('明るさ補正の見本', err);
  } finally {
    t.busy = false;
  }
}
/** 修復・美肌・GPU の元にする写真 */
function srcBase() {
  return hqView() || E.base;
}
/** ブレ補正の差分（AI の結果）。書き出しでも使う */
function hqResidual() {
  return hqReady() ? E.hq.res || null : null;
}
/** 顔 AI の結果（顔ごと）。書き出しでも使う */
function hqFaces() {
  return hqReady() ? E.hq.faces || null : null;
}
function hqWhole() {
  return hqReady() ? E.hq.whole || null : null;
}
/** 背景のぼかし（ぼかした背景と人物の割合）。書き出しでも使う */
function hqBokeh() {
  return hqReady() ? E.hq.bokeh || null : null;
}
let hqTimer = 0;
function scheduleLowlight() {
  // 書き出しの先読みは、値が変わったらすぐ止める（スライダーを動かしている間に、CPU と画素の読み出しを取り合わないように）
  if (E?.pre && E.pre.key !== preKey(E.state)) {
    E.pre.ctrl.abort();
    E.pre = null;
  }
  if (!E || (E.hq?.key ?? null) === hqKey(E.state)) return; // 済み・計算中
  clearTimeout(hqTimer);
  hqTimer = setTimeout(runLowlight, 400);
}
/**
 * enhanceSource の途中の結果の鍵（編集の値だけで決まる。開き直しても同じ）。
 * pf: 顔 AI の前まで（暗所補正 → ブレ補正 → 全体 AI・くっきり）、fa: 顔 AI の結果（強さは入れない）、bs: ぼかしの元、bk: 背景のぼかし
 */
function stageKeys(adj, state) {
  const ll = lowlightActive(adj);
  const db = deblurActive(adj);
  const fa = !!state && faceaiActive(state);
  const bk = bokehActive(adj);
  const cr = crispActive(adj);
  // 粒はブレ補正の後に足す（ブレ補正があるときは、暗所補正では足さない）
  // 段ごとの計算の版（CALC）も鍵に入れる（その段の計算を直したときだけ、保存しておいた結果を捨てる）
  const llKey = ll ? JSON.stringify([adj.noise, adj.lowlight, db, CALC.ll]) : null;
  const dbKey = JSON.stringify([adj.noise, adj.lowlight, CALC.ll, CALC.db]);
  // 全体 AI の差分は、顔 AI（髪・服・背景も整える）と、髪・服をくっきりで同じものを使う。くっきりが入っているときは、その重み（髪・服 1、肌 0.35、背景 0）で足す
  const wh = (fa && faceaiWhole(state)) || cr;
  const whKey = wh ? JSON.stringify([llKey, db && dbKey, db && adj.deblur, CALC.wh]) : null;
  const cmKey = cr ? JSON.stringify([whKey, 'map', CALC.cm]) : null;
  const pfKey = JSON.stringify([
    llKey,
    db && dbKey,
    db && adj.deblur,
    whKey,
    cr && adj.crisp,
    CALC.mix,
  ]);
  // 顔 AI の強さは、AI の結果を当てる強さだけなので、鍵に入れない（強さだけを変えたときは、当て直すだけ）
  const faKey = fa ? JSON.stringify([pfKey, faceaiKey(state), CALC.fa]) : null;
  // 背景のぼかしは、全体 AI・顔 AI の前の写真（暗所補正・ブレ補正まで）から作る。人物の内側は変えず、背景の細かい所はぼかすと消えるので、
  // 顔 AI・くっきりを変えても作り直さない（合成だけし直す）
  const bsKey = JSON.stringify([llKey, db && dbKey, db && adj.deblur, CALC.bs]);
  const bkKey = bk ? JSON.stringify([bsKey, CALC.bk]) : null; // 強さは写真ごとに自動（ぼかしの元の顔の大きさから）なので、オン／オフだけ
  return { ll, db, fa, bk, cr, wh, llKey, dbKey, whKey, cmKey, pfKey, faKey, bsKey, bkKey };
}
const fresh0 = (c, k, key) => c[k]?.key === key;
/**
 * 全体 AI の差分が、いる区画の分まで求めてあるか（c: 計算の取っておき。くっきりだけのときは人物の区画だけでよい。
 * くっきりの重みの地図がまだないときは分からないので false。保存しておいた差分（whs）は、計算した区画（done）で判断）
 */
function wholeReady(c, K, cr, W, H) {
  const have = fresh0(c, 'wh', K.whKey) ? c.wh.res : c.whs?.key === K.whKey ? c.whs : null;
  if (!have) return false;
  if (!cr) return wholeCovers(have, null);
  return fresh0(c, 'cm', K.cmKey) && wholeCovers(have, tilesNeeded(c.cm.map, W, H));
}
/** 途中で作った Canvas を、取っておくもの以外は片付ける（iPhone は Canvas のメモリが少なく、使い切ると写真一覧に戻されることがある） */
function dropCanvas(c, ...keep) {
  if (c instanceof HTMLCanvasElement && !keep.includes(c)) {
    c.width = 0;
    c.height = 0;
  }
}
/**
 * 暗所補正・ブレ補正・顔 AI をした写真を作る（編集画面と、書き出しで編集中の結果がないときに使う）
 * @param {object} src { base, W, H, origW, origH, cache? }。cache に途中の結果を取っておく（{ ll: {key, canvas}, db: {key, res}, wh: {key, res}, cm: {key, map}, fa: {key, canvas, faces}, bk: {key, res}, pf: {key, load}（開き直したときの、顔 AI の前の写真） }）
 * @param {object} opts onSteps(names): いま計算する項目の名前（進捗の表示に。済んでいて使い回すものは入れない）
 * @returns {Promise<{canvas, res, faces, whole, bokeh, partial, pre}>} res: ブレ補正の差分（なければ null）、faces: 顔 AI の結果（なければ null）、whole: 全体 AI { res, map, amount }（なければ null。map は髪・服をくっきりの重み、全体に足すときは null）、bokeh: 背景のぼかし（なければ null）。
 *   partial: 保存しておいた途中の結果から作ったので、書き出しに要る res・whole が欠けている（書き出しで計算し直す）。pre: 顔 AI の前の写真（今回作ったときだけ。保存用。顔 AI もぼかしも使わないときは canvas と同じなので null）
 */
async function enhanceSource(
  src,
  adj,
  {
    signal,
    onProgress = () => {},
    onSteps = () => {},
    onStage = async () => {},
    onHint = () => {},
    state = null,
  } = {},
) {
  const K = stageKeys(adj, state);
  const { db, fa, bk, cr, wh } = K;
  const ll = K.ll ? lowlightOptions(adj) : null;
  const cache = src.cache || {};
  // ノイズ除去の途中の結果（帯ごと）は、明るさ補正だけを変えたときに使い回す（編集画面だけ。大きいので、iPhone・iPad では AI を使うときは取っておかない）
  const den = src.cache ? (cache.den ||= {}) : null;
  if (den) {
    den.keepBands = !lowMemory() || (!db && !fa);
    if (!den.keepBands) den.bands = [];
  }
  if (cache.pf && cache.pf.key !== K.pfKey) cache.pf = null;
  // 顔 AI を当てた写真（ぼかしの前）を取ってあるか。ないときは、顔 AI の前の写真（A）から作る
  const faHit = fa && cache.fa?.key === K.faKey;
  const bHit = fa ? faHit && !!cache.fa.canvas && cache.fa.amount === state.faceai.amount : false;
  const bkHit = !bk || cache.bk?.key === K.bkKey;
  const bsHit = !bk || bkHit || cache.bs?.key === K.bsKey;
  // A がいるのは、顔 AI を当て直すとき・顔 AI を使わずに合成し直すとき。ぼかしの元がないときは、暗所補正・ブレ補正の後の写真から作る
  const needA = !bHit || (!fa && !bkHit) || !bsHit;
  // 保存しておいた A を使えるか（ぼかしの元がないときは、全体 AI を使っていなければ A から作れる）
  const pfHit = needA && !!cache.pf && (bsHit || !wh);
  // 保存しておいた暗所補正・ブレ補正の後の写真（A0）を使えるか（開き直したあと、ノイズ除去・ブレ補正をやり直さない）
  const a0Use =
    needA &&
    !pfHit &&
    cache.a0?.key === K.bsKey &&
    ((!!ll && !fresh0(cache, 'll', K.llKey)) || (db && !fresh0(cache, 'db', K.dbKey)));
  // 全体 AI を使うときは、ぼかしをまだ使っていなくても、ぼかしの元を作って取っておく（開き直したあと、はじめてぼかしたときに一からやり直さないように）。
  // iPhone・iPad ではしない（奥行きの AI は動かすと 500MB ほど使う。ブレ補正・全体 AI の間に動かすと、メモリが足りずにアプリが落ちていた）
  const wantBs = bk || (wh && !!src.cache && !lowMemory());
  const fresh = fresh0;
  // 各段の重さ（進捗の割合）と、計算する項目の名前。済んでいて使い回すものは 0
  // 前に途中で止まったとき保存しておいた段（cache.lls・cache.dbs）があれば、計算し直さずに読み込む
  const llMiss =
    needA && !pfHit && !a0Use && !!ll && !fresh(cache, 'll', K.llKey) && cache.lls?.key !== K.llKey;
  const dbMiss =
    needA && !pfHit && !a0Use && db && !fresh(cache, 'db', K.dbKey) && cache.dbs?.key !== K.dbKey;
  const whMiss = needA && !pfHit && wh && !wholeReady(cache, K, cr, src.W, src.H);
  const last = cache.lastA || {};
  const dbRedo = needA && !pfHit && !a0Use && db && (dbMiss || llMiss || last.db !== adj.deblur); // ブレ補正の強さを変えた（差分を当て直す）
  const crRedo =
    needA &&
    !pfHit &&
    cr &&
    (whMiss || dbRedo || llMiss || last.cr !== adj.crisp || !fresh(cache, 'cm', K.cmKey));
  const faRun = fa && !bHit; // 顔 AI を計算する・当て直す
  const faNamed = faRun && (!faHit || cache.fa.amount !== state.faceai.amount); // 顔 AI の計算か、強さを変えた（保存しておいた結果を当て直すだけのときは出さない）
  const bsRun = needA && (pfHit ? !bsHit : wantBs && cache.bs?.key !== K.bsKey); // ぼかしの元（人物・奥行きの AI）を作る
  // 計算する順に並べる（進捗の % が、途中で大きく飛んだり戻ったりしないように）
  const w = {
    load: pfHit || a0Use ? 0.03 : 0,
    ll: llMiss
      ? den?.bands?.some(Boolean) && den.key === JSON.stringify([src.W, src.H, ll.nr])
        ? 0.08
        : 0.3
      : 0,
    db: dbMiss ? 0.6 : needA && !pfHit && db ? 0.05 : 0,
    bs: bsRun ? 0.06 : 0,
    wh: whMiss ? 0.5 : needA && !pfHit && wh ? 0.05 : 0,
    bk: bk && !bkHit ? 0.09 : 0,
    fa: faRun ? (faHit ? 0.02 : 0.4) : 0,
    mix: bk ? 0.02 : 0,
  };
  onSteps(
    [
      llMiss && 'ノイズ除去と明るさ補正',
      dbRedo && 'ブレ補正',
      ((whMiss && !cr) || faNamed) && '顔 AI',
      crRedo && '髪・服をくっきり',
      bk && !bkHit && '背景のぼかし',
    ].filter((s, i, a) => s && a.indexOf(s) === i),
  );
  const order = Object.keys(w);
  const tot = order.reduce((a, k) => a + w[k], 0) || 1;
  const at0 = (k, t) =>
    onProgress((order.slice(0, order.indexOf(k)).reduce((a, j) => a + w[j], 0) + w[k] * t) / tot);
  const wholeOf = () =>
    wh && cache.wh?.key === K.whKey
      ? {
          res: cache.wh.res,
          map: cr ? cache.cm?.map || null : null,
          amount: cr ? crispAmount(adj) : 1,
        }
      : null;
  // ── 顔 AI の前の写真（A）: 暗所補正 → ブレ補正 → 全体 AI・くっきり ──
  let A = null;
  let res = db ? (fresh(cache, 'db', K.dbKey) ? cache.db.res : null) : null;
  let whole = wholeOf();
  let pre = null;
  let pre0 = null;
  if (needA && pfHit) {
    A = await cache.pf.load();
    at0('load', 1);
    if (!A) {
      cache.pf = null;
      return enhanceSource(src, adj, { signal, onProgress, onSteps, onStage, onHint, state });
    } // 読めなかった: 一から
    if (!bsHit) {
      cache.bs = null;
      cache.bs = {
        key: K.bsKey,
        src: await bokehSource(A, src.W, src.H, { signal, onProgress: (t) => at0('bs', t) }),
      };
    }
  } else if (needA) {
    let canvas = src.base;
    if (a0Use) {
      canvas = await cache.a0.load();
      at0('load', 1);
      if (!canvas) {
        cache.a0 = null;
        return enhanceSource(src, adj, { signal, onProgress, onSteps, onStage, onHint, state });
      } // 読めなかった: 一から
    } else if (ll) {
      if (llMiss) {
        cache.ll = null;
        let grain = 0;
        let gface = null;
        const c = await enhanceCanvas(
          src.base,
          src.W,
          src.H,
          { ...ll, grain: !db, fine: !db },
          {
            signal,
            cache: den,
            onProgress: (t) => at0('ll', t),
            onGrain: (g, f) => {
              grain = g;
              gface = f;
            },
          },
        );
        cache.ll = { key: K.llKey, canvas: c, grain, gface };
        if (db || wh) await onStage('ll', cache.ll); // この後に重い段があるときだけ（途中で落ちても、次はここから）
      } else if (!fresh(cache, 'll', K.llKey)) {
        // 前に途中で止まったときに保存しておいた、ノイズ除去と明るさ補正の結果
        const c = await cache.lls.load();
        at0('ll', 1);
        if (!c) {
          cache.lls = null;
          return enhanceSource(src, adj, { signal, onProgress, onSteps, onStage, onHint, state });
        }
        cache.ll = {
          key: K.llKey,
          canvas: c,
          grain: cache.lls.grain,
          gface: cache.lls.gface || null,
        };
      }
      canvas = cache.ll.canvas;
    }
    if (db && !a0Use) {
      if (dbMiss) {
        cache.db = null;
        const r = await deblurResidualFor(canvas, src.W, src.H, src.origW, src.origH, {
          denoise: deblurDenoise(adj),
          signal,
          onProgress: (t) => at0('db', t),
          onHint,
        });
        cache.db = { key: K.dbKey, res: r };
        await onStage('db', cache.db);
      } else if (!fresh(cache, 'db', K.dbKey)) {
        // 前に途中で止まったときに保存しておいた、ブレ補正の差分
        const r = await cache.dbs.load();
        if (!r) {
          cache.dbs = null;
          return enhanceSource(src, adj, { signal, onProgress, onSteps, onStage, onHint, state });
        }
        cache.db = { key: K.dbKey, res: r };
      }
      res = cache.db.res;
      canvas = await finishCanvas(
        canvas,
        src.W,
        src.H,
        {
          res,
          amount: deblurAmount(adj),
          grain: ll ? cache.ll.grain : 0,
          face: ll ? cache.ll.gface : null,
        },
        { signal },
      );
    }
    // ぼかしの元（4 分の 1 の写真と人物の地図）
    if (wantBs && cache.bs?.key !== K.bsKey) {
      cache.bs = null;
      cache.bs = {
        key: K.bsKey,
        src: await bokehSource(canvas, src.W, src.H, { signal, onProgress: (t) => at0('bs', t) }),
      };
    }
    // 全体 AI（髪・服・背景の細かい所。大まかな形と色・粒は変えない）。顔は、このあと顔 AI で置き換わる
    if (wh) {
      // くっきりの重みの地図を先に作る（全体 AI をどの区画で動かすかを決める）。全体 AI はいちばん時間がかかるので、くっきりだけのときは
      // 人物（重みが 0 でない所）の区画だけ動かし、あとで顔 AI で全体に当てるときに残りを足す
      if (cr && !fresh(cache, 'cm', K.cmKey)) {
        cache.cm = null;
        cache.cm = { key: K.cmKey, map: await crispMapFor(canvas, src.W, src.H, { signal }) };
      }
      const map = cr ? cache.cm.map : null;
      const amount = cr ? crispAmount(adj) : 1;
      const need = tilesNeeded(map, src.W, src.H);
      if (!fresh(cache, 'wh', K.whKey) && cache.whs?.key === K.whKey) {
        const r = await cache.whs.load(); // 保存しておいた全体 AI の差分
        if (!r) {
          cache.whs = null;
          return enhanceSource(src, adj, { signal, onProgress, onSteps, onStage, onHint, state });
        }
        cache.wh = { key: K.whKey, res: r };
      }
      if (!fresh(cache, 'wh', K.whKey) || !wholeCovers(cache.wh.res, need)) {
        const prev = fresh(cache, 'wh', K.whKey) ? cache.wh.res : null;
        cache.wh = null;
        cache.wh = {
          key: K.whKey,
          res: await wholeResidual(canvas, src.W, src.H, {
            signal,
            need,
            prev,
            onProgress: (t) => at0('wh', t * 0.9),
          }),
        };
        await onStage('wh', cache.wh);
      }
      const c = map
        ? await crispCanvas(canvas, src.W, src.H, cache.wh.res, map, amount)
        : await wholeCanvas(canvas, src.W, src.H, cache.wh.res);
      at0('wh', 1);
      // A0（暗所補正・ブレ補正の後）は、開き直したときのために保存する（編集画面で、今回作ったときだけ）
      if (src.cache && !a0Use) pre0 = canvas;
      else dropCanvas(canvas, cache.ll?.canvas, src.base);
      canvas = c;
      whole = { res: cache.wh.res, map, amount };
    }
    cache.lastA = { db: db ? adj.deblur : null, cr: cr ? adj.crisp : null };
    A = canvas;
    if (fa || bk) pre = A;
  }
  // ── 背景のぼかし（ぼかしの元から。いちばん後に合成する） ──
  if (bk && !bkHit) {
    cache.bk = null;
    cache.bk = {
      key: K.bkKey,
      res: await bokehFromSource(cache.bs.src, { signal, onProgress: (t) => at0('bk', t) }),
    };
  }
  const bkRes = bk ? cache.bk.res : null;
  // ── 顔 AI（選んだ顔だけ。大まかな形と色・粒は変えない）。強さだけが変わったときは、前の AI の結果を当て直す ──
  let B = A;
  let faces = null;
  if (fa) {
    if (bHit) {
      B = cache.fa.canvas;
      faces = cache.fa.faces;
    } else if (faHit) {
      B = remergeFaces(A, src.W, src.H, cache.fa.faces, faceaiAmount(state));
      faces = cache.fa.faces;
      cache.fa = { ...cache.fa, canvas: B, amount: state.faceai.amount };
    } else {
      const r = await applyFaceAI(A, src.W, src.H, state.faceai, {
        signal,
        onProgress: (t) => at0('fa', t),
      });
      B = r.canvas;
      faces = r.faces;
      cache.fa = { key: K.faKey, canvas: B, faces, amount: state.faceai.amount };
    }
  }
  let canvas = B;
  if (bk) {
    canvas = await bokehCanvas(B, src.W, src.H, bkRes);
    at0('mix', 1);
  } // Canvas は取っておかない（iPhone の Canvas のメモリの上限）
  // A は、保存するとき（編集画面で、顔 AI かぼかしを使うとき）だけ返す。ほかは片付ける
  if (!src.cache) pre = null;
  const partial = (db && !res) || (wh && !whole);
  if (A && A !== pre) dropCanvas(A, src.base, cache.ll?.canvas, cache.fa?.canvas, canvas);
  onProgress(1);
  return {
    canvas,
    res,
    faces,
    whole,
    bokeh: bkRes,
    partial,
    pre: pre !== canvas ? pre : null,
    pre0,
  };
}
/** 前の結果から変えた項目の名前（計算し直す重い所がなく、合成し直すだけのときの進捗の表示に） */
function changedItems(from, to) {
  if (!from || !to) return [];
  const a = JSON.parse(from);
  const b = JSON.parse(to);
  const diff = (...i) => i.some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  return [
    diff(0, 1) && 'ノイズ除去と明るさ補正',
    diff(2) && 'ブレ補正',
    diff(4, 5, 6) && '顔 AI',
    diff(8) && '髪・服をくっきり',
    diff(7) && '背景のぼかし',
  ].filter(Boolean);
}
async function runLowlight() {
  if (!E) return;
  const key = hqKey(E.state);
  if ((E.hq?.key ?? null) === key) return;
  E.hq?.ctrl?.abort();
  if (!key) {
    E.hq = null;
    E.hqLast = null;
    hqBar(null);
    db.deleteHq(E.id).catch(() => {});
    if (E.srcHQ) {
      rebuildSource();
      requestRender();
    }
    return;
  }
  // 前に同じ計算の途中で 2 回落ちていたら、自動では始めない（開く → 落ちる をくり返さないように）
  if (crashedTwice(E.id, key) && !E.hqForce) {
    E.hq?.ctrl?.abort();
    E.hq = { key, canvas: null, ctrl: null };
    hqBar(null);
    showPaused();
    return;
  }
  E.hqForce = false;
  E.pausedEl?.remove();
  const e0 = E;
  const ctrl = new AbortController();
  if (E.pre && E.pre.key !== preKey(E.state)) {
    E.pre.ctrl.abort();
    E.pre = null;
  }
  E.hq = { key, canvas: null, ctrl };
  E.hqCache ||= {};
  E.hqSteps = null;
  E.onHq?.();
  const t0 = performance.now();
  const K = stageKeys(E.state.adj, E.state);
  if (lowMemory()) freeForHeavy();
  const mark = markHeavy(E.id, key);
  const release = holdScreen(); // 計算の間は画面を消さない（消えると計算が止まる）
  try {
    const { canvas, res, faces, whole, bokeh, partial, pre, pre0 } = await enhanceSource(
      {
        base: E.base,
        W: E.W,
        H: E.H,
        origW: E.proj.w || E.W,
        origH: E.proj.h || E.H,
        cache: E.hqCache,
      },
      E.state.adj,
      {
        state: E.state,
        signal: ctrl.signal,
        onStage: (name, v) => saveStage(e0, name, v),
        onHint: (hint) => {
          if (E === e0 && E.hq?.ctrl === ctrl) {
            E.hqHint = hint;
            hqBar(E.hqT ?? 0);
          }
        },
        onSteps: (names) => {
          if (E === e0 && E.hq?.ctrl === ctrl) {
            E.hqSteps = names.length ? names : changedItems(E.hqLast?.key, key);
            hqBar(0);
          }
        },
        onProgress: (t) => {
          if (E === e0 && E.hq?.ctrl === ctrl) hqBar(t);
        },
      },
    );
    clearHeavy(mark);
    if (E !== e0 || E.hq?.ctrl !== ctrl) {
      dropPre(e0, pre);
      dropPre(e0, pre0);
      return;
    }
    const old = E.hqLast?.canvas;
    // partial: 保存しておいた途中の結果から作った（書き出しに要るブレ補正の差分などがないので、書き出しでは計算し直す）
    E.hq = { key, canvas, res, faces, whole, bokeh, ctrl: null, saved: partial || undefined };
    E.hqLast = { key, canvas };
    hqBar(null);
    rebuildSource();
    requestRender();
    E.onHq?.();
    if (E.autoPending) runAuto(); // 計算中に押した自動補正を、補正した写真で当てる
    // 前の結果の Canvas は、もう使わないので片付ける（iPhone は Canvas のメモリが少なく、使い切ると写真一覧に戻されることがある）
    if (old && old !== canvas) dropCanvas(old, E.base, E.hqCache.ll?.canvas, E.hqCache.fa?.canvas);
    // 人物・顔の AI を使えなかったとき（通信が止まっていたなど）の結果は保存しない（次に開いたとき、AI を使って計算し直す）
    startPrecompute();
    if (!segFailedSince(t0))
      saveHq(e0, key, canvas, {
        pre,
        pre0,
        K,
        faces,
        bokeh,
        bs: E.hqCache.bs,
        wh: E.hqCache.wh,
        cm: E.hqCache.cm,
      });
    else {
      dropPre(e0, pre);
      dropPre(e0, pre0);
    }
  } catch (err) {
    clearHeavy(mark);
    if (E !== e0 || E.hq?.ctrl !== ctrl) return;
    E.hq = { key, canvas: null, ctrl: null };
    hqBar(null);
    E.onHq?.();
    E.autoPending = false;
    if (err.name !== 'AbortError') {
      console.warn('暗所補正・ブレ補正・顔 AI', err);
      if (faceaiActive(E.state) && err.friendly) toast(err.message, 9000);
      else
        toast(
          faceaiActive(E.state)
            ? `顔 AI をできませんでした（${err.message}）`
            : deblurActive(E.state.adj)
              ? 'ブレ補正・ノイズ除去・明るさ補正をできませんでした'
              : lowlightActive(E.state.adj)
                ? 'ノイズ除去・明るさ補正をできませんでした。簡易版で表示しています'
                : crispActive(E.state.adj)
                  ? `髪・服をくっきりできませんでした（${err.message}）`
                  : '背景をぼかせませんでした',
        );
    }
  } finally {
    release();
  }
}
// ── 暗所補正・ブレ補正・顔 AI の結果を、写真ごとに端末に保存する ──
// 編集の値（スライダー・ブラシ・顔 AI の選んだ顔）は前から保存しているが、重い補正の結果は保存していなかったので、
// 写真を開き直すたびに一から計算し直し、その間（iPhone では数十秒）は補正前の暗い写真に見えていた。
// 画素をそのまま（色空間もそのまま）保存して、開いたときに編集の値が同じならすぐ見せる。PNG にしないのは、Display P3 の色が変わらないように
const HQ_KEEP = 10; // 残す枚数（最近補正した写真から）
// 補正の計算を直しても、前に開いた写真は古い計算の結果のまま見えてしまう（1.32.1 で肌の色味を戻したあとも、それより前に開いた写真は白っぽい肌のままだった）。
// 前はアプリの版（VERSION）が違う結果を全部捨てていたが、更新のたびに全部計算し直すことになるので、今は段ごとの計算の版（calc-version.js の CALC）を鍵に入れ、
// 直した段の結果だけ捨てる。記録の形の版（HQ_FMT）が違うものは使わない
const canZip = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
/** 保存し終えた（保存しない）顔 AI の前の写真を片付ける。計算の取っておき・表示に使っているもの（暗所補正だけのときの結果など）は残す */
const dropPre = (e0, pre) =>
  dropCanvas(
    pre,
    e0.base,
    e0.hqCache?.ll?.canvas,
    e0.hqCache?.fa?.canvas,
    e0.hq?.canvas,
    e0.hqLast?.canvas,
  );
/** Canvas の画素を、保存する形（Blob。圧縮できる端末では deflate）に */
async function packPixels(canvas, W, H) {
  const px = ctx2d(canvas, { willReadFrequently: true }).getImageData(0, 0, W, H, {
    colorSpace: COLOR_SPACE,
  }).data;
  const data = new Blob([px]);
  return canZip
    ? new Response(data.stream().pipeThrough(new CompressionStream('deflate'))).blob()
    : data;
}
/** 全体 AI の差分（Int8Array）を、保存する形に */
async function packBytes(arr) {
  const data = new Blob([arr]);
  return canZip
    ? new Response(data.stream().pipeThrough(new CompressionStream('deflate'))).blob()
    : data;
}
async function unpackBytes(data, z, n) {
  if (!(data instanceof Blob) || (z && !canZip)) return null;
  try {
    const buf = z
      ? await new Response(
          data.stream().pipeThrough(new DecompressionStream('deflate')),
        ).arrayBuffer()
      : await data.arrayBuffer();
    return buf.byteLength === n ? new Int8Array(buf) : null;
  } catch (err) {
    console.warn('保存した全体 AI の差分を読めませんでした', err);
    return null;
  }
}
async function unpackPixels(data, z, W, H) {
  if (!(data instanceof Blob) || (z && !canZip)) return null;
  try {
    const buf = z
      ? await new Response(
          data.stream().pipeThrough(new DecompressionStream('deflate')),
        ).arrayBuffer()
      : await data.arrayBuffer();
    if (buf.byteLength !== W * H * 4) return null;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    ctx2d(c).putImageData(imageData(new Uint8ClampedArray(buf), W, H), 0, 0);
    return c;
  } catch (err) {
    console.warn('保存した補正の結果を読めませんでした', err);
    return null;
  }
}
/**
 * 補正の結果を保存する。顔 AI・背景のぼかしを使うときは、途中の結果（顔 AI の前の写真 pre、顔 AI の結果、ぼかし）も。
 * 開き直したあと、ぼかし・顔 AI だけを変えたときに、ノイズ除去・ブレ補正からやり直さずに済む
 */
async function saveHq(
  e0,
  key,
  canvas,
  {
    pre = null,
    pre0 = null,
    K = null,
    faces = null,
    bokeh = null,
    bs = null,
    wh = null,
    cm = null,
  } = {},
) {
  await new Promise((r) => setTimeout(r, 1500)); // 計算の直後は避ける（続けて動かしたときに何度も保存しない）
  let rec = null;
  /** 記録を書く（途中の結果は、詰め終わったものと、前に保存した同じもの） */
  const put = async (old) => {
    const same =
      old && (old.raw ?? null) === (e0.rawKey ?? null) && old.z === canZip && old.fmt === HQ_FMT;
    const pick = (pack, k, name) =>
      pack?.key === k ? pack : same && old[name]?.key === k ? old[name] : null;
    rec = {
      ...rec,
      pf: K && (K.fa || K.bk) ? pick(e0.pfPack, K.pfKey, 'pf') : null,
      a0: K?.wh ? pick(e0.a0Pack, K.bsKey, 'a0') : null,
      whs: K?.wh ? pick(e0.whPack, K.whKey, 'whs') : null,
    };
    await db.putHq(e0.id, rec);
  };
  // まず補正の結果を保存する（すぐ閉じても、次に開いたときすぐ見せられるように）
  if (e0.hq?.key === key && e0.hq.canvas === canvas) {
    // 写真一覧に戻っても保存は続ける（計算してすぐ戻ると、次に開いたときまた計算し直すことになる）
    try {
      const data = await packPixels(canvas, e0.W, e0.H);
      if (e0.hq?.key === key) {
        rec = {
          key,
          fmt: HQ_FMT,
          ver: VERSION,
          W: e0.W,
          H: e0.H,
          space: COLOR_SPACE,
          z: canZip,
          data,
          at: Date.now(),
          raw: e0.rawKey ?? null,
          pfKey: K?.pfKey ?? null,
          fa: K?.fa && faces ? { key: K.faKey, faces } : null,
          bk: K?.bk && bokeh ? { key: K.bkKey, res: bokeh } : null,
          bs: K && bs?.key === K.bsKey ? bs : null,
          cm: K?.cr && cm?.key === K.cmKey ? cm : null,
        };
        await put(K && (K.fa || K.bk || K.wh) ? await db.getHq(e0.id).catch(() => null) : null);
        await db.pruneHq(HQ_KEEP);
        await db.deleteStage(e0.id); // 仕上げの結果を保存したので、途中の結果はいらない
      }
    } catch (err) {
      console.warn('補正の結果を保存できませんでした', err);
      rec = null;
    }
  }
  // 途中の結果は、すぐ続けて別の値に変えても（結果の保存はやめても）詰めて取っておく。ぼかし・顔 AI だけを変えたときは作り直さないので、ここで取っておかないと保存できない
  // 顔 AI の前の写真、暗所補正・ブレ補正の後の写真と全体 AI の差分（全体 AI を使うとき。開き直したあと、顔 AI のオフ・くっきりの強さでノイズ除去からやり直さない）
  let added = false;
  try {
    if (pre && K && (K.fa || K.bk) && e0.pfPack?.key !== K.pfKey) {
      e0.pfPack = { key: K.pfKey, data: await packPixels(pre, e0.W, e0.H) };
      added = true;
    }
    dropPre(e0, pre);
    pre = null;
    if (pre0 && K?.wh && e0.a0Pack?.key !== K.bsKey) {
      e0.a0Pack = { key: K.bsKey, data: await packPixels(pre0, e0.W, e0.H) };
      added = true;
    }
    dropPre(e0, pre0);
    pre0 = null;
    if (
      K?.wh &&
      wh?.key === K.whKey &&
      (e0.whPack?.key !== K.whKey || e0.whPack.done !== (wh.res.done || null))
    ) {
      e0.whPack = {
        key: K.whKey,
        width: wh.res.width,
        height: wh.res.height,
        data: await packBytes(wh.res.data),
        done: wh.res.done || null,
      };
      added = true;
    }
    if (added && rec && e0.hq?.key === key) await put(rec);
  } catch (err) {
    dropPre(e0, pre);
    dropPre(e0, pre0);
    console.warn('補正の途中の結果を保存できませんでした', err);
  }
}
// ── 仕上げの途中の結果を、段ごとに保存する ──
// 仕上げ（ノイズ除去と明るさ補正 → ブレ補正 → 全体 AI…）の途中で閉じた・アプリが落ちたとき、前は次に開くと全部を一から計算し直し、
// 重い計算が一度に走って iPhone ではまた落ちることがあった。段が済むたびに保存して、次に開いたら済んだ段から続ける
const RES_SCALE = 8192; // ブレ補正の差分（0〜1 の単位で ±0.5 くらい）を 16bit の整数で保存する（1/8192 刻み。8bit の写真では差が出ない）
/** 段の結果を保存する（iPhone では保存し終えてから次の段へ。保存と次の段の計算でメモリを取り合わないように） */
async function saveStage(e0, name, v) {
  if (!e0.hqCache) return;
  try {
    let part;
    if (name === 'll')
      part = {
        key: v.key,
        grain: v.grain,
        gface: v.gface || null,
        data: await packPixels(v.canvas, e0.W, e0.H),
      };
    else if (name === 'db') {
      const { width, height, data } = v.res;
      const q = new Int16Array(data.length);
      for (let i = 0; i < data.length; i++)
        q[i] = Math.max(-32767, Math.min(32767, Math.round(data[i] * RES_SCALE)));
      part = { key: v.key, width, height, data: await packBytes(q) };
    } else if (name === 'wh')
      part = {
        key: v.key,
        width: v.res.width,
        height: v.res.height,
        data: await packBytes(v.res.data),
        done: v.res.done || null,
      };
    else return;
    const old = await db.getStage(e0.id).catch(() => null);
    const same =
      old &&
      old.fmt === HQ_FMT &&
      (old.raw ?? null) === (e0.rawKey ?? null) &&
      old.W === e0.W &&
      old.H === e0.H &&
      old.space === COLOR_SPACE &&
      old.z === canZip;
    await db.putStage(e0.id, {
      ...(same ? old : {}),
      fmt: HQ_FMT,
      ver: VERSION,
      raw: e0.rawKey ?? null,
      W: e0.W,
      H: e0.H,
      space: COLOR_SPACE,
      z: canZip,
      at: Date.now(),
      [name]: part,
    });
    await db.pruneHq(3, 'stage:'); // 大きいので、最近の 3 枚分だけ
  } catch (err) {
    console.warn('仕上げの途中の結果を保存できませんでした', err);
  }
}
/** 保存しておいた途中の段を、計算の取っておき（E.hqCache）に入れる（読み込むのは使うとき） */
function seedStage(rec) {
  if (
    !rec ||
    rec.fmt !== HQ_FMT ||
    (rec.raw ?? null) !== (E.rawKey ?? null) ||
    rec.W !== E.W ||
    rec.H !== E.H ||
    rec.space !== COLOR_SPACE
  )
    return;
  const K = stageKeys(E.state.adj, E.state);
  const c = (E.hqCache ||= {});
  const z = rec.z;
  if (rec.ll && rec.ll.key === K.llKey && !c.ll) {
    const { data, grain, gface = null } = rec.ll;
    c.lls = { key: K.llKey, grain, gface, load: () => unpackPixels(data, z, E.W, E.H) };
  }
  if (rec.db && rec.db.key === K.dbKey && !c.db) {
    const { data, width, height } = rec.db;
    c.dbs = {
      key: K.dbKey,
      load: async () => {
        const b = await unpack16(data, z, width * height * 3);
        if (!b) return null;
        const f = new Float32Array(b.length);
        for (let i = 0; i < b.length; i++) f[i] = b[i] / RES_SCALE;
        return { width, height, data: f };
      },
    };
  }
  if (rec.wh && rec.wh.key === K.whKey && !c.wh && c.whs?.key !== K.whKey) {
    const { data, width, height, done = null } = rec.wh;
    c.whs = {
      key: K.whKey,
      done,
      load: async () => {
        const d = await unpackBytes(data, z, width * height * 3);
        return d && { width, height, data: d, done };
      },
    };
  }
}
async function unpack16(data, z, n) {
  if (!(data instanceof Blob) || (z && !canZip)) return null;
  try {
    const buf = z
      ? await new Response(
          data.stream().pipeThrough(new DecompressionStream('deflate')),
        ).arrayBuffer()
      : await data.arrayBuffer();
    return buf.byteLength === n * 2 ? new Int16Array(buf) : null;
  } catch (err) {
    console.warn('保存したブレ補正の差分を読めませんでした', err);
    return null;
  }
}
/**
 * 仕上げの計算をしている写真を覚えておく（計算の途中でアプリが落ちたかを、次に開いたとき知るため）。null で消す。
 * 同じ写真・同じ値で続けて落ちたら、回数を数える（2 回落ちたら、次は自動では計算しない）
 */
function markHeavy(id, key) {
  const m = prefs.get('heavy', null);
  const mark = {
    id,
    key,
    n: m && m.id === id && m.key === key ? (m.n || 1) + 1 : 1,
    t: Date.now(),
  };
  prefs.set('heavy', mark);
  return mark;
}
/** 計算が終わった・止めた（前の計算を止めてすぐ次を始めたときは、次の計算の印を消さない） */
function clearHeavy(mark) {
  if (prefs.get('heavy', null)?.t === mark.t) prefs.set('heavy', null);
}
/** この写真・この値の計算の途中で、2 回続けてアプリが落ちたか */
function crashedTwice(id, key) {
  const m = prefs.get('heavy', null);
  return !!m && m.id === id && m.key === key && m.n >= 2;
}
/** 2 回続けて落ちたときは、自動では計算せず、続けるかを聞く（写真は補正前のまま。編集の値は残っている） */
function showPaused() {
  if (E.pausedEl?.isConnected) return;
  const close = () => box.remove();
  const box = h(
    'div',
    { class: 'suggest', role: 'region', 'aria-label': 'お知らせ' },
    h(
      'p',
      {},
      h('b', {}, '仕上げの途中で、アプリが 2 回止まりました。'),
      '端末のメモリが足りなかったようです。ほかのアプリやタブを閉じてから「続ける」を押してください。編集した内容は残っています。',
    ),
    h(
      'div',
      { class: 'suggest-actions' },
      btn(
        '続ける',
        () => {
          close();
          E.hqForce = true;
          E.hq = null;
          scheduleLowlight();
        },
        'primary small',
      ),
      btn('あとで', close, 'ghost small'),
    ),
  );
  for (const ev of ['pointerdown', 'dblclick', 'wheel'])
    box.addEventListener(ev, (e) => e.stopPropagation()); // 写真の上の操作にしない
  E.pausedEl = box;
  E.stageEl?.append(box);
}
/** iPhone・iPad: 重い計算の前に、作り直せるもの（画素の写し・使っていない AI）を片付ける */
function freeForHeavy() {
  E.baseData = null;
  E.faceData = null;
  releaseFaceRec();
  releaseSkinSeg();
}
/** 保存しておいた補正の結果を、編集の値が同じなら読み込む（違えば null） */
async function loadHq(rec) {
  if (
    !rec ||
    rec.fmt !== HQ_FMT ||
    rec.key !== hqKey(E.state) ||
    rec.W !== E.W ||
    rec.H !== E.H ||
    rec.space !== COLOR_SPACE
  )
    return null;
  return unpackPixels(rec.data, rec.z, rec.W, rec.H);
}
/**
 * 保存しておいた途中の結果を、計算の取っておき（E.hqCache）に入れる。canvas は読み込んだ補正の結果（仕上がりの鍵が今の編集と違うときは null）。
 * 仕上がりが違っても、途中の結果はそれぞれの鍵が合えば使う（本人の写真を外した・顔 AI を変えた直後にアプリが落ちても、開き直したとき
 * ノイズ除去・ブレ補正からやり直さず、変えた所だけ計算し直す）。
 * 顔 AI の前の写真は、使うときに読み込む（いつもメモリに置いておくと、iPhone で足りなくなる）
 */
function seedHqCache(rec, canvas) {
  const K = stageKeys(E.state.adj, E.state);
  const c = (E.hqCache ||= {});
  if (
    !rec ||
    rec.fmt !== HQ_FMT ||
    (rec.raw ?? null) !== (E.rawKey ?? null) ||
    rec.W !== E.W ||
    rec.H !== E.H ||
    rec.space !== COLOR_SPACE
  )
    return;
  const z = rec.z;
  if (rec.pf?.key === K.pfKey) E.pfPack = rec.pf;
  // 顔 AI もぼかしも使わないときは、仕上がりが顔 AI の前の写真と同じ
  if (canvas && !K.fa && !K.bk && rec.pfKey === K.pfKey) {
    const { data } = rec;
    c.pf = { key: K.pfKey, load: () => unpackPixels(data, z, E.W, E.H) };
  } else if (rec.pf?.key === K.pfKey) {
    const { data } = rec.pf;
    c.pf = { key: K.pfKey, load: () => unpackPixels(data, z, E.W, E.H) };
  }
  if (K.fa && rec.fa?.key === K.faKey && Array.isArray(rec.fa.faces))
    c.fa = {
      key: K.faKey,
      faces: rec.fa.faces,
      canvas: canvas && !K.bk ? canvas : null,
      amount: E.state.faceai.amount,
    };
  if (K.bk && rec.bk?.key === K.bkKey) c.bk = { key: K.bkKey, res: rec.bk.res };
  if (rec.bs?.key === K.bsKey) c.bs = { key: K.bsKey, src: rec.bs.src };
  // 暗所補正・ブレ補正の後の写真（全体 AI を使っていなければ、顔 AI の前の写真と同じ）・全体 AI の差分・くっきりの重み
  if (rec.a0?.key === K.bsKey) {
    E.a0Pack = rec.a0;
    const { data } = rec.a0;
    c.a0 = { key: K.bsKey, load: () => unpackPixels(data, z, E.W, E.H) };
  } else if (!K.wh && c.pf) c.a0 = { key: K.bsKey, load: c.pf.load };
  if (rec.whs?.key === K.whKey) {
    E.whPack = rec.whs;
    const { data, width, height, done = null } = rec.whs;
    c.whs = {
      key: K.whKey,
      done,
      load: async () => {
        const d = await unpackBytes(data, z, width * height * 3);
        return d && { width, height, data: d, done };
      },
    };
  }
  if (rec.cm?.key === K.cmKey) c.cm = rec.cm;
  if (rec.pfKey === K.pfKey)
    c.lastA = { db: K.db ? E.state.adj.deblur : null, cr: K.cr ? E.state.adj.crisp : null };
}
/** 書き出しの暗所補正の先読みの鍵（暗所補正を使わないときは null）。書き出しの補正の結果を決める値だけ */
const preKey = (st) =>
  lowlightActive(st.adj)
    ? JSON.stringify([st.adj.noise, st.adj.lowlight, deblurActive(st.adj)])
    : null;
/**
 * 書き出しの暗所補正（元の大きさの写真）を、編集画面で補正が済んだあとに先に計算しておく（fullres.js の precomputeLowlight）。
 * 編集用に縮めている大きな写真（1,670万画素より大きい）は、書き出しで元の写真から補正し直すので、その分だけ書き出しを待つ時間が短くなる。
 * 結果は書き出しで計算するのと同じ。メモリを使うので、パソコン・Android だけ（iPhone・iPad はしない）。RAW は書き出しで現像し直すのでしない
 */
function startPrecompute() {
  const key = preKey(E.state);
  if (!key || E.pre?.key === key || lowMemory() || E.rawLin || !(E.proj.w > E.W || E.proj.h > E.H))
    return;
  E.pre?.ctrl.abort();
  const e0 = E;
  const ctrl = new AbortController();
  const adj = { ...E.state.adj };
  const promise = (async () => {
    const full = await loadFull(e0.proj, await db.getBlob(e0.id), e0.state, null);
    try {
      if (ctrl.signal.aborted) throw new DOMException('中止', 'AbortError');
      if (Math.max(full.width, full.height) > e0.engine.maxSize) return null; // 書き出しで縮めるときは使わない
      return await precomputeLowlight({
        full,
        work: e0.base,
        options: lowlightOptions(adj),
        deblur: deblurActive(adj),
        signal: ctrl.signal,
      });
    } finally {
      full.close?.();
    }
  })();
  promise.catch((err) => {
    if (err.name !== 'AbortError') console.warn('書き出しの先読み', err);
    if (e0.pre?.promise === promise) e0.pre = null;
  });
  E.pre = { key, ctrl, promise };
}
/**
 * 丸い円の進み具合（真ん中に %）。set(0〜100) で進め、set(null) は「準備中」（円が回る）
 */
function progressRing(label) {
  const num = h('b', { class: 'ring-num' });
  const el = h(
    'div',
    {
      class: 'ring',
      role: 'progressbar',
      'aria-label': label,
      'aria-valuemin': 0,
      'aria-valuemax': 100,
    },
    num,
  );
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('aria-hidden', 'true');
  const circle = (cls) => {
    const c = document.createElementNS(NS, 'circle');
    for (const [k, v] of Object.entries({ class: cls, cx: 24, cy: 24, r: 21, pathLength: 100 }))
      c.setAttribute(k, v);
    svg.append(c);
    return c;
  };
  circle('ring-bg');
  const fg = circle('ring-fg');
  el.prepend(svg);
  const set = (p) => {
    el.classList.toggle('spin', p == null);
    if (p == null) {
      el.removeAttribute('aria-valuenow');
      num.textContent = '';
      fg.style.strokeDashoffset = '75';
      return;
    }
    el.setAttribute('aria-valuenow', p);
    num.textContent = `${p}%`;
    fg.style.strokeDashoffset = String(100 - p);
  };
  set(0);
  return { el, set };
}
/** 写真の上の進み具合（真ん中のポップアップ。t: 0〜1、null で隠す） */
const HQ_STILL = 20_000; // % がこれだけ変わらなければ「計算しています」と添える（iPhone のブレ補正は、% が 1 つ進むのに 30 秒ほどかかることがある）
function hqBar(t) {
  if (!E?.hqEl) return;
  E.hqEl.hidden = t == null;
  if (t == null) {
    clearInterval(E.hqTick);
    E.hqTick = 0;
    E.hqT = null;
    E.hqHint = '';
    E.hqEta = null;
    return;
  }
  const p = Math.min(99, Math.floor(t * 100));
  if (E.hqT == null || t < E.hqT) E.hqEta = makeEta(); // 計算の始まり
  const eta = fmtEta(E.hqEta.update(t)); // 最近の進む速さからの残り時間（「あと約 2 分」）
  if (E.hqT == null || Math.floor(E.hqT * 100) !== p) E.hqAt = Date.now(); // % が変わった時刻
  E.hqT = t;
  E.hqRing.set(p);
  // いま計算している項目だけ（済んでいて使い回すものは出さない）。長く同じ % のときは、止まっていないと分かるように添える
  const still = Date.now() - E.hqAt >= HQ_STILL;
  const note = E.hqHint || (still ? '計算しています。そのままお待ちください' : '');
  E.hqEl.querySelector('span').textContent =
    `${E.hqSteps?.length ? E.hqSteps.join('・') : '仕上げています'}… 残り${100 - p}%${eta ? `・${eta}` : ''}${note ? `（${note}）` : ''}`;
  if (!E.hqTick) {
    const e0 = E;
    E.hqTick = setInterval(() => {
      if (E !== e0 || e0.hqT == null) clearInterval(e0.hqTick);
      else hqBar(e0.hqT);
    }, 1000);
  }
}
/** 編集用の大きさの元写真の画素（美肌の判定と、AI の肌の地図の指紋に使う） */
function baseImageData() {
  // 暗所補正ができていれば、補正したもの（美肌・リップの AI は、明るくした写真の方がよく見分ける）
  if (!E.baseData)
    E.baseData = ctx2d(toCanvas(srcBase(), E.W, E.H), { willReadFrequently: true }).getImageData(
      0,
      0,
      E.W,
      E.H,
    );
  return E.baseData;
}
/**
 * 顔 AI の画面で顔を見つける写真の画素。顔 AI・全体 AI・背景のぼかしを当てる前のもの（当てた後の写真で探し直すと、AI で描き直した顔を
 * 少しずれた位置でもう 1 つ見つけることがある）。暗所補正をしているときは、補正した写真（暗いままだと顔を見落とす）
 */
async function faceImageData() {
  const ll = lowlightActive(E.state.adj);
  const db = deblurActive(E.state.adj);
  const c = E.hqCache || {};
  const K = stageKeys(E.state.adj, E.state);
  let from = null;
  let load = null;
  if (!ll && !db) from = E.base;
  else if (ll && c.ll?.key === K.llKey && c.ll.canvas) from = c.ll.canvas;
  else if (c.pf?.key === K.pfKey) {
    from = c.pf;
    load = c.pf.load;
  } // 開き直したとき: 保存しておいた、顔 AI の前の写真
  if (!from) return baseImageData();
  if (E.faceData?.from !== from) {
    const cv = load ? await load() : from;
    if (!cv) return baseImageData();
    const t = toCanvas(cv, E.W, E.H);
    E.faceData = {
      from,
      data: ctx2d(t, { willReadFrequently: true }).getImageData(0, 0, E.W, E.H),
    };
    dropCanvas(t);
    if (load) dropCanvas(cv);
  }
  return E.faceData.data;
}
/**
 * 美肌を使うとき、AI で人物の肌（顔・首・腕）を見分ける（はじめての 1 回は、AI の読み込みに少し時間がかかる）。
 * できたら美肌を計算し直す。使えない端末では、今までどおり色だけで判定する
 */
function maybeSkinSeg() {
  if (E.segBusy || E.segFailed) return;
  const bd = baseImageData();
  if (skinSegFor(bd)) return;
  E.segBusy = true;
  E.stageEl.classList.add('busy', 'seg');
  const e0 = E;
  ensureSkinSeg(bd).then((ok) => {
    if (E !== e0) return;
    E.segBusy = false;
    E.stageEl.classList.remove('busy', 'seg');
    if (!ok) {
      E.segFailed = true;
      return;
    }
    E.skinCache = {};
    rebuildSource();
    requestRender();
  });
}
/** 修復を1つ足す（全部やり直さず、その場所だけ書き換える） */
function addRetouch(op) {
  if (E.state.retouch.length >= S.MAX_RETOUCH) {
    toast('修復・モザイクは300個までです');
    return;
  }
  E.state.retouch.push(op);
  if (!E.src) {
    const r = retouchCanvas(srcBase(), [], null);
    E.src = r.canvas;
  }
  const ctx = ctx2d(E.src, { willReadFrequently: true });
  if (!E.srcData) E.srcData = ctx.getImageData(0, 0, E.W, E.H);
  applyRetouch(E.srcData, [op]);
  ctx.putImageData(E.srcData, 0, 0);
  E.engine.setSource(E.src, E.W, E.H);
  E.retouchKey = sourceKey(E.state);
  E.small = null;
}
function maskKey() {
  return JSON.stringify(
    E.state.locals.filter((l) => l.type === 'brush').map((l) => [l.id, l.strokes]),
  );
}
function rebuildMask() {
  E.mask = buildMask(E.state, E.W, E.H, E.maskCache);
  E.engine.setMask(E.mask);
  E.maskKey = maskKey();
}

/** 小さな元画像（自動補正・フィルターの見本・色の取得用） */
function smallSource() {
  if (!E.small) {
    const s = Math.min(1, 320 / Math.max(E.W, E.H));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(E.W * s));
    c.height = Math.max(1, Math.round(E.H * s));
    ctx2d(c, { willReadFrequently: true }).drawImage(E.src || E.base, 0, 0, c.width, c.height);
    E.small = c;
  }
  return E.small;
}
/**
 * 自動補正が見る写真（長い辺 320）。暗所補正・ブレ補正をしているときは、補正したもの（画面に見えているもの）。
 * 前は暗いままの元の写真で決めていたので、暗所補正で明るくした上にさらに露光・白レベルを足し、顔が白く絵のようになっていた。
 * 暗所補正の計算中で、見本もまだないときは null（できてから当てる）
 */
function autoSource() {
  const src = hqView() || toneView();
  if (!src) return lowlightActive(E.state.adj) ? null : smallSource();
  const s = Math.min(1, 320 / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * s));
  c.height = Math.max(1, Math.round(src.height * s));
  ctx2d(c, { willReadFrequently: true }).drawImage(src, 0, 0, c.width, c.height);
  return c;
}
/** 自動補正の値（露光・白黒レベル・ホワイトバランスなど）を決める。暗所補正の計算中なら null */
function autoValues() {
  const c = autoSource();
  if (!c) return null;
  const d = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  return autoAdjust(histogram(d), d);
}
/** ✦ 自動補正。暗所補正の計算中なら、できてから当てる（計算が終わった所で呼び直す） */
function runAuto() {
  const v = autoValues();
  if (!v) {
    if (!E.autoPending) toast('明るさ補正ができてから、自動補正します');
    E.autoPending = true;
    return;
  }
  E.autoPending = false;
  Object.assign(E.state.adj, v);
  commit();
  requestRender();
  toast('自動補正しました（各スライダーで調整できます）');
  if (E.tool === 'auto') buildPanel();
}
function sampleSource(s, t, rad = 2) {
  const c = smallSource();
  const ctx = ctx2d(c, { willReadFrequently: true });
  const x = Math.round(s * (c.width - 1));
  const y = Math.round(t * (c.height - 1));
  const d = ctx.getImageData(
    Math.max(0, x - rad),
    Math.max(0, y - rad),
    rad * 2 + 1,
    rad * 2 + 1,
  ).data;
  let r = 0;
  let g = 0;
  let b = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) {
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
  }
  return [r / n / 255, g / n / 255, b / n / 255];
}

/**
 * 暗い写真か（舞台・夜の室内など）。編集用の小さな写真で、明るさの真ん中と上の方（9 割の所）を見る。
 * 実写で: 舞台の写真（ISO1600）は真ん中 27〜68・9 割 33〜121、日中・日陰の写真は真ん中 78 以上か 9 割 151 以上
 */
function looksDark() {
  const c = smallSource();
  const d = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  const hist = new Uint32Array(256);
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) hist[(d[i] * 54 + d[i + 1] * 183 + d[i + 2] * 19) >> 8]++;
  const at = (q) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= n * q) return v;
    }
    return 255;
  };
  return at(0.5) < 72 && at(0.9) < 140;
}
/**
 * 暗い写真のおまかせ。ノイズ軽減 50・明るさ補正 50 で、写真ごとに自動で決めた強さになる
 * （顔の肌の明るさ・写真全体の明るさから明るくする量を、明るくする量からノイズ軽減の強さを決める。restoration-lowlight.js の planTone・autoNr）
 */
const DARK_RECIPE = { lowlight: 50, noise: 50 };
const isDarkRecipe = (adj) =>
  adj.lowlight === DARK_RECIPE.lowlight && adj.noise === DARK_RECIPE.noise;
/** 暗い写真を開いたら、何も押さなくても、おまかせで明るくする（「暗い写真を明るく」の切り替えで止められる） */
const autoDark = () => prefs.get('autoDark', true) === true;
function applyDarkRecipe() {
  Object.assign(E.state.adj, DARK_RECIPE);
  commit();
  syncHistoryButtons();
  requestRender();
  if (E.tool === 'auto') buildPanel();
  toast('明るくしています…', 5000);
}
/**
 * 開いた写真が暗くて、まだ編集していなければ、おまかせで明るくする（写真の上に「元に戻す」を出す）。
 * 自動で明るくしない設定のときは、「明るくする」をすすめる
 */
function suggestDark() {
  if (S.isEdited(E.state) || !looksDark()) return;
  const close = () => box.remove();
  const auto = autoDark();
  const box = h(
    'div',
    { class: 'suggest', role: 'region', 'aria-label': 'おすすめ' },
    auto
      ? h('p', {}, h('b', {}, '暗い写真なので、'), '明るさとノイズを自動で整えました。')
      : h('p', {}, h('b', {}, '暗い写真です。'), 'ノイズを取ってから明るくできます。'),
    h(
      'div',
      { class: 'suggest-actions' },
      ...(auto
        ? [
            btn('OK', close, 'primary small'),
            btn(
              '元に戻す',
              () => {
                close();
                undo();
              },
              'ghost small',
            ),
          ]
        : [
            btn(
              '✦ 明るくする',
              () => {
                close();
                setTool('auto');
                applyDarkRecipe();
              },
              'primary small',
            ),
            btn('そのまま', close, 'ghost small'),
          ]),
    ),
  );
  for (const ev of ['pointerdown', 'dblclick', 'wheel'])
    box.addEventListener(ev, (e) => e.stopPropagation()); // 写真の上の操作にしない
  E.suggestEl = box;
  E.stageEl.append(box);
  if (auto) {
    Object.assign(E.state.adj, DARK_RECIPE);
    commit();
    syncHistoryButtons();
    requestRender();
    if (E.tool === 'auto') buildPanel();
  }
}

// ── 履歴（元に戻す・やり直す）と保存 ──
function commit() {
  if (!E || S.sameState(E.state, E.committed)) return;
  E.undo.push(E.committed);
  if (E.undo.length > 100) E.undo.shift();
  E.committed = S.clone(E.state);
  E.redo = [];
  syncHistoryButtons();
  scheduleSave();
}
function undo() {
  if (!E?.undo.length) return;
  commit();
  E.redo.push(E.committed);
  E.committed = E.undo.pop();
  replaceState();
}
function redo() {
  if (!E?.redo.length) return;
  E.undo.push(E.committed);
  E.committed = E.redo.pop();
  replaceState();
}
function replaceState() {
  E.state = S.clone(E.committed);
  if (sourceKey(E.state) !== E.retouchKey) rebuildSource();
  if (maskKey() !== E.maskKey) {
    E.maskCache.clear();
    rebuildMask();
  }
  if (E.sel && !E.state.locals.some((l) => l.id === E.sel)) E.sel = null;
  syncHistoryButtons();
  buildPanel();
  requestRender();
  scheduleSave();
}
let saveTimer = 0;
let thumbTimer = 0;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 400);
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(saveThumb, 2500);
}
function flushSave() {
  if (!E || !saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = 0;
  E.proj = { ...E.proj, state: S.clone(E.committed), updated: Date.now() };
  db.putProject(E.proj).catch((e) =>
    toast(
      db.isFull(e)
        ? '端末の空きが足りないので、編集を保存できませんでした。使わない写真を削除してください'
        : '保存できませんでした（容量不足の可能性があります）',
      5000,
    ),
  );
}
async function saveThumb() {
  if (!E) return;
  if (E.showOriginal) {
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(saveThumb, 2500);
    return;
  } // 編集前を表示中は、編集後に戻ってから
  const t = await thumbBlob(E.view);
  if (!E || !t) return;
  E.proj = {
    ...E.proj,
    thumb: t,
    thumbV: THUMB_V,
    state: S.clone(E.committed),
    updated: Date.now(),
  };
  db.putProject(E.proj).catch(() => {});
}

// ── 描画 ──
/** 拡大・移動の見た目だけを変える（写真の描き直しはしない） */
function applyZoom() {
  E.wrap.style.transform = `translate(${E.pan[0]}px, ${E.pan[1]}px) scale(${E.zoom})`;
  const pct = `${Math.round(E.zoom * 100)}%`;
  if (E.zoomLabel) E.zoomLabel.textContent = pct;
  if (E.zoomPct) {
    E.zoomPct.textContent = pct;
    E.zoomFit.setAttribute('aria-label', `全体表示に戻す（今 ${pct}）`);
  }
  E.stageEl.classList.toggle('zoomed', E.zoom > 1); // スマホでは、拡大している間だけ倍率と「戻す」を出す
}
function requestRender() {
  if (!E || E.raf) return;
  E.raf = requestAnimationFrame(() => {
    E.raf = 0;
    renderNow();
  });
}
/** 指で操作している間は、プレビューを小さく描いて軽くする（離したら元の細かさで描き直す） */
let interactTimer = 0;
function interacting() {
  if (!E) return;
  E.fast = true;
  clearTimeout(interactTimer);
  interactTimer = setTimeout(() => {
    if (E) {
      E.fast = false;
      requestRender();
    }
  }, 220);
}
function renderNow() {
  if (!E) return;
  const orig = E.showOriginal;
  const st = orig ? { ...S.defaultState(), geo: S.defaultState().geo } : E.state;
  const out = outputSize(st.geo, E.W, E.H);
  const stage = E.stageEl.getBoundingClientRect();
  const dpr = Math.min(3, devicePixelRatio || 1);
  // 枠・余白を含めた大きさで画面に収める
  const f = st.frame;
  const m = Math.min(out.w, out.h);
  const b = (f.width / 100) * m * 2;
  let cw = out.w + b;
  let ch = out.h + b;
  if (f.pad !== 'none') {
    const [a, c] = f.pad.split(':').map(Number);
    if (cw / ch > a / c) ch = cw / (a / c);
    else cw = ch * (a / c);
  }
  const pad = stage.width >= 700 ? 80 : 20; // スマホは余白を少なく、写真を大きく（切り抜きの角の印が収まるぶんだけ） // 広い画面では、Canva のように写真のまわりに余白をとる
  const fit0 = Math.min(
    ((stage.width - pad) * dpr) / cw,
    ((stage.height - pad) * dpr) / ch,
    PREVIEW_MAX / Math.max(cw, ch),
    1,
  );
  // 拡大中は、拡大したぶん細かく描く（引き伸ばすとぼやけるので）。元写真の画素数と GPU の上限まで
  const zk = Math.max(
    1,
    Math.min(E.zoom, 1 / fit0, Math.min(ZOOM_MAX, E.engine.maxSize) / (Math.max(cw, ch) * fit0)),
  );
  const k = zk * (E.fast ? 0.5 : 1); // 画面上の大きさは変えず、描く細かさだけを変える
  const fit = fit0 * k;
  const pw = Math.max(1, Math.round(out.w * fit));
  const ph = Math.max(1, Math.round(out.h * fit));
  // 明るさ補正を変えて仕上げ直している間は、縮めた見本を GPU の元にする（修復・美肌は、仕上がってから当て直す）
  const tv = orig ? null : toneView();
  if (tv) {
    if (E.toneShown !== tv || E.toneVer !== E.tone.ver) {
      E.engine.setSource(tv, E.W, E.H);
      E.engine.setResidual(null);
      E.toneShown = tv;
      E.toneVer = E.tone.ver;
    }
  } else if (E.toneShown) rebuildSource();
  else if (!orig && srcBase() !== E.srcBaseUsed) rebuildSource(); // 暗所補正の値が変わったら、計算し直すまで元の写真＋簡易版で
  const eff = effective(!orig && (hqView() || tv) ? withoutLowlight(st) : st);
  const showMask =
    E.tool === 'local' && E.showMask && E.sel ? st.locals.findIndex((l) => l.id === E.sel) : -1;
  if (E.maskDirty) {
    E.mask = buildMask(E.state, E.W, E.H, E.maskCache);
    E.engine.setMask(E.mask);
    E.maskDirty = false;
  }
  E.engine.render(eff, pw, ph, { bypass: orig, showMask });
  E.L = compose(E.view, E.glCanvas, st);
  E.view.style.width = `${E.view.width / dpr / k}px`;
  E.view.style.height = `${E.view.height / dpr / k}px`;
  applyZoom();
  E.origBadge.hidden = !orig;
  drawHandles();
  scheduleHistogram();
  scheduleLowlight();
}
let histTimer = 0;
function scheduleHistogram() {
  clearTimeout(histTimer);
  histTimer = setTimeout(() => {
    if (!E) return;
    E.hist = histogram(E.engine.readSmall().data);
    for (const c of document.querySelectorAll('canvas.histo')) drawHistogram(c, E.hist);
    for (const c of document.querySelectorAll('canvas.curve-bg'))
      drawHistogram(c, E.hist, c.dataset.ch);
  }, 150);
}
function drawHistogram(c, hist, only) {
  const ctx = ctx2d(c);
  const w = c.width;
  const hh = c.height;
  ctx.clearRect(0, 0, w, hh);
  const max = Math.max(1, ...['r', 'g', 'b'].flatMap((k) => hist[k].slice(2, 254)));
  const dark = isDark();
  ctx.globalCompositeOperation = dark ? 'lighter' : 'multiply'; // 重なった所が、暗い画面では明るく・明るい画面では濃く
  for (const [k, col] of only
    ? [[only, dark ? 'rgba(200,200,210,.45)' : 'rgba(70,72,90,.35)']]
    : dark
      ? [
          ['r', 'rgba(255,80,80,.55)'],
          ['g', 'rgba(80,220,120,.5)'],
          ['b', 'rgba(90,140,255,.6)'],
        ]
      : [
          ['r', 'rgba(229,72,77,.45)'],
          ['g', 'rgba(47,158,91,.45)'],
          ['b', 'rgba(59,111,224,.5)'],
        ]) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, hh);
    for (let i = 0; i < 256; i++)
      ctx.lineTo((i / 255) * w, hh - Math.min(1, hist[k][i] / max) * hh);
    ctx.lineTo(w, hh);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
}

// ── 編集画面の組み立て ──
function buildEditor() {
  document.title = `${E.proj.name} — てもとフォト`;
  E.view = h('canvas', {
    class: 'view',
    role: 'img',
    'aria-label': `編集中の写真: ${E.proj.name}`,
  });
  E.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  E.svg.classList.add('handles');
  E.wrap = h('div', { class: 'view-wrap' }, E.view, E.svg);
  E.origBadge = h('div', { class: 'orig-badge', hidden: true }, '編集前');
  E.hqRing = progressRing('暗い写真の補正の進捗');
  E.hqEl = h(
    'div',
    { class: 'hq-status prog-card', role: 'status', hidden: true },
    E.hqRing.el,
    h('span', {}),
  );
  E.stageEl = h('div', { class: 'stage', tabindex: '-1' }, E.wrap, E.origBadge, E.hqEl);
  setupPointer(E.stageEl);
  E.undoBtn = h(
    'button',
    {
      type: 'button',
      class: 'icon',
      'aria-label': '元に戻す（Ctrl+Z）',
      title: '元に戻す（Ctrl+Z）',
      onclick: undo,
    },
    uiIcon('undo'),
  );
  E.redoBtn = h(
    'button',
    {
      type: 'button',
      class: 'icon',
      'aria-label': 'やり直す（Ctrl+Shift+Z）',
      title: 'やり直す（Ctrl+Shift+Z）',
      onclick: redo,
    },
    uiIcon('redo'),
  );
  const CMP_LABEL = '編集前を表示（タップで切り替え・押している間だけでも・\\ キー）';
  const cmp = h(
    'button',
    {
      type: 'button',
      class: 'icon',
      'aria-label': CMP_LABEL,
      title: CMP_LABEL,
      'aria-pressed': 'false',
    },
    uiIcon('compare'),
  );
  const setOrig = (v) => {
    if (!E || E.showOriginal === v) return;
    E.showOriginal = v;
    cmp.setAttribute('aria-pressed', String(v));
    requestRender();
  };
  // さっとタップしたら、編集前の表示を切り替える（もう一度タップで戻る）。長押しは、押している間だけ編集前
  let press = null;
  cmp.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    press = { t: performance.now(), was: !!E?.showOriginal };
    setOrig(true);
  });
  cmp.addEventListener('pointerup', () => {
    if (!press) return;
    const tap = performance.now() - press.t < 350;
    setOrig(tap ? !press.was : false);
    press = null;
  });
  for (const ev of ['pointerleave', 'pointercancel'])
    cmp.addEventListener(ev, () => {
      if (press) {
        setOrig(press.was);
        press = null;
      }
    });
  cmp.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      setOrig(true);
    }
  });
  cmp.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') setOrig(false);
  });
  E.setOrig = setOrig;
  const menu = h(
    'details',
    { class: 'menu' },
    h('summary', { 'aria-label': 'そのほかの操作', title: 'そのほかの操作' }, uiIcon('more')),
    h(
      'div',
      { class: 'menu-list' },
      iconize(h('button', { type: 'button', onclick: openInfo }, '写真の情報'), 'info', '情報'),
      iconize(
        h(
          'button',
          {
            type: 'button',
            onclick: (e) => {
              prefs.set('clip', S.presetPart(E.state));
              toast('編集をコピーしました（写真一覧で別の写真に貼り付けられます）');
            },
          },
          '編集をコピー',
        ),
        'copy',
        'コピー',
      ),
      iconize(
        h(
          'button',
          {
            type: 'button',
            onclick: (e) => {
              const c = prefs.get('clip', null);
              if (!c) {
                toast('コピーした編集がありません');
                return;
              }
              E.state = S.applyPreset(E.state, c);
              commit();
              buildPanel();
              requestRender();
            },
          },
          '編集を貼り付け',
        ),
        'paste',
        '貼り付け',
      ),
      iconize(
        h(
          'button',
          {
            type: 'button',
            onclick: async () => {
              const blob = await db.getBlob(E.id);
              const id = uid();
              try {
                await db.addProject(
                  {
                    ...E.proj,
                    id,
                    name: `${E.proj.name}（コピー）`,
                    created: Date.now(),
                    updated: Date.now(),
                    state: S.clone(E.committed),
                  },
                  blob,
                );
              } catch (e) {
                toast(
                  db.isFull(e)
                    ? '端末の空きが足りないので、複製できませんでした'
                    : '複製できませんでした',
                );
                return;
              }
              toast('複製しました');
              openEditor(id);
            },
          },
          '複製して別の編集を作る',
        ),
        'duplicate',
        '複製',
      ),
      h(
        'div',
        { class: 'menu-mode' },
        toggle('スペシャリストモード（隠した道具も全部出す）', specialist(), (v) => {
          prefs.set('specialist', v);
          menu.open = false;
          buildRail();
          const sh = shownTools(!!E.rawLin);
          setTool(sh.includes(E.tool) ? E.tool : sh[0], { keepSide: true });
          toast(
            v
              ? 'スペシャリストモード: すべての道具を表示します'
              : 'スペシャリストモードを終了しました',
          );
        }).el,
      ),
      iconize(
        h('button', { type: 'button', onclick: openToolPicker }, '表示する道具を選ぶ…'),
        'adjust',
        '道具選び',
      ),
      themeButton({ withLabel: true }),
      updateButton(toast, { withLabel: true }),
      iconize(
        h(
          'button',
          {
            type: 'button',
            class: 'danger',
            onclick: () =>
              confirmBox('すべての編集を消して、元の写真に戻します。', 'リセット', () => {
                E.state = S.defaultState();
                E.sel = null;
                rebuildSource();
                E.maskCache.clear();
                rebuildMask();
                commit();
                buildPanel();
                requestRender();
              }),
          },
          'すべての編集をリセット',
        ),
        'reset',
        'リセット',
      ),
    ),
  );
  // 項目を選んだら・外側を押したらメニューを閉じる
  menu.addEventListener('click', (e) => {
    if (e.target.closest('.menu-list button')) menu.open = false;
  });
  E.closeMenu = (e) => {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  };
  document.addEventListener('pointerdown', E.closeMenu);
  E.panel = h('div', { class: 'panel', role: 'tabpanel', id: 'panel' });
  // 下のバー: ✕（この項目で変えたことを取り消す）・項目の名前・✓（決めて、項目の一覧へ戻る）
  E.sideTitle = h('h2', { class: 'side-name' });
  E.side = h(
    'aside',
    { class: 'side', id: 'side', 'aria-label': '道具の設定' },
    E.panel,
    h(
      'div',
      { class: 'side-bar' },
      h(
        'button',
        {
          type: 'button',
          class: 'side-cancel',
          'aria-label': 'キャンセル',
          title: 'この項目で変えたことを取り消す',
          onclick: cancelItem,
        },
        uiIcon('close'),
      ),
      E.sideTitle,
      h(
        'button',
        {
          type: 'button',
          class: 'side-done',
          'aria-label': '完了',
          title: '決めて、項目の一覧へ戻る',
          onclick: () => setSide(false),
        },
        uiIcon('check'),
      ),
    ),
  );
  E.tabs = h('nav', {
    class: 'tabs rail',
    role: 'tablist',
    'aria-label': '種類',
    'aria-orientation': 'vertical',
  });
  E.items = h('nav', { class: 'items', role: 'tablist', 'aria-label': '項目' });
  buildRail();
  // 表示の拡大・縮小（Canva の右下のように）
  E.zoomLabel = h(
    'button',
    {
      type: 'button',
      class: 'zoom-val',
      title: '画面に合わせる（0 キー）',
      'aria-label': '表示の大きさ（押すと画面に合わせる）',
      onclick: () => setZoom(1),
    },
    '100%',
  );
  // スマホ（幅 599px 以下）は − ＋ を出さず、拡大している間だけ「250% ⤢ 戻す」の 1 つのボタン
  E.zoomPct = h('span', { class: 'zoom-pct' }, '100%');
  E.zoomFit = h(
    'button',
    {
      type: 'button',
      class: 'zoom-fit',
      title: '全体表示に戻す',
      'aria-label': '全体表示に戻す',
      onclick: () => setZoom(1),
    },
    E.zoomPct,
    uiIcon('fit'),
    '戻す',
  );
  const zoomBar = h(
    'div',
    { class: 'zoom', role: 'group', 'aria-label': '表示の大きさ' },
    h(
      'button',
      {
        type: 'button',
        'aria-label': '縮小',
        title: '縮小',
        onclick: () => setZoom(E.zoom / 1.25),
      },
      uiIcon('minus'),
    ),
    E.zoomLabel,
    h(
      'button',
      {
        type: 'button',
        'aria-label': '拡大',
        title: '拡大',
        onclick: () => setZoom(E.zoom * 1.25),
      },
      uiIcon('plus'),
    ),
    E.zoomFit,
  );
  for (const ev of ['pointerdown', 'dblclick', 'wheel'])
    zoomBar.addEventListener(ev, (e) => e.stopPropagation()); // 写真の上の操作（切り抜き・修復など）にしない
  E.stageEl.append(zoomBar);
  E.root = h(
    'div',
    { class: 'editor' },
    h(
      'header',
      { class: 'ed-head' },
      h(
        'button',
        {
          type: 'button',
          class: 'back',
          'aria-label': '‹ 写真',
          title: '写真の一覧に戻る',
          onclick: showLibrary,
        },
        uiIcon('back'),
      ),
      h('div', { class: 'ed-hist' }, E.undoBtn, E.redoBtn),
      h('span', { class: 'ed-title' }, E.proj.name),
      h(
        'div',
        { class: 'ed-tools' },
        cmp,
        menu,
        h(
          'button',
          {
            type: 'button',
            class: 'primary export',
            title: '書き出し',
            onclick: () => openExport({}),
          },
          uiIcon('export'),
          h('span', { class: 'export-label' }, '書き出し'),
        ),
      ),
    ),
    // 種類の札の右（パソコンでは下）に「＋」: 隠している道具を出す（表示する道具を選ぶ）。札の列（tablist）の外に置く
    h(
      'div',
      { class: 'rail-box' },
      E.tabs,
      h(
        'button',
        {
          type: 'button',
          class: 'rail-add',
          'aria-label': '表示する道具を選ぶ',
          title: '表示する道具を選ぶ',
          onclick: openToolPicker,
        },
        uiIcon('plus'),
      ),
    ),
    E.items,
    E.side,
    E.stageEl,
  );
  // 編集前を表示したまま、ほかの所（写真・パネル・道具）を触ったら、編集後の表示に戻す
  E.root.addEventListener(
    'pointerdown',
    (e) => {
      if (E?.showOriginal && !press && !cmp.contains(e.target)) setOrig(false);
    },
    true,
  );
  E.root.addEventListener(
    'input',
    () => {
      if (E?.showOriginal) setOrig(false);
    },
    true,
  );
  render(app, E.root);
  syncHistoryButtons();
  E.cat = groupOf(E.tool)[0];
  setTool(E.tool, { keepSide: true });
}
function tabKeys(e) {
  const tabs = [...e.currentTarget.parentElement.children];
  const i = tabs.indexOf(e.currentTarget);
  const next = ['ArrowRight', 'ArrowDown'].includes(e.key);
  const prev = ['ArrowLeft', 'ArrowUp'].includes(e.key);
  const j = next
    ? i + 1
    : prev
      ? i - 1
      : e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : null;
  if (j == null) return;
  e.preventDefault();
  const t = tabs[(j + tabs.length) % tabs.length];
  t.focus();
  t.click();
}
/** スマホ・タブレット（項目を選ぶと、下に項目のスライダーだけを出す画面）か */
const bottomLayout = () => !globalThis.matchMedia || matchMedia('(max-width: 899px)').matches;
/** 種類の列（見せている道具の種類だけ） */
function buildRail() {
  const groups = shownGroups(!!E.rawLin);
  if (!groups.some((x) => x[0] === E.cat)) E.cat = groupOf(E.tool)?.[0] || groups[0][0];
  render(
    E.tabs,
    groups.map(([g, icon, label]) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `tab-${g}`,
          'aria-controls': 'items',
          'aria-selected': String(g === E.cat),
          tabindex: g === E.cat ? '0' : '-1',
          title: label,
          onclick: () => pickGroup(g),
          onkeydown: tabKeys,
        },
        h('span', { class: 'tab-icon', 'aria-hidden': 'true' }, uiIcon(icon)),
        h('span', { class: 'tab-label' }, label),
      ),
    ),
  );
  buildItems();
}
/** 今の項目（顔の道具なら「eyes:lip」のように種類まで） */
const curItem = () => (FX[E.tool]?.modes ? `${E.tool}:${fxMode(E.tool)}` : E.tool);
/** 選んでいる種類の中の項目の列 */
function buildItems() {
  const items = shownGroups(!!E.rawLin).find((x) => x[0] === E.cat)?.[3] || [];
  const cur = curItem();
  render(
    E.items,
    items.map((it) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `item-${it.replace(':', '-')}`,
          'aria-controls': 'side',
          'aria-selected': String(it === cur),
          tabindex: it === cur ? '0' : '-1',
          onclick: () => pickItem(it),
          onkeydown: tabKeys,
        },
        h('span', { class: 'item-icon', 'aria-hidden': 'true' }, itemIcon(it)),
        h('span', { class: 'item-label' }, itemLabel(it)),
      ),
    ),
  );
  E.items
    .querySelector('[aria-selected="true"]')
    ?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  scrollHint(E.items);
}
/** 種類を選ぶ。スマホは項目の列を切り替えるだけ（項目が 1 つなら、すぐ開く）。パソコンは、その種類で前に使った項目を開く */
function pickGroup(g) {
  const items = shownGroups(!!E.rawLin).find((x) => x[0] === g)[3];
  E.cat = g;
  for (const b of E.tabs.children) {
    const on = b.id === `tab-${g}`;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  buildItems();
  if (items.length === 1) pickItem(items[0]);
  else if (!bottomLayout())
    pickItem(E.lastTool?.[g] && items.includes(E.lastTool[g]) ? E.lastTool[g] : items[0]);
}
/** 項目を選ぶ: その項目のスライダーだけを出す（選んだ時の編集を覚えておき、✕ で戻せるように） */
function pickItem(it) {
  const [tool, mode] = it.split(':');
  if (mode) prefs.set(`fx2:${tool}:mode`, mode);
  E.focusSnap = S.clone(E.state);
  setTool(tool);
}
/** ✕: この項目を開いてから変えたことを取り消して、項目の一覧へ戻る（取り消しも「元に戻す」で戻せる） */
function cancelItem() {
  if (E.focusSnap && !S.sameState(E.state, E.focusSnap)) {
    E.state = S.clone(E.focusSnap);
    if (sourceKey(E.state) !== E.retouchKey) rebuildSource();
    if (maskKey() !== E.maskKey) {
      E.maskCache.clear();
      rebuildMask();
    }
    if (E.sel && !E.state.locals.some((l) => l.id === E.sel)) E.sel = null;
    commit();
    buildPanel();
  }
  setSide(false);
}
function setSide(open) {
  if (open && !E.sideOpen) E.focusSnap = S.clone(E.state);
  E.sideOpen = open;
  E.root.classList.toggle('side-closed', !open);
  for (const b of E.items.children)
    b.setAttribute('aria-expanded', String(open && b.getAttribute('aria-selected') === 'true'));
  if (!open) {
    E.wbPick = false;
    E.colorPick = false;
    E.stageHint = '';
    syncStageHint();
  }
  requestRender();
}
/** 写真の上の小さな説明（「唇をタップ」など）。項目を開いている間だけ */
function syncStageHint() {
  if (!E) return;
  if (!E.hintEl) {
    E.hintEl = h('div', { class: 'stage-hint', 'aria-live': 'polite' });
    E.stageEl.append(E.hintEl);
  }
  const t = E.sideOpen ? E.stageHint || '' : '';
  E.hintEl.textContent = t;
  E.hintEl.hidden = !t;
}
function setZoom(z) {
  E.zoom = Math.min(8, Math.max(1, z));
  if (E.zoom === 1) E.pan = [0, 0];
  requestRender();
}
/** 表示する道具を選ぶ（チェックを外した道具は列・タブから隠す。編集はそのまま残る） */
function openToolPicker() {
  const hid = new Set(hiddenTools());
  const boxes = [];
  const save = () => {
    const next = TOOLS.filter((t) => hid.has(t));
    if (TOOLS.filter((t) => t !== 'raw').every((t) => hid.has(t))) {
      toast('道具を1つは表示してください');
      return false;
    }
    prefs.set('hiddenTools', next);
    return true;
  };
  const dlg = h(
    'dialog',
    { class: 'dlg tool-picker', 'aria-labelledby': 'tp-h' },
    h('h2', { id: 'tp-h' }, '表示する道具を選ぶ'),
    h('p', { class: 'hint' }, 'チェックを外した道具を隠します。'),
    h(
      'div',
      { class: 'tp-groups' },
      GROUPS.map(([g, icon, label, tools]) =>
        h(
          'fieldset',
          { class: 'tp-group' },
          h(
            'legend',
            {},
            h('span', { class: 'tp-icon', 'aria-hidden': 'true' }, uiIcon(icon)),
            label,
            g === 'raw' ? h('span', { class: 'muted small' }, '（RAW を開いたとき）') : null,
          ),
          h(
            'div',
            { class: 'tp-tools' },
            groupTools(tools).map((t) => {
              const tg = toggle(TOOL_LABEL[t], !hid.has(t), (v) => {
                if (v) hid.delete(t);
                else hid.add(t);
              });
              boxes.push(tg);
              return tg.el;
            }),
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'dlg-actions' },
      iconize(
        h(
          'button',
          {
            type: 'button',
            class: 'ghost',
            onclick: () => {
              hid.clear();
              for (const b of boxes) b.input.checked = true;
            },
          },
          'すべて表示',
        ),
        'eye',
        'すべて',
      ),
      iconize(
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'やめる'),
        'close',
      ),
      iconize(
        h(
          'button',
          {
            type: 'button',
            class: 'primary',
            onclick: () => {
              if (!save()) return;
              dlg.close();
              if (!E) return;
              buildRail();
              setTool(
                shownTools(!!E.rawLin).includes(E.tool) ? E.tool : shownTools(!!E.rawLin)[0],
                { keepSide: true },
              );
            },
          },
          '決定',
        ),
        'check',
      ),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
function syncHistoryButtons() {
  if (!E) return;
  E.undoBtn.disabled = !E.undo.length && S.sameState(E.state, E.committed);
  E.redoBtn.disabled = !E.redo.length;
}
function setTool(k, { keepSide = false } = {}) {
  if (E.tool === 'skin' && k !== 'skin' && E.showSkin) {
    E.showSkin = false;
    rebuildSource();
  }
  E.tool = k;
  prefs.set('tool', k);
  const it = curItem();
  const g = groupOf(k)[0];
  (E.lastTool ||= {})[g] = it;
  if (E.cat !== g) {
    E.cat = g;
    for (const b of E.tabs.children) {
      const on = b.id === `tab-${g}`;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }
  buildItems();
  E.sideTitle.textContent = itemLabel(it);
  E.panel.setAttribute('aria-label', itemLabel(it));
  // はじめはスマホでは項目の一覧（写真を大きく）、パソコンではパネルを開いておく
  if (!keepSide) setSide(true);
  else if (E.sideOpen === undefined) setSide(!bottomLayout());
  E.wbPick = false;
  E.colorPick = false;
  buildPanel();
  requestRender();
  E.tabs
    .querySelector('[aria-selected="true"]')
    ?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  scrollHint(E.tabs);
}
/** 横にはみ出した列（スマホのタブ・道具の列）は、続きがあることがわかるように右端を薄くする */
function scrollHint(el) {
  if (!el) return;
  const upd = () =>
    el.classList.toggle('more', el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  if (!el.dataset.hint) {
    el.dataset.hint = '1';
    el.addEventListener('scroll', upd, { passive: true });
    globalThis.ResizeObserver && new ResizeObserver(upd).observe(el);
  }
  requestAnimationFrame(upd);
}

// ───────────────────────── 道具ごとのパネル ─────────────────────────
function live(fn) {
  return (v) => {
    fn(v);
    interacting();
    syncHistoryButtons();
    requestRender();
  };
}
function adjSliders(group) {
  return S.ADJ.filter((a) => a[4] === group).map(
    ([k, label, min, max]) =>
      slider({
        label,
        min,
        max,
        value: E.state.adj[k],
        def: S.ADJ_DEFAULT[k] ?? 0,
        onInput: live((v) => {
          E.state.adj[k] = v;
        }),
        onChange: commit,
      }).el,
  );
}
const histo = () => {
  const c = h('canvas', {
    class: 'histo',
    width: 256,
    height: 64,
    role: 'img',
    'aria-label': 'ヒストグラム（明るさの分布）',
  });
  if (E.hist) drawHistogram(c, E.hist);
  return c;
};
/**
 * 説明文。スマホでは写真の下のパネルが低いので、長い説明は最初の 1 文だけ見せて、残りは「続き」で開く
 * （開いたかどうかは覚えておき、ほかの説明も同じにする）。パソコンの幅では全部見せる
 */
const narrow = matchMedia('(max-width: 599px)');
const hint = (t) => {
  const cut = t.indexOf('。') + 1;
  if (!narrow.matches || cut <= 0 || cut >= t.length - 8 || t.length < 70)
    return h('p', { class: 'hint' }, t);
  const d = h(
    'details',
    { class: 'hint more-hint', open: prefs.get('hintsOpen', false) },
    h('summary', {}, t.slice(0, cut), h('span', { class: 'hint-more' }, '続き')),
    h('span', {}, t.slice(cut)),
  );
  d.addEventListener('toggle', () => prefs.set('hintsOpen', d.open));
  return d;
};
const row = (...k) => h('div', { class: 'btn-row' }, ...k);
const btn = (label, onclick, cls = '', title = null) =>
  h(
    'button',
    { type: 'button', class: cls, onclick, ...(title ? { title, 'aria-label': title } : {}) },
    label,
  );

const PANELS = {
  auto() {
    return [
      histo(),
      h('h3', {}, '暗い写真を明るく'),
      isDarkRecipe(E.state.adj)
        ? h(
            'p',
            { class: 'auto-on' },
            '✓ おまかせ中。この写真に合わせて、明るさとノイズ軽減の強さを自動で決めています',
          )
        : row(
            iconize(
              btn(
                E.state.adj.lowlight || E.state.adj.noise
                  ? '✦ おまかせに戻す'
                  : '✦ おまかせで明るくする',
                () => {
                  E.suggestEl?.remove();
                  applyDarkRecipe();
                },
                'primary',
              ),
              'quick',
              E.state.adj.lowlight || E.state.adj.noise ? '戻す' : '明るく',
            ),
          ),
      (() => {
        // スライダーはふだん使わない（おまかせの 50 から、好みで明るめ・暗めにするだけ）。開いたかどうかは覚えておく。動かしたことがあれば開いておく
        const d = h(
          'details',
          {
            class: 'fine-tune',
            open:
              prefs.get('fineTuneOpen', false) === true ||
              (!isDarkRecipe(E.state.adj) && !!(E.state.adj.lowlight || E.state.adj.noise)),
          },
          h('summary', {}, '細かく調整する（ふつうは不要）'),
          slider({
            label: '写真全体の明るさ補正',
            min: 0,
            max: 100,
            value: E.state.adj.lowlight,
            def: 0,
            onInput: live((v) => {
              E.state.adj.lowlight = v;
            }),
            onChange: () => {
              commit();
              buildPanel();
            },
          }).el,
          slider({
            label: 'ノイズ軽減',
            min: 0,
            max: 100,
            value: E.state.adj.noise,
            def: 0,
            onInput: live((v) => {
              E.state.adj.noise = v;
            }),
            onChange: () => {
              commit();
              buildPanel();
            },
          }).el,
          hint('50 がおまかせの強さです。大きくすると明るく・ノイズを強く取ります。'),
        );
        d.addEventListener('toggle', () => prefs.set('fineTuneOpen', d.open));
        return d;
      })(),
      toggle('暗い写真を開いたら自動で明るくする', autoDark(), (v) => prefs.set('autoDark', v)).el,
      h('h3', {}, '動いた手・髪のブレを直す'),
      slider({
        label: '被写体ブレの補正',
        min: 0,
        max: 100,
        value: E.state.adj.deblur,
        def: 0,
        onInput: live((v) => {
          E.state.adj.deblur = v;
        }),
        onChange: commit,
      }).el,
      hint('初回は AI（約 65MB）を読み込みます。'),
      h('h3', {}, '髪・服をくっきり'),
      slider({
        label: '髪・服をくっきり',
        min: 0,
        max: 100,
        value: E.state.adj.crisp,
        def: 0,
        onInput: live((v) => {
          E.state.adj.crisp = v;
        }),
        onChange: commit,
      }).el,
      hint(
        'AI が髪の毛先・服の織りをくっきりさせます（肌は控えめ、背景はそのまま。初回は AI 約 5MB）。目・口・前髪の輪郭は「顔 AI」で。',
      ),
      h('h3', {}, '背景をぼかす'),
      toggle(
        '背景をぼかす',
        bokehActive(E.state.adj),
        live((v) => {
          E.state.adj.bokeh = v ? 50 : 0;
          commit();
        }),
      ).el,
      hint(
        'AI が人物と写真の奥行きを見分けて、背景だけをやわらかくぼかします（髪・輪郭、透けたフリル・足元はそのまま）。ぼかしの強さは、写っている人の大きさと背景に合わせて自動で決めます。初回は奥行きの AI（約 50MB）を読み込みます。',
      ),
      row(
        iconize(btn('✦ 自動補正', runAuto, 'primary big'), 'quick', '自動補正'),
        iconize(
          btn('明るさ・色をリセット', () => {
            const d = S.defaultState();
            Object.assign(E.state, {
              adj: d.adj,
              hsl: d.hsl,
              grade: d.grade,
              curves: d.curves,
              look: d.look,
            });
            commit();
            buildPanel();
            requestRender();
          }),
          'reset',
          'リセット',
        ),
      ),
    ];
  },
  faceai() {
    const fa = E.state.faceai;
    const facesBox = h(
      'div',
      { class: 'faceai-faces', 'aria-live': 'polite' },
      h('p', { class: 'muted small' }, '顔を探しています…'),
    );
    const peopleBox = h('div', { class: 'faceai-people' });
    // 見つけた顔のうち、編集内容に入っているもの（なければ作る）
    const entry = (g, make) => {
      let f = fa.faces.find((q) => Math.hypot(q.x - g.x, q.y - g.y) < Math.max(g.w * 0.4, 0.01));
      if (!f && make) {
        f = { x: g.x, y: g.y, on: false, person: '' };
        fa.faces.push(f);
      }
      return f;
    };
    /** 顔ごとの今の状態（オン・オフ、本人の写真、計算中・適用済み） */
    const status = (f, people) => {
      if (!f?.on) return 'オフ';
      const p = people.find((q) => q.id === f.person);
      const who = p ? `${p.name}の写真を参考に` : '本人の写真なし';
      return `${who}・${E.hq?.ctrl ? '計算中…' : hqReady() ? '適用済み' : '準備中'}`;
    };
    const stats = [];
    const drawFaces = async () => {
      let dets;
      try {
        dets = await detectFaces(await faceImageData());
      } catch (e) {
        console.warn(e);
        render(facesBox, hint('顔を見つける AI を使えませんでした。'));
        return;
      }
      if (!E || E.tool !== 'faceai') return;
      const people = await loadPeople();
      E.faceDets = dets.slice(0, S.MAX_FACEAI);
      drawHandles();
      if (!dets.length) {
        render(facesBox, hint('顔が見つかりませんでした。'));
        return;
      }
      const src = srcBase();
      stats.length = 0;
      render(
        facesBox,
        E.faceDets.map((g, i) => {
          const f = entry(g, false);
          const st = h('span', { class: 'faceai-status' }, status(f, people));
          stats.push([g, st]);
          const sel = h(
            'select',
            {
              id: `fa-p-${i}`,
              'aria-label': `${i + 1}番の顔の本人の写真`,
              onchange: async () => {
                if (sel.value === '+') {
                  const list = await loadPeople();
                  const p = { id: uid(), name: `人${list.length + 1}`, refs: [] };
                  await savePeople([...list, p]);
                  Object.assign(entry(g, true), { person: p.id, on: true });
                  commit();
                  buildPanel();
                  toast(`${p.name}を登録しました。下の「本人の写真」で写真を足してください`);
                  return;
                }
                entry(g, true).person = sel.value;
                commit();
                requestRender();
                refresh();
              },
            },
            h('option', { value: '' }, '本人の写真なし（AI だけで整える）'),
            people.map((p) => h('option', { value: p.id }, `${p.name}（${p.refs.length}枚）`)),
            h('option', { value: '+' }, '＋ 新しい人を登録…'),
          );
          sel.value = f?.person && people.some((p) => p.id === f.person) ? f.person : '';
          const tog = h(
            'button',
            {
              type: 'button',
              class: 'faceai-tog',
              'aria-pressed': String(!!f?.on),
              'aria-label': `${i + 1}番の顔に顔 AI を使う`,
              onclick: () => toggleFace(g),
            },
            h(
              'span',
              { class: 'faceai-thumb' },
              faceThumb(src, E.W, E.H, g),
              h('b', {}, String(i + 1)),
            ),
            h('span', { class: 'faceai-face-txt' }, h('strong', {}, `${i + 1}番の顔`), st),
            h('span', { class: 'faceai-sw', 'aria-hidden': 'true' }),
          );
          return h(
            'div',
            { class: 'faceai-face', dataset: { on: String(!!f?.on) } },
            tog,
            h('label', { class: 'faceai-who', for: `fa-p-${i}` }, '参考にする写真', sel),
          );
        }),
      );
    };
    /** オン・オフ・状態の表示だけ描き直す（パネル全体は作り直さない） */
    const refresh = async () => {
      const people = await loadPeople();
      if (!E || E.tool !== 'faceai') return;
      for (const [g, st] of stats) {
        const f = entry(g, false);
        st.textContent = status(f, people);
        const card = st.closest('.faceai-face');
        card.dataset.on = String(!!f?.on);
        card.querySelector('.faceai-tog').setAttribute('aria-pressed', String(!!f?.on));
      }
      drawHandles();
    };
    /**
     * 顔のオン・オフ。はじめてオンにした顔は、登録した人（ほかの写真で登録した人も。端末に保存してある）のだれかを顔の特徴で見分けて、
     * その人の本人の写真を参考にする（はっきりしなければ「本人の写真なし」のまま。下の「参考にする写真」で変えられる）
     */
    const toggleFace = async (g) => {
      const first = !entry(g, false);
      const e = entry(g, true);
      e.on = !e.on;
      commit();
      requestRender();
      refresh();
      if (!first || !e.on || e.person) return;
      const id = await guessPerson(await faceImageData(), g);
      const cur = id && E?.tool === 'faceai' ? entry(g, false) : null;
      if (!cur?.on || cur.person) return; // 見分けている間に、オフにした・人を選んだ
      const p = (await loadPeople()).find((q) => q.id === id);
      if (!p) return;
      cur.person = id;
      commit();
      requestRender();
      drawFaces();
      drawPeople();
      toast(`${p.name}の写真を参考にします（違うときは「参考にする写真」で変えられます）`, 4000);
    };
    E.onHq = refresh;
    E.onFaceTap = toggleFace;
    /**
     * 本人の写真（ファイル）を人 p に足す。何人も写っていれば本人を自動で選ぶ。
     * iPhone で何枚も入れてもメモリが足りなくならないよう 1 枚ずつ読み、読み終えた写真の顔はその都度「途中の記録」に保存する
     * （途中でアプリが落ちても、次にこの画面を開いたとき続きから足す。finishRefs）
     */
    const addRefs = async (p, files) => {
      if (refsBusy) {
        toast('いま本人の写真を読み込んでいます。終わってから足してください');
        return;
      }
      refsBusy = true;
      E.stageEl.classList.add('busy');
      try {
        releaseDeblur(); // 大きな AI を同時に抱えないように
        const pend = { person: p.id, total: files.length, tried: 0, tries: 0, photos: [] };
        for (let i = 0; i < files.length; i++) {
          const fl = files[i];
          E.stageEl.dataset.busy = `本人の写真を読み込み中（${i + 1} / ${files.length} 枚目）`;
          let cands = [];
          try {
            cands = await facesFromPhoto(fl);
            if (!cands.length) toast(`${fl.name} に顔が見つかりませんでした`);
          } catch (e) {
            console.warn(e);
            toast(`${fl.name} を読み込めませんでした`);
          }
          pend.tried = i + 1;
          if (cands.length) pend.photos.push({ name: fl.name, cands });
          await savePending(pend);
        }
        E.stageEl.dataset.busy = '本人の顔を選んでいます…';
        await finishRefs(p, pend);
      } finally {
        refsBusy = false;
        E?.stageEl.classList.remove('busy');
        if (E) delete E.stageEl.dataset.busy;
      }
    };
    /** 読み終えた写真（途中の記録 pend）から本人の顔を選んで、人 p に足す。終わったら途中の記録を消す */
    const finishRefs = async (p, pend) => {
      const got = pend.photos.map((ph) => ({
        name: ph.name,
        cands: ph.cands.map((c) => ({ ...c, url: c.url || URL.createObjectURL(c.crop) })),
      }));
      const add = [];
      const notMe = [];
      let auto = 0;
      try {
        // 本人の顔を自動で選ぶ（この人の本人の写真と、この写真でこの人を選んだ顔に似ている顔。何人写っていても）。見分けられない写真だけ選んでもらう
        const img = E ? await faceImageData() : null;
        const dets = img ? await detectFaces(img).catch(() => []) : [];
        const res = got.length
          ? await autoPick(
              got.map((g) => g.cands),
              p.id,
              { img, faces: E?.state.faceai.faces || [], dets },
            )
          : null;
        for (let i = 0; i < got.length; i++) {
          const { name, cands } = got[i];
          const r = res?.[i];
          let pick;
          let byAI = false;
          if (r && r.pick >= 0) {
            pick = [cands[r.pick]];
            byAI = true;
            if (cands.length > 1) auto++;
          } else if (cands.length === 1 && !res) pick = cands;
          else {
            const guess = r ? r.guess : -1;
            pick = await pickFaces(cands, name, {
              guess: cands.length === 1 ? -1 : guess,
              unsure: !!r,
            });
            // いちばん似ていた顔ではなく別の顔を選ばれたら、その顔はよく似た別人として覚える（次からその人を選ばない）
            if (guess >= 0 && pick.length && !pick.includes(cands[guess]) && cands[guess].emb)
              notMe.push(cands[guess].emb);
          }
          for (const c of pick)
            add.push({ id: uid(), crop: c.crop, pts: c.pts, emb: c.emb, auto: byAI });
        }
      } finally {
        for (const g of got) for (const c of g.cands) URL.revokeObjectURL(c.url);
      }
      // 読み込み中に別の写真を足したときも消えないよう、保存の直前の一覧に足す
      const list = await loadPeople();
      if (add.length && list.some((q) => q.id === p.id))
        await save(
          list.map((q) =>
            q.id === p.id
              ? {
                  ...q,
                  refs: [...q.refs, ...add].slice(-MAX_REFS),
                  notMe: [...(q.notMe || []), ...notMe].slice(-MAX_REFS),
                }
              : q,
          ),
        );
      await savePending(null);
      const missed = pend.total - pend.tried;
      const msg = [
        add.length
          ? `${add.length}枚の顔を追加しました${auto ? `（うち${auto}枚は、何人も写った写真から本人を自動で選びました）` : ''}`
          : '',
        missed > 0 ? `${missed}枚は読み込めなかったので、もう一度足してください` : '',
      ]
        .filter(Boolean)
        .join('。');
      if (msg) toast(msg, 5000);
    };
    /** 前に本人の写真を足している途中でアプリが落ちていたら、読み終えていた写真の顔を足す */
    const resumeRefs = async () => {
      const pend = await loadPending();
      if (!pend || refsBusy || !E || E.tool !== 'faceai') return;
      const p = (await loadPeople()).find((q) => q.id === pend.person);
      // 続きを足している間にまた落ちたら、もう続けない（何度も落ちないように）
      if (!p || (pend.tries || 0) >= 2 || !pend.photos?.length) {
        await savePending(null);
        if (p && pend.photos?.length)
          toast(
            '前回の本人の写真の追加を続けられませんでした。もう一度、少ない枚数ずつ足してください',
            5000,
          );
        return;
      }
      await savePending({ ...pend, tries: (pend.tries || 0) + 1 });
      toast(`前回、途中で止まった本人の写真の追加を続けます（${p.name}）`, 4000);
      refsBusy = true;
      E.stageEl.classList.add('busy');
      try {
        await finishRefs(p, pend);
      } catch (e) {
        console.warn(e);
      } finally {
        refsBusy = false;
        E?.stageEl.classList.remove('busy');
      }
    };
    const save = async (next) => {
      await savePeople(next);
      commit();
      requestRender();
      drawPeople();
      drawFaces();
    };
    const drawPeople = async () => {
      const list = await loadPeople();
      if (!E || E.tool !== 'faceai') return;
      const used = (p) => fa.faces.filter((f) => f.on && f.person === p.id).length;
      render(peopleBox, [
        ...list.map((p) => {
          const file = h('input', {
            type: 'file',
            accept: 'image/*',
            multiple: true,
            class: 'vh',
            id: `fa-file-${p.id}`,
            'aria-label': '写真を追加',
          });
          file.addEventListener('change', () => {
            const files = [...file.files];
            file.value = '';
            if (files.length) addRefs(p, files);
          });
          const name = h('input', {
            value: p.name,
            maxlength: 20,
            'aria-label': '人の名前',
            onchange: () =>
              save(
                list.map((q) =>
                  q.id === p.id ? { ...q, name: name.value.trim().slice(0, 20) || q.name } : q,
                ),
              ),
          });
          const n = used(p);
          return h(
            'div',
            { class: 'faceai-person', dataset: { used: String(n > 0) } },
            h(
              'div',
              { class: 'faceai-person-head' },
              name,
              h('span', { class: 'muted small' }, `${p.refs.length}枚`),
              n ? h('span', { class: 'faceai-used' }, 'この写真で使用中') : null,
              btn(
                '消す',
                (ev) => {
                  const b = ev.currentTarget;
                  if (b.dataset.armed) {
                    save(list.filter((q) => q.id !== p.id));
                    return;
                  }
                  b.dataset.armed = '1';
                  b.textContent = 'もう一度押すと消えます';
                  setTimeout(() => {
                    delete b.dataset.armed;
                    b.textContent = '消す';
                  }, 3000);
                },
                'small ghost',
              ),
            ),
            p.refs.length
              ? h(
                  'div',
                  { class: 'faceai-refs' },
                  p.refs.map((r) => {
                    const url = URL.createObjectURL(r.crop);
                    return h(
                      'span',
                      { class: 'faceai-ref' },
                      h('img', {
                        src: url,
                        alt: '本人の写真',
                        width: 64,
                        height: 64,
                        onload: () => URL.revokeObjectURL(url),
                        onerror: () => URL.revokeObjectURL(url),
                      }),
                      h(
                        'button',
                        {
                          type: 'button',
                          class: 'x',
                          'aria-label': 'この写真を外す',
                          onclick: () =>
                            save(
                              list.map((q) =>
                                q.id === p.id
                                  ? {
                                      ...q,
                                      refs: q.refs.filter((x) => x.id !== r.id),
                                      // 自動で選んだ顔を外したら、よく似た別人として覚える（次から何人も写った写真で、その人を選ばない）
                                      notMe:
                                        r.auto && r.emb
                                          ? [...(q.notMe || []), r.emb].slice(-MAX_REFS)
                                          : q.notMe,
                                    }
                                  : q,
                              ),
                            ),
                        },
                        '×',
                      ),
                    );
                  }),
                )
              : hint(
                  'まだ写真がありません。明るい所ではっきり写った写真を 10 枚以上足すと、本人らしい顔になります。',
                ),
            iconize(
              h('label', { for: `fa-file-${p.id}`, class: 'btn small primary' }, '＋ 写真を追加'),
              'plus',
              '写真追加',
            ),
            file,
          );
        }),
        iconize(
          btn(
            '＋ 新しい人を登録',
            async () => {
              const l = await loadPeople();
              const p = { id: uid(), name: `人${l.length + 1}`, refs: [] };
              await save([...l, p]);
            },
            'small',
          ),
          'personplus',
          '人を追加',
        ),
      ]);
    };
    drawFaces();
    drawPeople();
    resumeRefs();
    return [
      h('h3', {}, '顔 AI'),
      hint(
        '暗い写真・ブレた写真の顔を、明るい所で撮ったようにくっきり。初回は AI（約 90MB）を読み込みます。',
      ),
      h('h4', { class: 'faceai-step' }, h('span', {}, '1'), '直したい顔をタップ'),
      hint('写真の上の番号か、下の顔をタップするとオンになります。'),
      facesBox,
      h('h4', { class: 'faceai-step' }, h('span', {}, '2'), '本人の写真（任意）'),
      hint(
        `登録すると、その人らしい顔に仕上がります（${MAX_REFS} 枚まで）。何人も写った写真でも、本人の顔を自動で選びます。登録した人はこの端末に保存され、ほかの写真の顔 AI でもそのまま使えます（顔をオンにすると、だれかを自動で見分けます）。`,
      ),
      peopleBox,
      h('h4', { class: 'faceai-step' }, h('span', {}, '3'), '仕上がり'),
      slider({
        label: '顔 AI の強さ',
        min: 0,
        max: 100,
        value: fa.amount,
        def: 100,
        unit: '%',
        onInput: live((v) => {
          fa.amount = v;
        }),
        onChange: commit,
      }).el,
      h(
        'label',
        { class: 'faceai-whole tg', for: 'fa-whole' },
        h('input', {
          type: 'checkbox',
          id: 'fa-whole',
          checked: fa.whole !== false,
          onchange: (ev) => {
            fa.whole = ev.currentTarget.checked;
            commit();
            requestRender();
          },
        }),
        h('span', {}, '髪・服・背景も AI で整える（顔だけ浮かないように）'),
      ),
    ];
  },
  looks() {
    const grid = h('div', { class: 'looks', role: 'group', 'aria-label': 'フィルター' });
    const amt = slider({
      label: '強さ',
      min: 0,
      max: 100,
      value: E.state.look.amount,
      def: 100,
      unit: '%',
      onInput: live((v) => {
        E.state.look.amount = v;
      }),
      onChange: commit,
    });
    const pick = (id) => {
      E.state.look = { id, amount: E.state.look.id === id ? E.state.look.amount : 100 };
      amt.set(E.state.look.amount);
      commit();
      requestRender();
      for (const b of grid.children) b.setAttribute('aria-pressed', String(b.dataset.id === id));
    };
    for (const l of LOOKS) {
      const c = h('canvas', { class: 'look-thumb', width: 96, height: 96 });
      grid.append(
        h(
          'button',
          {
            type: 'button',
            class: 'look',
            dataset: { id: l.id },
            'aria-pressed': String(E.state.look.id === l.id),
            onclick: () => pick(l.id),
          },
          c,
          h('span', {}, l.name),
        ),
      );
    }
    requestAnimationFrame(() => drawLookThumbs(grid));
    const presets = h('div', { class: 'presets' });
    const drawPresets = () => {
      const list = prefs.get('presets', []);
      render(
        presets,
        h(
          'div',
          { class: 'sub-head' },
          h('b', {}, 'マイプリセット'),
          h('span', { class: 'muted small' }, '今の調整を保存'),
        ),
        list.length
          ? h(
              'div',
              { class: 'chips' },
              list.map((p) =>
                h(
                  'span',
                  { class: 'preset' },
                  h(
                    'button',
                    {
                      type: 'button',
                      onclick: () => {
                        E.state = S.applyPreset(E.state, p.p);
                        commit();
                        buildPanel();
                        requestRender();
                      },
                    },
                    p.name,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'x',
                      'aria-label': `${p.name}を削除`,
                      onclick: () => {
                        prefs.set(
                          'presets',
                          list.filter((q) => q.id !== p.id),
                        );
                        drawPresets();
                      },
                    },
                    '×',
                  ),
                ),
              ),
            )
          : null,
        presetSaveRow(drawPresets),
      );
    };
    drawPresets();
    return [grid, amt.el, presets];
  },
  raw() {
    // RAW（LibRaw）の現像。どれも 16bit のデータから現像し直す（少し時間がかかる）
    if (!E.rawLin) return [hint('RAW ファイルを開いたときに使えます。')];
    const redevelop = () => {
      E.stageEl.classList.add('busy');
      requestAnimationFrame(() =>
        setTimeout(() => {
          if (!E) return;
          try {
            rebuildSource();
          } finally {
            E.stageEl.classList.remove('busy');
          }
          commit();
          requestRender();
        }, 0),
      );
    };
    const sl = (k, label, o = {}) =>
      slider({
        label,
        value: E.state.raw[k],
        def: S.defaultState().raw[k],
        ...o,
        onChange: (v) => {
          E.state.raw[k] = o.toState ? o.toState(v) : v;
          redevelop();
        },
      }).el;
    const signed = (v) => `${v > 0 ? '+' : ''}${v}`;
    return [
      histo(),
      sl('exposure', 'RAW の露出（白飛び・黒つぶれを戻す）', {
        min: -3,
        max: 3,
        step: 0.1,
        value: E.state.raw.exposure / 100,
        def: 0,
        format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`,
        toState: (v) => Math.round(v * 100),
      }),
      h('p', { class: 'sub-head' }, h('b', {}, 'ノイズとシャープ')),
      sl('nr', 'ノイズ除去', { min: 0, max: 100 }),
      sl('sharpen', 'シャープ（くっきり）', { min: 0, max: 100 }),
      h('p', { class: 'sub-head' }, h('b', {}, 'レンズの補正')),
      toggle('色にじみを自動で直す（書き出しのとき）', E.state.raw.ca, (v) => {
        E.state.raw.ca = v;
        commit();
      }).el,
      sl('vignette', '周辺の暗さを明るく', { min: -100, max: 100, format: signed }),
      sl('distortion', 'ゆがみ（＋で樽型・−で糸巻き型を直す）', {
        min: -100,
        max: 100,
        format: signed,
      }),
    ];
  },
  light() {
    return [histo(), ...adjSliders('light')];
  },
  color() {
    const pickBtn = btn(
      E.wbPick ? '写真の白・グレーの場所をタップ…' : '⊙ スポイトで白を合わせる',
      () => {
        E.wbPick = !E.wbPick;
        buildPanel();
      },
      E.wbPick ? 'active' : '',
    );
    if (!E.wbPick) iconize(pickBtn, 'dropper', 'スポイト');
    return [row(pickBtn), ...adjSliders('color'), hint('スポイト: 白・グレーの所をタップ')];
  },
  hsl() {
    const band = E.hslBand || 'red';
    const sl = (c, label) =>
      slider({
        label,
        value: E.state.hsl[band][c],
        onInput: live((v) => {
          E.state.hsl[band][c] = v;
        }),
        onChange: commit,
      }).el;
    return [
      chips(
        S.HSL_BANDS.map(([k, label, deg]) => [
          k,
          h('span', {
            class: 'dot',
            style: { background: `hsl(${deg} 85% 55%)` },
            'aria-hidden': 'true',
          }),
          { title: label },
        ]).map(([k, dot, x], i) => [k, [dot, h('span', { class: 'vh' }, S.HSL_BANDS[i][1])], x]),
        band,
        (k) => {
          E.hslBand = k;
          buildPanel();
        },
        { label: '色を選ぶ', cls: 'bands' },
      ).el,
      h('p', { class: 'sub-head' }, h('b', {}, S.HSL_BANDS.find((b) => b[0] === band)[1])),
      sl('h', '色相'),
      sl('s', '彩度'),
      sl('l', '輝度'),
      row(
        iconize(
          btn(
            'HSL をすべてリセット',
            () => {
              E.state.hsl = S.defaultState().hsl;
              commit();
              buildPanel();
              requestRender();
            },
            'ghost small',
          ),
          'reset',
          'リセット',
        ),
      ),
    ];
  },
  curves() {
    return curveEditor();
  },
  grade() {
    const zone = (k, label) => {
      const g = E.state.grade[k];
      return h(
        'div',
        { class: 'grade-zone' },
        h('b', {}, label),
        slider({
          label: '色相',
          min: 0,
          max: 360,
          value: g.h,
          def: g.h,
          unit: '°',
          track: 'hue',
          onInput: live((v) => {
            E.state.grade[k].h = v;
          }),
          onChange: commit,
        }).el,
        slider({
          label: '強さ',
          min: 0,
          max: 100,
          value: g.s,
          def: 0,
          onInput: live((v) => {
            E.state.grade[k].s = v;
          }),
          onChange: commit,
        }).el,
      );
    };
    return [
      zone('shadows', 'シャドウ'),
      zone('mids', '中間調'),
      zone('highs', 'ハイライト'),
      slider({
        label: 'バランス',
        value: E.state.grade.balance,
        onInput: live((v) => {
          E.state.grade.balance = v;
        }),
        onChange: commit,
      }).el,
    ];
  },
  detail() {
    return adjSliders('detail');
  },
  effects() {
    return adjSliders('effect');
  },
  local() {
    return localPanel();
  },
  skin() {
    return skinPanel();
  },
  shape() {
    return fxPanel('shape');
  },
  eyes() {
    return fxPanel('eyes');
  },
  dodge() {
    return fxPanel('dodge');
  },
  wrinkle() {
    return fxPanel('wrinkle');
  },
  heal() {
    const size = prefs.get('healSize', 3);
    return [
      hint('消したい所をタップ、またはなぞる'),
      slider({
        label: 'ブラシの大きさ',
        min: 1,
        max: 12,
        value: size,
        def: 3,
        onChange: (v) => prefs.set('healSize', v),
      }).el,
      h('p', { class: 'muted small' }, `修復・モザイク: ${E.state.retouch.length}か所`),
      row(
        iconize(
          btn(
            '修復とモザイクをすべて消す',
            () => {
              E.state.retouch = [];
              rebuildSource();
              commit();
              buildPanel();
              requestRender();
            },
            'ghost small',
          ),
          'trash',
          '全部消す',
        ),
      ),
    ];
  },
  hide() {
    const mode = prefs.get('hideMode', 'mosaic');
    return [
      hint('隠したい所をなぞる'),
      chips(
        [
          ['mosaic', 'モザイク'],
          ['blur', 'ぼかし'],
        ],
        mode,
        (v) => prefs.set('hideMode', v),
        { label: '隠し方' },
      ).el,
      slider({
        label: '強さ',
        min: 4,
        max: 60,
        value: prefs.get('hideSize', 20),
        def: 20,
        onChange: (v) => prefs.set('hideSize', v),
      }).el,
      h('p', { class: 'muted small' }, `修復・モザイク: ${E.state.retouch.length}か所`),
    ];
  },
  frame() {
    const f = E.state.frame;
    return [
      slider({
        label: '枠の太さ',
        min: 0,
        max: 30,
        value: f.width,
        def: 0,
        onInput: live((v) => {
          f.width = v;
        }),
        onChange: commit,
      }).el,
      colorPicker({
        label: '枠の色',
        value: f.color,
        onPick: (v) => {
          f.color = v;
          commit();
          requestRender();
        },
      }).el,
      slider({
        label: '角の丸み',
        min: 0,
        max: 50,
        value: f.radius,
        def: 0,
        onInput: live((v) => {
          f.radius = v;
        }),
        onChange: commit,
      }).el,
      h(
        'div',
        { class: 'sub-head' },
        h('b', {}, '余白をつけて比率を合わせる'),
        h('span', { class: 'muted small' }, '切り抜かずにSNSの比率にできます'),
      ),
      chips(
        Object.entries(S.PADS),
        f.pad,
        (v) => {
          f.pad = v;
          commit();
          requestRender();
        },
        { label: '余白の比率' },
      ).el,
      chips(
        [
          ['blur', 'ぼかした写真'],
          ['color', '単色'],
        ],
        f.padFill,
        (v) => {
          f.padFill = v;
          commit();
          requestRender();
        },
        { label: '余白の塗り方' },
      ).el,
      colorPicker({
        label: '余白の色',
        value: f.padColor,
        onPick: (v) => {
          f.padColor = v;
          commit();
          requestRender();
        },
      }).el,
    ];
  },
};

function buildPanel() {
  if (!E) return;
  E.onHq = null;
  E.onFaceTap = null;
  E.faceDets = null;
  E.faceData = null;
  E.stageHint = '';
  const top = E.panel.scrollTop;
  render(E.panel, h('div', { class: `panel-inner panel-${E.tool}` }, PANELS[E.tool]()));
  E.panel.scrollTop = top;
  E.stageEl.dataset.tool = E.tool;
  syncStageHint();
}

/** 本人の写真に顔が複数写っているとき、どれが本人かを選んでもらう。選んだものを返す */
/** 本人の顔を選んでもらう。guess: 先に選んでおく顔（いちばん似ている顔）、unsure: 自動で見分けようとして、決められなかった */
function pickFaces(cands, name, { guess = -1, unsure = false } = {}) {
  return new Promise((resolve) => {
    const chosen = new Set(guess >= 0 ? [guess] : []);
    const msg = !unsure
      ? `${name} に ${cands.length} 人。本人の顔を選んでください。`
      : cands.length === 1
        ? `${name} の顔が、本人と違う人に見えます。本人なら選んでください。`
        : guess >= 0
          ? `${name} に ${cands.length} 人。本人をはっきり見分けられませんでした。いちばん似ている顔を選んであります。本人の顔を選んでください。`
          : `${name} に ${cands.length} 人。本人が見つかりませんでした（よく似た別の人かもしれません）。写っていれば、本人の顔を選んでください。`;
    const dlg = h(
      'dialog',
      { class: 'dlg', 'aria-labelledby': 'pick-h' },
      h('h2', { id: 'pick-h' }, '本人の顔を選んでください'),
      h('p', { class: 'muted small' }, msg),
      h(
        'div',
        { class: 'faceai-pick' },
        cands.map((c, i) => {
          const b = h(
            'button',
            {
              type: 'button',
              class: 'faceai-pick-face',
              'aria-pressed': String(chosen.has(i)),
              'aria-label': `${i + 1}人目`,
              onclick: () => {
                if (chosen.has(i)) chosen.delete(i);
                else chosen.add(i);
                b.setAttribute('aria-pressed', String(chosen.has(i)));
              },
            },
            h('img', { src: c.url, alt: '', width: 96, height: 96 }),
          );
          return b;
        }),
      ),
      h(
        'div',
        { class: 'dlg-actions' },
        iconize(
          h(
            'button',
            { type: 'button', class: 'ghost', onclick: () => dlg.close() },
            'この写真は使わない',
          ),
          'ban',
          '使わない',
        ),
        iconize(
          h(
            'button',
            {
              type: 'button',
              class: 'primary',
              onclick: () => {
                dlg.returnValue = 'ok';
                dlg.close();
              },
            },
            '決定',
          ),
          'check',
        ),
      ),
    );
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok' ? cands.filter((_, i) => chosen.has(i)) : []);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}
function presetSaveRow(after) {
  const name = h('input', { id: 'preset-name', maxlength: 30, placeholder: 'プリセットの名前' });
  const file = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'vh',
    id: 'preset-file',
  });
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f || f.size > 200_000) {
      toast('読み込めませんでした');
      return;
    }
    try {
      const j = JSON.parse(await f.text());
      if (j?.app !== 'temoto-photo' || !j.preset) throw new Error('format');
      const list = prefs.get('presets', []);
      list.push({
        id: uid(),
        name: String(j.name || '読み込んだプリセット').slice(0, 30),
        p: S.presetPart(S.applyPreset(S.defaultState(), j.preset)),
      });
      prefs.set('presets', list.slice(-50));
      after();
      toast('プリセットを読み込みました');
    } catch {
      toast('てもとフォトのプリセットではありません');
    }
  });
  return h(
    'div',
    { class: 'preset-save' },
    h('label', { for: 'preset-name', class: 'vh' }, 'プリセットの名前'),
    name,
    btn(
      '保存',
      () => {
        const list = prefs.get('presets', []);
        list.push({
          id: uid(),
          name: name.value.trim().slice(0, 30) || `プリセット${list.length + 1}`,
          p: S.presetPart(E.state),
        });
        prefs.set('presets', list.slice(-50));
        after();
        toast('保存しました');
      },
      'small',
    ),
    iconize(
      btn(
        'ファイルに書き出す',
        () =>
          download(
            new Blob(
              [
                JSON.stringify(
                  {
                    app: 'temoto-photo',
                    v: 1,
                    name: name.value.trim() || 'preset',
                    preset: S.presetPart(E.state),
                  },
                  null,
                  1,
                ),
              ],
              { type: 'application/json' },
            ),
            `${(name.value.trim() || 'preset').replace(/[\\/:*?"<>|]/g, '_')}.json`,
          ),
        'small ghost',
      ),
      'export',
      'ファイル',
    ),
    iconize(
      h('label', { for: 'preset-file', class: 'btn small ghost' }, '読み込む'),
      'upload',
      '読み込む',
    ),
    file,
  );
}

function drawLookThumbs(grid) {
  if (!E) return;
  const key = `${E.retouchKey}|${JSON.stringify(E.state.adj)}|${E.state.geo.rot}${E.state.geo.flipH}${E.state.geo.flipV}`;
  if (!E.thumbEngine) {
    try {
      E.thumbEngine = new Engine(document.createElement('canvas'));
    } catch {
      return;
    }
  }
  if (E.thumbsKey !== key) {
    const s = smallSource();
    E.thumbEngine.setSource(s, s.width, s.height);
  }
  const base = {
    ...S.clone(E.state),
    locals: [],
    geo: {
      ...S.defaultState().geo,
      rot: E.state.geo.rot,
      flipH: E.state.geo.flipH,
      flipV: E.state.geo.flipV,
    },
  };
  const o = outputSize(base.geo, E.W, E.H);
  const sc = 96 / Math.min(o.w, o.h);
  const tw = Math.round(o.w * sc);
  const th = Math.round(o.h * sc);
  for (const b of grid.children) {
    const c = b.querySelector('canvas');
    E.thumbEngine.render(effective({ ...base, look: { id: b.dataset.id, amount: 100 } }), tw, th);
    ctx2d(c).drawImage(E.thumbEngine.canvas, (tw - 96) / 2, (th - 96) / 2, 96, 96, 0, 0, 96, 96);
  }
  E.thumbsKey = key;
}

// ── トーンカーブ ──
function curveEditor() {
  const ch = E.curveCh || 'rgb';
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-0.03 -0.03 1.06 1.06');
  svg.classList.add('curve');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'トーンカーブ（ドラッグで調整・外に出すと削除）');
  const bg = h('canvas', {
    class: 'curve-bg',
    width: 256,
    height: 256,
    'aria-hidden': 'true',
    dataset: { ch: ch === 'rgb' ? 'l' : ch },
  });
  const color = (
    isDark()
      ? { rgb: '#e8e8e8', r: '#ff6b6b', g: '#5fd47e', b: '#6aa2ff' }
      : { rgb: '#30333a', r: '#e5484d', g: '#2f9e5b', b: '#3b6fe0' }
  )[ch];
  const draw = () => {
    const pts = E.state.curves[ch];
    const f = monotoneSpline(pts);
    svg.replaceChildren();
    const el = (tag, attrs) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      svg.append(e);
      return e;
    };
    for (let i = 1; i < 4; i++) {
      el('line', { x1: i / 4, y1: 0, x2: i / 4, y2: 1, class: 'grid' });
      el('line', { x1: 0, y1: i / 4, x2: 1, y2: i / 4, class: 'grid' });
    }
    el('line', { x1: 0, y1: 1, x2: 1, y2: 0, class: 'diag' });
    el('polyline', {
      points: Array.from(
        { length: 65 },
        (_, i) => `${i / 64},${1 - Math.min(1, Math.max(0, f(i / 64)))}`,
      ).join(' '),
      class: 'line',
      stroke: color,
    });
    pts.forEach(([x, y]) => el('circle', { cx: x, cy: 1 - y, r: 0.028, class: 'pt' }));
  };
  let drag = -1;
  const pos = (e) => {
    const r = svg.getBoundingClientRect();
    return [
      ((e.clientX - r.left) / r.width) * 1.06 - 0.03,
      1 - (((e.clientY - r.top) / r.height) * 1.06 - 0.03),
    ];
  };
  svg.addEventListener('pointerdown', (e) => {
    const [x, y] = pos(e);
    const pts = E.state.curves[ch];
    drag = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.06);
    if (drag < 0 && pts.length < 16) {
      pts.push([Math.min(0.99, Math.max(0.01, x)), Math.min(1, Math.max(0, y))]);
      pts.sort((a, b) => a[0] - b[0]);
      drag = pts.findIndex((p) => p[0] === Math.min(0.99, Math.max(0.01, x)));
    }
    svg.setPointerCapture(e.pointerId);
    draw();
    requestRender();
  });
  svg.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const pts = E.state.curves[ch];
    let [x, y] = pos(e);
    const last = pts.length - 1;
    if (drag > 0 && drag < last && (y < -0.15 || y > 1.15)) {
      pts.splice(drag, 1);
      drag = -1;
      draw();
      requestRender();
      return;
    }
    y = Math.min(1, Math.max(0, y));
    if (drag === 0) x = Math.min(pts[1][0] - 0.02, Math.max(0, x));
    else if (drag === last) x = Math.max(pts[last - 1][0] + 0.02, Math.min(1, x));
    else x = Math.min(pts[drag + 1][0] - 0.02, Math.max(pts[drag - 1][0] + 0.02, x));
    pts[drag] = [x, y];
    draw();
    requestRender();
  });
  const end = () => {
    if (drag !== -2) {
      drag = -1;
      commit();
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  draw();
  requestAnimationFrame(() => {
    if (E?.hist) drawHistogram(bg, E.hist, ch === 'rgb' ? 'l' : ch);
  });
  const presets = [
    [
      'リセット',
      [
        [0, 0],
        [1, 1],
      ],
    ],
    [
      'コントラスト',
      [
        [0, 0],
        [0.25, 0.18],
        [0.75, 0.82],
        [1, 1],
      ],
    ],
    [
      'フィルム（黒を浮かせる）',
      [
        [0, 0.08],
        [0.3, 0.28],
        [0.75, 0.78],
        [1, 0.96],
      ],
    ],
    [
      '明るく',
      [
        [0, 0],
        [0.45, 0.58],
        [1, 1],
      ],
    ],
  ];
  return [
    chips(
      [
        ['rgb', 'RGB'],
        ['r', 'レッド'],
        ['g', 'グリーン'],
        ['b', 'ブルー'],
      ],
      ch,
      (k) => {
        E.curveCh = k;
        buildPanel();
      },
      { label: 'チャンネル' },
    ).el,
    h('div', { class: 'curve-box' }, bg, svg),
    row(
      ...presets.map(([n, p]) =>
        btn(
          n,
          () => {
            E.state.curves[ch] = S.clone(p);
            commit();
            buildPanel();
            requestRender();
          },
          'small ghost',
        ),
      ),
    ),
  ];
}

// ── 美肌（写真館の仕上げ） ──
const SKIN_LEVELS = [
  ['off', 'なし', { smooth: 0, even: 0, bright: 0 }],
  ['light', 'ひかえめ', { smooth: 30, even: 25, bright: 10 }],
  ['natural', 'ナチュラル', { smooth: 50, even: 40, bright: 18 }],
  ['strong', 'しっかり', { smooth: 75, even: 55, bright: 28 }],
];
/** 美肌は画素を全部計算し直すので、指を離したときだけ、画面に「仕上げ中」を出してから計算する */
function applySkin(next, after) {
  E.state.portrait = { ...E.state.portrait, ...next };
  E.stageEl.classList.add('busy');
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (!E) return;
      try {
        rebuildSource();
      } finally {
        E.stageEl.classList.remove('busy');
      }
      commit();
      requestRender();
      after?.();
    }, 0),
  );
}
/** 肌の範囲の表示を切り替える（表示中は、肌と判定した場所を赤く重ねた画像を GPU に送る。保存はしない） */
function setShowSkin(on) {
  if (!!E.showSkin === on) return;
  E.showSkin = on;
  E.stageEl.classList.add('busy');
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (!E) return;
      try {
        rebuildSource();
      } finally {
        E.stageEl.classList.remove('busy');
      }
      requestRender();
    }, 0),
  );
}
function skinOverlaySource() {
  baseImageData();
  const c = toCanvas(E.src || E.base, E.W, E.H);
  const ctx = ctx2d(c, { willReadFrequently: true });
  const d = ctx.getImageData(0, 0, E.W, E.H);
  tintSkin(d, E.baseData, E.state.portrait);
  ctx.putImageData(d, 0, 0);
  return c;
}
/** 顔をタップする前に強さを選んだとき: 背景まで変わらないよう、タップを待ってからかける */
function askSkinTap(levelValues) {
  E.skinPending = levelValues;
  toast('顔の肌（ほお）をタップしてください', 4500);
  buildPanel();
}
function skinPanel() {
  const p = E.state.portrait;
  const level =
    SKIN_LEVELS.find(
      ([, , v]) => v.smooth === p.smooth && v.even === p.even && v.bright === p.bright,
    )?.[0] ?? null;
  const n = p.seeds.length;
  const autoOn = !n && portraitActive(p);
  const pick = (k) => {
    const v = SKIN_LEVELS.find((x) => x[0] === k)[2];
    // AI（MediaPipe）で肌を見分けられる端末では、タップしなくてもすぐかける（タップしたときと仕上がりはほぼ同じ。実写 4 枚で差は 1/255 以下）。
    // AI を使えないときだけ、背景まで変わらないよう顔のタップを待つ
    if (n || k === 'off' || !E.segFailed) applySkin(v, buildPanel);
    else askSkinTap(v);
  };
  return [
    hint(
      n
        ? '離れた肌はタップで追加'
        : E.segFailed
          ? '顔の肌（ほお）をタップして、強さを選ぶ'
          : '肌以外が変わるときは、ほおをタップ',
    ),
    h(
      'div',
      { class: 'btn-row' },
      h(
        'span',
        { class: n ? 'ok-note small' : 'muted small' },
        n
          ? `✓ 肌として選んだ場所: ${n}か所`
          : autoOn
            ? E.segFailed
              ? '肌の場所: 色で自動判定（顔をタップすると正確に）'
              : '✓ 肌の場所: AI が自動で判定'
            : E.skinPending
              ? '👆 顔の肌をタップ'
              : '肌の場所: 未選択',
      ),
      n
        ? iconize(
            btn('選び直す', () => applySkin({ seeds: [] }, buildPanel), 'ghost small'),
            'reset',
            '選び直す',
          )
        : null,
    ),
    n || autoOn
      ? toggle('肌と判定した範囲を赤で表示', !!E.showSkin, (v) => setShowSkin(v)).el
      : null,
    chips(
      SKIN_LEVELS.map(([k, label]) => [k, label]),
      level ?? (E.skinPending ? SKIN_LEVELS.find(([, , v]) => v === E.skinPending)?.[0] : null),
      pick,
      { label: '美肌の強さ' },
    ).el,
    ...(n || autoOn
      ? PORTRAIT.map(
          ([k, label]) =>
            slider({
              label,
              min: 0,
              max: 100,
              value: p[k],
              def: 0,
              onChange: (v) => applySkin({ [k]: v }, buildPanel),
            }).el,
        )
      : []),
    n
      ? slider({
          label: '肌とみなす色の幅',
          min: 0,
          max: 100,
          value: p.tol,
          def: 50,
          onChange: (v) => applySkin({ tol: v }, buildPanel),
        }).el
      : null,
    n ? hint('背景が赤いときは「色の幅」を下げる') : null,
    row(
      iconize(
        btn(
          '✦ 写真館風におまかせ仕上げ',
          () => {
            // 明るさ・色の自動補正 → フィルター「透明感」を少し → 美肌（ナチュラル。顔のタップがまだなら、タップを待つ）
            const v = autoValues();
            if (!v) {
              toast('明るさ補正ができてから、もう一度押してください');
              return;
            }
            Object.assign(E.state.adj, v);
            E.state.look = { id: 'studio-clear', amount: 60 };
            if (n || !E.segFailed)
              applySkin(SKIN_LEVELS[2][2], () => {
                buildPanel();
                toast('仕上げました（各スライダー・フィルターで調整できます）');
              });
            else {
              commit();
              requestRender();
              askSkinTap(SKIN_LEVELS[2][2]);
            }
          },
          'primary',
        ),
        'quick',
        'おまかせ',
      ),
    ),
  ].filter(Boolean);
}
/** 美肌タブ: タップで肌の場所を追加（拡大中のドラッグは移動） */
/** 顔 AI: 写真の上の顔をタップするとオン・オフ（動かしたときは拡大中の移動） */
function faceaiAction(e, o, p) {
  const start = [e.clientX, e.clientY];
  const pan0 = [...E.pan];
  let moved = false;
  return {
    move: (ev) => {
      if (Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) > 8) moved = true;
      if (moved && E.zoom > 1) {
        E.pan = [pan0[0] + ev.clientX - start[0], pan0[1] + ev.clientY - start[1]];
        applyZoom();
      }
    },
    end: () => {
      if (moved || !E.faceDets || !E.onFaceTap) return;
      const [s, t] = outToSrc(...o, p);
      let best = null;
      let bd = Infinity;
      for (const g of E.faceDets) {
        const d = Math.hypot((g.x - s) * E.W, (g.y - ((g.w * E.W) / E.H) * 0.3 - t) * E.H);
        if (d < g.w * E.W * 0.9 && d < bd) {
          bd = d;
          best = g;
        }
      }
      if (best) E.onFaceTap(best);
    },
  };
}
function skinAction(e, o, p) {
  const start = [e.clientX, e.clientY];
  const pan0 = [...E.pan];
  let moved = false;
  return {
    move: (ev) => {
      if (Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) > 8) moved = true;
      if (moved && E.zoom > 1) {
        E.pan = [pan0[0] + ev.clientX - start[0], pan0[1] + ev.clientY - start[1]];
        applyZoom();
      }
    },
    end: () => {
      if (moved) return;
      const [s, t] = outToSrc(...o, p);
      if (!(s >= 0 && s <= 1 && t >= 0 && t <= 1)) return;
      const pt = E.state.portrait;
      if (pt.seeds.length >= S.MAX_SKIN_SEEDS) {
        toast(`肌の場所は${S.MAX_SKIN_SEEDS}か所までです`);
        return;
      }
      // 強さがまだ「なし」なら、先に選んだ強さ（なければナチュラル）で始める
      const strength = portraitActive(pt) ? {} : E.skinPending || SKIN_LEVELS[2][2];
      E.skinPending = null;
      applySkin({ ...strength, seeds: [...pt.seeds, [s, t]] }, buildPanel);
    },
  };
}

// ── 部分補正 ──
/** 横スクロールの列の、まだ隠れている側の端をうすくする（続きがあると分かるように） */
function fadeRow(el) {
  el.classList.toggle('fade-l', el.scrollLeft > 1);
  el.classList.toggle('fade-r', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
}
function localPanel() {
  const locals = E.state.locals;
  const cur = locals.find((l) => l.id === E.sel);
  const add = (type) => {
    if (locals.length >= S.MAX_LOCALS) {
      toast('部分補正は8つまでです');
      return;
    }
    if (type === 'brush' && locals.filter((l) => l.type === 'brush').length >= S.MAX_BRUSH_LOCALS) {
      toast('ブラシは4つまでです');
      return;
    }
    const l = S.newLocal(type, uid());
    if (type === 'radial') {
      const [s, t] = outToSrc(0.5, 0.5, geoParams(E.state.geo, E.W, E.H));
      l.cx = s;
      l.cy = t;
      l.rx = 0.25;
      l.ry = (0.25 * E.W) / E.H;
    }
    if (type === 'linear') {
      const p = geoParams(E.state.geo, E.W, E.H);
      [l.x1, l.y1] = outToSrc(0.5, 0.15, p);
      [l.x2, l.y2] = outToSrc(0.5, 0.55, p);
    }
    l.adj.exposure = type === 'linear' ? -30 : type === 'radial' ? 20 : 0;
    // 足したらまず見せるのは、ブラシ・色・明るさは範囲を決める操作、端から・丸くは写真の上の丸で範囲を決めるので明るさ・色のスライダー
    E.localView = type === 'brush' || type === 'color' || type === 'luma' ? 'range' : 'adj';
    // 端からだんだん・丸く囲むは、写真の上の丸で範囲を動かす。はじめて足したときだけ、写真の上で一度知らせる（丸を動かすか、6 秒で消える）
    const seen = prefs.get('dragHintSeen', {});
    if ((type === 'linear' || type === 'radial') && !seen[type]) {
      prefs.set('dragHintSeen', { ...seen, [type]: true });
      E.dragHint = l.id;
      clearTimeout(E.dragHintTimer);
      E.dragHintTimer = setTimeout(() => {
        if (E?.dragHint === l.id) {
          E.dragHint = null;
          E.stageHint = '';
          syncStageHint();
        }
      }, 6000);
    }
    locals.push(l);
    E.sel = l.id;
    E.showMask = type === 'brush' || type === 'color' || type === 'luma';
    commit();
    buildPanel();
    requestRender();
    // 足した補正の操作（番号の札・削除・なぞる など）はパネルの上にあるので、いちばん上を見せる
    // （パネルを下へ送ってから「＋ 明るさで選ぶ」などを押すと、送った位置のままで操作が上に隠れていた）
    E.panel.scrollTop = 0;
  };
  const chipsOf = () =>
    locals.map((l, i) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(l.id === E.sel),
          onclick: () => {
            E.sel = l.id;
            buildPanel();
            requestRender();
          },
        },
        `${i + 1}. ${S.LOCAL_TYPES[l.type]}`,
      ),
    );
  const addBtns = () =>
    Object.entries(S.LOCAL_TYPES).map(([k, n]) =>
      btn(
        `＋ ${n}`,
        () => {
          E.localAddOpen = false;
          add(k);
        },
        'small',
      ),
    );
  if (!cur)
    return [
      hint('下から種類を選んで追加'),
      h('div', { class: 'chips locals' }, chipsOf()),
      h('div', { class: 'chips' }, h('span', { class: 'muted small' }, '追加:'), addBtns()),
    ];
  // 補正を選んでいる間は、「追加」の5つを「＋ 追加」1つにたたみ、選んだ補正の操作（なぞる・消す・強さ・削除）を上に出す
  const open = !!E.localAddOpen;
  // 番号の札は 1 行の横スクロール（補正を増やしても札が縦に積まれず、下の切り替え・操作の位置が動かない）。「＋ 追加」は札の外に置いて、いつも見えるように
  const chipRow = h(
    'div',
    {
      class: 'chips locals',
      role: 'group',
      'aria-label': '補正の一覧',
      onscroll: () => {
        E.localChipsX = chipRow.scrollLeft;
        fadeRow(chipRow);
      },
    },
    chipsOf(),
  );
  const head = h(
    'div',
    { class: 'local-head' },
    chipRow,
    h(
      'div',
      { class: 'chips' },
      h(
        'button',
        {
          type: 'button',
          class: 'local-add',
          'aria-expanded': String(open),
          'aria-controls': 'local-adders',
          'aria-label': '＋ 追加',
          onclick: () => {
            E.localAddOpen = !open;
            buildPanel();
          },
        },
        '＋',
        h('span', { class: 'local-add-label' }, ' 追加'),
      ),
    ),
    iconize(
      btn(
        'この補正を削除',
        () => {
          E.state.locals = locals.filter((l) => l.id !== cur.id);
          E.sel = null;
          E.maskCache.clear();
          rebuildMask();
          commit();
          buildPanel();
          requestRender();
        },
        'small danger',
      ),
      'trash',
      '削除',
    ),
  );
  // 作り直した後も、横に送った位置を保ち、選んでいる札が切れていれば見える所まで送る
  queueMicrotask(() => {
    if (!chipRow.isConnected) return;
    chipRow.scrollLeft = E.localChipsX || 0;
    const on = chipRow.querySelector('[aria-pressed="true"]');
    if (on) {
      const l =
        on.getBoundingClientRect().left - chipRow.getBoundingClientRect().left + chipRow.scrollLeft;
      const r = l + on.offsetWidth;
      if (l < chipRow.scrollLeft) chipRow.scrollLeft = l - 8;
      else if (r > chipRow.scrollLeft + chipRow.clientWidth)
        chipRow.scrollLeft = r - chipRow.clientWidth + 8;
    }
    E.localChipsX = chipRow.scrollLeft;
    fadeRow(chipRow);
  });
  const adders = open
    ? h(
        'div',
        {
          class: 'chips local-adders',
          id: 'local-adders',
          role: 'group',
          'aria-label': '追加する種類',
        },
        addBtns(),
      )
    : null;
  if (E.dragHint && E.dragHint === cur.id) E.stageHint = '丸をドラッグして範囲を動かせます';
  // 「範囲を選ぶ」と「明るさ・色」を、上の切り替えで出し分ける（前は明るさ・色のスライダーがブラシの設定の下に隠れていて、見つけにくかった）
  const view =
    E.localView ||
    (cur.type === 'linear' || cur.type === 'radial' || Object.values(cur.adj).some((v) => v)
      ? 'adj'
      : 'range');
  // 塗ったのに明るさ・色が 0 のまま（写真が変わらない）なら、説明を「次は…」にして、切り替えの札を少し光らせる
  const nudge =
    view === 'range' && E.localNudge === cur.id && !Object.values(cur.adj).some((v) => v);
  const how = nudge
    ? '次は「明るさ・色」で明るさなどを変える'
    : {
        brush: '補正する所をなぞる',
        linear: '2本の線の丸をドラッグ',
        radial: '中心・縁の丸をドラッグ',
      }[cur.type];
  const viewSw = chips(
    [
      ['range', '範囲を選ぶ'],
      ['adj', '明るさ・色'],
    ],
    view,
    (v) => {
      E.localView = v;
      E.localNudge = null;
      buildPanel();
      E.panel.scrollTop = 0;
    },
    { label: '設定の切り替え', cls: 'local-view' },
  ).el;
  if (nudge) viewSw.lastElementChild.classList.add('nudge');
  const howEl = how ? hint(how) : null;
  if (nudge) {
    howEl.classList.add('nudge-hint');
    howEl.setAttribute('role', 'status');
  }
  if (view === 'adj') {
    return [
      head,
      adders,
      howEl,
      viewSw,
      ...S.LOCAL_ADJ.map(
        ([k, label]) =>
          slider({
            label,
            min: k === 'blur' ? 0 : -100,
            value: cur.adj[k],
            def: 0,
            onInput: live((v) => {
              cur.adj[k] = v;
            }),
            onChange: commit,
          }).el,
      ),
    ];
  }
  const ctrl = [];
  if (cur.type === 'brush') {
    const b = prefs.get('brush', { size: 8, hard: 50, flow: 100, erase: false });
    const sv = () => prefs.set('brush', b);
    ctrl.push(
      chips(
        [
          [false, '塗る'],
          [true, '消す'],
        ],
        b.erase,
        (v) => {
          b.erase = v;
          sv();
        },
        { label: 'ブラシ', cls: 'paint-mode' },
      ).el,
      slider({
        label: '大きさ',
        min: 1,
        max: 40,
        value: b.size,
        def: 8,
        onChange: (v) => {
          b.size = v;
          sv();
        },
      }).el,
      slider({
        label: '硬さ',
        min: 0,
        max: 100,
        value: b.hard,
        def: 50,
        onChange: (v) => {
          b.hard = v;
          sv();
        },
      }).el,
      slider({
        label: '流量',
        min: 5,
        max: 100,
        value: b.flow,
        def: 100,
        onChange: (v) => {
          b.flow = v;
          sv();
        },
      }).el,
    );
  } else if (cur.type === 'linear') {
    /* 範囲は写真の上の線で決める */
  } else if (cur.type === 'radial') {
    ctrl.push(
      slider({
        label: 'ぼかし幅',
        min: 0,
        max: 100,
        value: cur.feather,
        def: 50,
        onInput: live((v) => {
          cur.feather = v;
        }),
        onChange: commit,
      }).el,
    );
  } else if (cur.type === 'color') {
    ctrl.push(
      row(
        E.colorPick
          ? btn(
              '写真の中の色をタップ…',
              () => {
                E.colorPick = !E.colorPick;
                buildPanel();
              },
              'active',
            )
          : iconize(
              btn('⊙ 写真から色を選ぶ', () => {
                E.colorPick = !E.colorPick;
                buildPanel();
              }),
              'dropper',
              '色を選ぶ',
            ),
      ),
      slider({
        label: '選ぶ色',
        min: 0,
        max: 360,
        value: cur.hue,
        def: cur.hue,
        unit: '°',
        track: 'hue',
        onInput: live((v) => {
          cur.hue = v;
        }),
        onChange: commit,
      }).el,
      slider({
        label: '色の幅',
        min: 5,
        max: 90,
        value: cur.range,
        def: 30,
        onInput: live((v) => {
          cur.range = v;
        }),
        onChange: commit,
      }).el,
      slider({
        label: 'くすんだ色を外す',
        min: 0,
        max: 100,
        value: cur.minSat,
        def: 15,
        onInput: live((v) => {
          cur.minSat = v;
        }),
        onChange: commit,
      }).el,
    );
  } else {
    ctrl.push(
      slider({
        label: '暗い側',
        min: 0,
        max: 100,
        value: Math.round(cur.lo * 100),
        def: 0,
        onInput: live((v) => {
          cur.lo = v / 100;
        }),
        onChange: commit,
      }).el,
      slider({
        label: '明るい側',
        min: 0,
        max: 100,
        value: Math.round(cur.hi * 100),
        def: 35,
        onInput: live((v) => {
          cur.hi = v / 100;
        }),
        onChange: commit,
      }).el,
      slider({
        label: 'なめらかさ',
        min: 0,
        max: 50,
        value: Math.round(cur.soft * 100),
        def: 15,
        onInput: live((v) => {
          cur.soft = v / 100;
        }),
        onChange: commit,
      }).el,
    );
  }
  return [
    head,
    adders,
    howEl,
    viewSw,
    ...ctrl,
    h(
      'div',
      { class: 'local-opts' },
      toggle('範囲を赤く表示', E.showMask, (v) => {
        E.showMask = v;
        requestRender();
      }).el,
      toggle('範囲を反転', cur.invert, (v) => {
        cur.invert = v;
        commit();
        requestRender();
      }).el,
    ),
  ];
}

// ── 情報 ──
/** 写真の情報（名前・大きさ・カメラ・位置情報・ヒストグラム）を、シート（ダイアログ）で出す */
function openInfo() {
  if (!E) return;
  const dlg = h(
    'dialog',
    { class: 'dlg info-dlg', 'aria-labelledby': 'info-h' },
    h('h2', { id: 'info-h' }, '写真の情報'),
    ...infoPanel(),
    h(
      'div',
      { class: 'dlg-actions' },
      iconize(
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, '閉じる'),
        'close',
      ),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  scheduleHistogram();
}
function infoPanel() {
  const p = E.proj;
  const x = p.exif;
  const name = h('input', { id: 'proj-name', maxlength: 80, value: p.name });
  name.addEventListener('change', () => {
    E.proj.name = name.value.trim().slice(0, 80) || '写真';
    db.putProject(E.proj).catch(() =>
      toast('名前を保存できませんでした（容量不足の可能性があります）'),
    );
    $('.ed-title').textContent = E.proj.name;
  });
  const rows = [
    ['元の大きさ', `${p.w}×${p.h}${E.scaled ? `（編集は ${E.W}×${E.H}）` : ''}`],
    ['ファイルの大きさ', fmtBytes(p.size || 0)],
    ['アプリの版', VERSION],
    ['形式', p.raw ? `RAW（${p.raw.format}）` : p.type || '不明'],
    ...(p.raw?.kind === 'libraw'
      ? [
          [
            'RAWの読み込み',
            `RAW データから現像（LibRaw・16bit）${p.raw.model ? `・${p.raw.model}` : ''}。編集中は半分の大きさ、書き出しは元の大きさで現像し直します`,
          ],
        ]
      : []),
    ...(p.raw && p.raw.kind !== 'libraw'
      ? [
          [
            'RAWの読み込み',
            p.raw.kind === 'raw'
              ? `RAW データから現像${p.raw.scaled ? '（大きいので2×2をまとめて半分の大きさに）' : ''}`
              : `カメラが作ったプレビュー画像（${p.raw.previewW}×${p.raw.previewH}）を使用。この形式の RAW データの現像には対応していません`,
          ],
        ]
      : []),
    // 項目名は短く（幅 320px で 3 行に折れていた）。「元の大きさのとき」は値の側に書く
    [
      '書き出す大きさ',
      (() => {
        if (E.scaled && p.w) {
          const o = outputSize(E.state.geo, p.w, p.h);
          const L0 = layout(o.w, o.h, E.state.frame);
          return `${L0.cw}×${L0.ch}（元の大きさのとき。JPEG・PNG は元の写真から描き直します）`;
        }
        const o = outputSize(E.state.geo, E.W, E.H);
        const L0 = layout(o.w, o.h, E.state.frame);
        const k = Math.min(1, Math.sqrt((MAX_PIXELS * 0.99) / (L0.cw * L0.ch))); // 丸めで上限を超えないよう少し余裕を持たせる
        return `${Math.round(L0.cw * k)}×${Math.round(L0.ch * k)}（元の大きさのとき${k < 1 ? '。端末の上限に合わせて縮小' : ''}）`;
      })(),
    ],
  ];
  // 前の版で保存した Exif には、文字の項目に数が入っているものがある（撮影日時が数だと、ここで止まって「情報」が開けなかった）
  const txt = (v) => (typeof v === 'string' ? v : '');
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  if (x) {
    const make = txt(x.make);
    const model = txt(x.model);
    const lens = txt(x.lens);
    const date = txt(x.date);
    const fNumber = num(x.fNumber);
    const exposureTime = num(x.exposureTime);
    const iso = num(x.iso);
    const focalLength = num(x.focalLength);
    if (make || model) rows.push(['カメラ', `${make} ${model}`.trim()]);
    if (lens) rows.push(['レンズ', lens]);
    if (date) rows.push(['撮影日時', date.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1/$2/$3')]);
    const ex = [
      fNumber && `F${fNumber.toFixed(1)}`,
      exposureTime &&
        (exposureTime < 1 ? `1/${Math.round(1 / exposureTime)}秒` : `${exposureTime}秒`),
      iso && `ISO${iso}`,
      focalLength && `${Math.round(focalLength)}mm`,
    ]
      .filter(Boolean)
      .join(' ・ ');
    if (ex) rows.push(['撮影設定', ex]);
  }
  const gps = x?.gps && Number.isFinite(x.gps.lat) && Number.isFinite(x.gps.lon) ? x.gps : null;
  return [
    h('div', { class: 'field' }, h('label', { for: 'proj-name' }, '名前'), name),
    gps
      ? h(
          'div',
          { class: 'gps-warn', role: 'note' },
          h('b', {}, '📍 この写真には撮影場所（位置情報）が入っています'),
          h(
            'span',
            {},
            `緯度 ${gps.lat.toFixed(4)}・経度 ${gps.lon.toFixed(4)}。書き出した画像には入りません。`,
          ),
        )
      : h('p', { class: 'ok-note' }, '✓ 位置情報などは書き出しに含まれません'),
    h(
      'dl',
      { class: 'info' },
      rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
    ),
    histo(),
    h(
      'details',
      { class: 'keys' },
      h('summary', {}, 'キーボードショートカット'),
      h(
        'ul',
        {},
        [
          ['Ctrl/⌘ + Z', '元に戻す'],
          ['Ctrl/⌘ + Shift + Z / Ctrl + Y', 'やり直す'],
          ['\\（押している間）', '編集前を表示'],
          ['Esc', '選択をやめる'],
          ['0', '表示を画面に合わせる'],
        ].map(([k, v]) => h('li', {}, h('kbd', {}, k), ` ${v}`)),
      ),
    ),
  ];
}

// ───────────────────────── 写真の上での操作 ─────────────────────────
function canvasPoint(e) {
  const r = E.view.getBoundingClientRect();
  return [
    ((e.clientX - r.left) / r.width) * E.view.width,
    ((e.clientY - r.top) / r.height) * E.view.height,
  ];
}
const toOut = ([cx, cy]) => [(cx - E.L.ix) / E.L.iw, (cy - E.L.iy) / E.L.ih];
const gp = () => geoParams(E.state.geo, E.W, E.H);
const outToCanvas = ([x, y]) => [E.L.ix + x * E.L.iw, E.L.iy + y * E.L.ih];

function setupPointer(stage) {
  const pts = new Map();
  let action = null;
  let pinch = null;
  // 2本指になったら（写真の外・拡大縮小のボタンの上に置いた指も数える）、なぞっていた線は取り消して、
  // 指を全部離すまでブラシなどを当てない（2本指の拡大・移動が、リップなどの範囲にならないように）
  let multi = false;
  const toMulti = () => {
    if (action) {
      action.cancel?.();
      action = null;
    }
    multi = true;
  };
  // 写真の外の指も数えるため document で受ける（編集画面を閉じたら外す。E.offPointer）
  const ac = new AbortController();
  E.offPointer = () => ac.abort();
  const on = (ev, f) =>
    document.addEventListener(ev, f, { capture: true, passive: true, signal: ac.signal });
  on('pointerdown', (e) => {
    if (e.pointerType === 'touch' && pts.size && !pts.has(e.pointerId) && !stage.contains(e.target))
      toMulti();
  });
  stage.addEventListener('pointerdown', (e) => {
    if (!E || e.button > 0) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    stage.setPointerCapture(e.pointerId);
    if (pts.size === 2) {
      toMulti();
      const [a, b] = [...pts.values()];
      pinch = {
        d: Math.hypot(a[0] - b[0], a[1] - b[1]),
        zoom: E.zoom,
        pan: [...E.pan],
        mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      };
      return;
    }
    if (pts.size > 2 || multi) return;
    action = startAction(e);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!E || !pts.has(e.pointerId)) {
      if (E) hoverCursor(e);
      return;
    }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      interacting();
      E.zoom = Math.min(8, Math.max(1, pinch.zoom * (d / pinch.d)));
      E.pan =
        E.zoom === 1
          ? [0, 0]
          : [pinch.pan[0] + mid[0] - pinch.mid[0], pinch.pan[1] + mid[1] - pinch.mid[1]];
      requestRender();
      return;
    }
    if (action?.move) {
      interacting();
      action.move(e);
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (!pts.size && !touching()) multi = false;
    if (multi) {
      action?.cancel?.();
      action = null;
      return;
    }
    action?.end?.(e);
    action = null;
  };
  let fingers = 0; // 画面に触れている指の数（写真の外も含む）
  const touching = () => fingers > 0;
  on('touchstart', (e) => {
    fingers = e.touches.length;
    if (fingers >= 2) toMulti();
  });
  for (const ev of ['touchend', 'touchcancel'])
    on(ev, (e) => {
      fingers = e.touches.length;
      if (!fingers && !pts.size) multi = false;
    });
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', (e) => {
    action?.cancel?.();
    action = null;
    pts.delete(e.pointerId);
    pinch = null;
    if (!pts.size && !touching()) multi = false;
  });
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!E) return;
      e.preventDefault();
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
      const z = Math.min(8, Math.max(1, E.zoom * f));
      const r = stage.getBoundingClientRect();
      const cx = e.clientX - r.left - r.width / 2;
      const cy = e.clientY - r.top - r.height / 2;
      E.pan =
        z === 1
          ? [0, 0]
          : [cx - (cx - E.pan[0]) * (z / E.zoom), cy - (cy - E.pan[1]) * (z / E.zoom)];
      E.zoom = z;
      interacting();
      requestRender();
    },
    { passive: false },
  );
  stage.addEventListener('dblclick', () => {
    if (!E || ['local', 'heal', 'hide'].includes(E.tool) || FX[E.tool]) return;
    E.zoom = E.zoom > 1 ? 1 : 2.5;
    E.pan = [0, 0];
    requestRender();
  });
}

function hoverCursor(e) {
  const brush =
    E.tool === 'heal' ||
    !!FX[E.tool] ||
    (E.tool === 'local' && E.state.locals.find((l) => l.id === E.sel)?.type === 'brush');
  if (!brush || !E.L) {
    if (E.cursor) {
      E.cursor = null;
      drawHandles();
    }
    return;
  }
  E.cursor = canvasPoint(e);
  drawHandles();
}

/** 押した場所と道具に応じた操作を始める */
function startAction(e) {
  if (!E.L) return null;
  const c = canvasPoint(e);
  const o = toOut(c);
  const p = gp();
  const tool = E.tool;
  // スポイト（ホワイトバランス）
  if (tool === 'color' && E.wbPick) {
    const [s, t] = outToSrc(...o, p);
    const lin = sampleSource(s, t).map((v) => v ** 2.2);
    const [r, g, b] = lin.map((v) => Math.max(v, 1e-4));
    const temp = (b - r) / (0.18 * r + 0.22 * b);
    const avg = (r * (1 + 0.18 * temp) + b * (1 - 0.22 * temp)) / 2;
    const tint = (1 - avg / g) / 0.12;
    E.state.adj.temp = Math.round(Math.max(-1, Math.min(1, temp)) * 100);
    E.state.adj.tint = Math.round(Math.max(-1, Math.min(1, tint)) * 100);
    E.wbPick = false;
    commit();
    buildPanel();
    requestRender();
    toast('ホワイトバランスを合わせました');
    return null;
  }
  if (tool === 'local') return localAction(e, c, o, p);
  if (tool === 'heal') return healAction(c, o, p);
  if (FX[tool]) return fxAction(tool, c, p);
  if (tool === 'skin') return skinAction(e, o, p);
  if (tool === 'faceai') return faceaiAction(e, o, p);
  if (tool === 'hide') return hideAction(c, o, p);
  if (E.zoom > 1) {
    const start = [e.clientX, e.clientY];
    const pan0 = [...E.pan];
    return {
      move: (ev) => {
        E.pan = [pan0[0] + ev.clientX - start[0], pan0[1] + ev.clientY - start[1]];
        applyZoom();
      },
    };
  }
  return null;
}

function localAction(e, c, o, p) {
  const cur = E.state.locals.find((l) => l.id === E.sel);
  if (!cur) return null;
  const toSrc = (pt) => outToSrc(...toOut(pt), p);
  if (cur.type === 'color' && E.colorPick) {
    const [r, g, b] = sampleSource(...toSrc(c));
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const d = mx - mn;
    let hue = 0;
    if (d > 0) hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    cur.hue = Math.round((hue * 60 + 360) % 360);
    cur.minSat = Math.min(cur.minSat, Math.round((d / (mx || 1)) * 50));
    E.colorPick = false;
    commit();
    buildPanel();
    requestRender();
    return null;
  }
  if (cur.type === 'brush') {
    const b = prefs.get('brush', { size: 8, hard: 50, flow: 100, erase: false });
    if (cur.strokes.length >= S.MAX_STROKES) {
      toast('これ以上塗れません。新しいブラシを追加してください');
      return null;
    }
    const st = {
      erase: b.erase,
      size: b.size / 200,
      hard: b.hard / 100,
      flow: b.flow / 100,
      pts: [toSrc(c)],
    };
    cur.strokes.push(st);
    const refresh = () => {
      E.maskDirty = true;
      requestRender();
    }; // マスクの作り直しは次の描画で1回だけ
    refresh(); // 最初の点を塗る（このブラシのキャンバスに足される）
    return {
      move: (ev) => {
        const q = toSrc(canvasPoint(ev));
        const last = st.pts.at(-1);
        if (
          Math.hypot((q[0] - last[0]) * E.W, (q[1] - last[1]) * E.H) <
            st.size * Math.min(E.W, E.H) * 0.2 ||
          st.pts.length >= 2000
        )
          return;
        st.pts.push(q);
        // 新しく伸びた部分だけを塗り足す
        const ent = [...E.maskCache.entries()].find(([k]) => k.startsWith(`${cur.id}:`))?.[1];
        if (ent) paintStroke(ctx2d(ent.c), st, ent.c.width, ent.c.height, st.pts.length - 1);
        refresh();
      },
      end: () => {
        E.maskKey = maskKey();
        commit();
        // はじめて塗ったとき、明るさ・色がまだ全部 0 なら写真は変わらないので、「明るさ・色」の切り替えへそっと誘う（補正ごとに 1 回だけ）
        E.nudged ??= new Set();
        if (
          !st.erase &&
          !E.nudged.has(cur.id) &&
          E.localView !== 'adj' &&
          !Object.values(cur.adj).some((v) => v)
        ) {
          E.nudged.add(cur.id);
          E.localNudge = cur.id;
          buildPanel();
        }
      },
      cancel: () => {
        cur.strokes.pop();
        E.maskCache.clear();
        rebuildMask();
        requestRender();
      },
    };
  }
  // 線形・円形: 一番近い操作点をドラッグ
  const handles = localHandles(cur);
  const tol = 30 * (E.view.width / E.view.getBoundingClientRect().width);
  let best = null;
  let bd = tol;
  for (const hd of handles) {
    const d = Math.hypot(hd.at[0] - c[0], hd.at[1] - c[1]);
    if (d < bd) {
      bd = d;
      best = hd;
    }
  }
  if (!best) return null;
  const start = toSrc(c);
  const snap = S.clone(cur);
  if (E.dragHint) {
    E.dragHint = null;
    E.stageHint = '';
    syncStageHint();
  } // 丸を動かせたので、案内は消す
  return {
    move: (ev) => {
      best.drag(toSrc(canvasPoint(ev)), start, snap);
      requestRender();
    },
    end: commit,
  };
}
function localHandles(l) {
  const p = gp();
  const at = (s, t) => outToCanvas(srcToOut(s, t, p));
  if (l.type === 'linear') {
    return [
      {
        at: at(l.x1, l.y1),
        drag: (q, s0, o) => {
          l.x1 = o.x1 + q[0] - s0[0];
          l.y1 = o.y1 + q[1] - s0[1];
        },
      },
      {
        at: at(l.x2, l.y2),
        drag: (q, s0, o) => {
          l.x2 = o.x2 + q[0] - s0[0];
          l.y2 = o.y2 + q[1] - s0[1];
        },
      },
      {
        at: at((l.x1 + l.x2) / 2, (l.y1 + l.y2) / 2),
        drag: (q, s0, o) => {
          const dx = q[0] - s0[0];
          const dy = q[1] - s0[1];
          Object.assign(l, { x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy });
        },
      },
    ];
  }
  if (l.type === 'radial') {
    return [
      {
        at: at(l.cx, l.cy),
        drag: (q, s0, o) => {
          l.cx = o.cx + q[0] - s0[0];
          l.cy = o.cy + q[1] - s0[1];
        },
      },
      {
        at: at(l.cx + l.rx, l.cy),
        drag: (q) => {
          l.rx = Math.max(0.01, Math.hypot((q[0] - l.cx) * E.W, (q[1] - l.cy) * E.H) / E.W);
        },
      },
      {
        at: at(l.cx, l.cy + l.ry),
        drag: (q) => {
          l.ry = Math.max(0.01, Math.hypot((q[0] - l.cx) * E.W, (q[1] - l.cy) * E.H) / E.H);
        },
      },
    ];
  }
  return [];
}

// ── 写真館の仕上げのブラシ（形を整える・目元と歯・明るく／暗く・しわ取り） ──
// size: ブラシの半径（写真の短い辺に対する %）、amt: 強さ（%）。mode: 道具の中の種類
// 初期値は、前撮りに多い全身・上半身の写真（顔の幅が写真の短い辺の 1〜2 割）に合わせる。種類ごとに覚える
const FX = {
  shape: {
    modes: null,
    type: () => 'warp',
    def: { size: 6, amt: 50 },
    hint: '動かしたい向きへゆっくりなぞる',
  },
  eyes: {
    modes: [
      ['eyes', '目元'],
      ['teeth', '歯'],
      ['lip', 'リップ'],
      ['nose', '鼻筋'],
      ['gaze', '目線'],
    ],
    type: (m) => m,
    def: {
      eyes: { size: 1.5, amt: 45 },
      teeth: { size: 1, amt: 70 },
      lip: { size: 1.2, amt: 50 },
      nose: { size: 1, amt: 50 },
      gaze: { size: 1, amt: 100 },
    },
    hint: {
      gaze: '直したい人の目をタップ',
      eyes: '目のまわりをなぞる',
      teeth: '歯をタップ',
      lip: '色を選んで唇をタップ',
      nose: '鼻をタップ',
    },
  },
  dodge: {
    modes: [
      ['dodge', '明るく'],
      ['burn', '暗く'],
    ],
    type: (m) => m,
    def: { dodge: { size: 3, amt: 20 }, burn: { size: 3, amt: 20 } },
    hint: { dodge: '明るくしたい所をなぞる', burn: '暗くしたい所をなぞる' },
  },
  wrinkle: { modes: null, type: () => 'wrinkle', def: { size: 4, amt: 85 }, hint: 'しわをなぞる' },
};
const fxMode = (tool) => prefs.get(`fx2:${tool}:mode`, FX[tool].modes?.[0][0] ?? null);
function fxPrefs(tool) {
  const d = FX[tool];
  const mode = fxMode(tool);
  const def = mode ? d.def[mode] : d.def;
  const v = prefs.get(`fx2:${tool}:${mode ?? ''}`, {});
  // リップは唇を AI で見つけて範囲をアプリが決めるので、ブラシの大きさは決まった値（なぞった所は目印。前に変えた値は使わない）
  return {
    size: FIXED_SIZE.includes(mode) ? def.size : (v.size ?? def.size),
    amt: v.amt ?? def.amt,
    mode,
    def,
  };
}
const FIXED_SIZE = ['lip'];
const setFxPrefs = (tool, patch) => {
  const f = fxPrefs(tool);
  prefs.set(`fx2:${tool}:${f.mode ?? ''}`, { size: patch.size ?? f.size, amt: patch.amt ?? f.amt });
};
/** ブラシの半径（画面の Canvas の画素） */
function fxRadiusCanvas(tool) {
  return (fxPrefs(tool).size / 100) * Math.min(E.L.iw, E.L.ih);
}
/** ブラシの大きさを変えたとき、写真の真ん中にブラシの丸を少しの間だけ出す（スマホでは指を置くまで丸が見えないので） */
let fxPreviewTimer = 0;
function showBrushPreview() {
  if (!E?.L) return;
  E.cursor = [E.L.ix + E.L.iw / 2, E.L.iy + E.L.ih / 2];
  drawHandles();
  clearTimeout(fxPreviewTimer);
  fxPreviewTimer = setTimeout(() => {
    if (E) {
      E.cursor = null;
      drawHandles();
    }
  }, 1500);
}
function fxPanel(tool) {
  const d = FX[tool];
  const f = fxPrefs(tool);
  if (tool === 'shape') warmPersonSeg(); // 背景を動かさないための AI を先に読み込んでおく
  // 種類（リップ・鼻筋など）は下の項目の列で選ぶので、パネルには出さない。消すのも、その種類の分だけ
  const types = [d.type(f.mode)];
  const n = E.state.retouch.filter((o) => types.includes(o.type)).length;
  E.stageHint = typeof d.hint === 'string' ? d.hint : d.hint[f.mode];
  return [
    f.mode === 'lip' ? lipColorPicker(tool, f) : null,
    // 鼻筋・目線・リップはタップした所の顔を AI で見つけて当てるので、ブラシの大きさは出さない（出すと迷う）
    // リップで変えられるのは色と濃さだけ（濃さは lipColorPicker の中。中身はこの道具の強さ）
    ['nose', 'gaze', 'lip'].includes(f.mode)
      ? null
      : slider({
          label: 'ブラシの大きさ',
          min: 0.5,
          max: 30,
          step: 0.5,
          value: f.size,
          def: f.def.size,
          onInput: (v) => {
            setFxPrefs(tool, { size: v });
            showBrushPreview();
          },
          onChange: (v) => {
            setFxPrefs(tool, { size: v });
            showBrushPreview();
          },
        }).el,
    f.mode === 'lip'
      ? null
      : slider({
          label: f.mode === 'gaze' ? 'カメラへ寄せる量' : '強さ',
          min: 5,
          max: 100,
          value: f.amt,
          def: f.def.amt,
          unit: '%',
          onChange: (v) => {
            setFxPrefs(tool, { amt: v });
            refocusOps(types[0], { amt: v / 100 });
          },
        }).el,
    f.mode === 'gaze' ? gazeTuner() : null,
    // 回数の行はいつも出す（当てたときにパネルの高さが変わって写真が動かないように）
    h(
      'div',
      { class: 'btn-row fx-count' },
      h('span', { class: 'muted small' }, `当てた回数: ${n}`),
      Object.assign(
        iconize(
          btn(
            `${itemLabel(curItem())}をすべて消す`,
            () => {
              E.state.retouch = E.state.retouch.filter((o) => !types.includes(o.type));
              rebuildSource();
              commit();
              buildPanel();
              requestRender();
            },
            'ghost small',
          ),
          'trash',
          '全部消す',
        ),
        { disabled: !n },
      ),
    ),
  ];
}
/** 強さ・色を変えたら、この項目を開いてから当てた分（唇・鼻など）にも、その場で当て直す */
function refocusOps(type, patch) {
  if (type === 'warp') return; // 形（輪郭）はなぞった時に動かした形なので、当て直さない
  const from = E.focusSnap?.retouch?.length ?? E.state.retouch.length;
  const ops = E.state.retouch.slice(from).filter((o) => o.type === type);
  if (!ops.length) return;
  for (const o of ops) Object.assign(o, S.clone(patch));
  rebuildSource();
  commit();
  requestRender();
}
/** 目線の微調整: 最後に直した人の黒目を、矢印で少しずつ（黒目の半径の 1 割ずつ）動かす */
function gazeTuner() {
  const op =
    E.state.retouch.findLast?.((o) => o.type === 'gaze') ??
    [...E.state.retouch].reverse().find((o) => o.type === 'gaze');
  if (!op) return null;
  const nudge = (dx, dy) => {
    const t = op.tune || [0, 0];
    op.tune = [+(t[0] + dx).toFixed(2), +(t[1] + dy).toFixed(2)];
    rebuildSource();
    commit();
    buildPanel();
    requestRender();
  };
  const arrow = (label, dx, dy, title) =>
    btn(label, () => nudge(dx, dy), 'ghost small gaze-arrow', title);
  const t = op.tune || [0, 0];
  return h(
    'div',
    { class: 'gaze-tune' },
    h(
      'p',
      { class: 'muted small' },
      `黒目の微調整（最後にタップした人）${t[0] || t[1] ? `: 横 ${t[0] > 0 ? '+' : ''}${t[0]}・縦 ${t[1] > 0 ? '+' : ''}${t[1]}` : ''}`,
    ),
    h(
      'div',
      { class: 'gaze-pad', role: 'group', 'aria-label': '黒目を動かす' },
      h('span'),
      arrow('↑', 0, -0.1, '黒目を上へ'),
      h('span'),
      arrow('←', -0.1, 0, '黒目を左へ'),
      btn(
        '戻す',
        () => {
          if (op.tune) {
            delete op.tune;
            rebuildSource();
            commit();
            buildPanel();
            requestRender();
          }
        },
        'ghost small',
      ),
      arrow('→', 0.1, 0, '黒目を右へ'),
      h('span'),
      arrow('↓', 0, 0.1, '黒目を下へ'),
      h('span'),
    ),
  );
}
/** リップの色（選んだ見本）。見本の色そのものを目標にする */
// 色合い・色の明るさ・色の濃さ（彩度）を変えられた前の版の色は、色合いのいちばん近い見本に
const rgbToHsl = ([r, g, b]) => {
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (!d) return [0, 0, Math.round(l * 100)];
  const s = d / (1 - Math.abs(2 * l - 1));
  let hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hh = (hh * 60 + 360) % 360;
  return [Math.round(hh), Math.round(s * 100), Math.round(l * 100)];
};
function lipKey() {
  const k = prefs.get('lipCol', null);
  if (LIP_COLORS.some(([kk]) => kk === k)) return k;
  const old = prefs.get('lipHsl', null);
  if (!Array.isArray(old) || old.length !== 3) return LIP_COLORS[0][0];
  const dh = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  const dist = ([hh, s, l]) =>
    dh(hh, old[0]) + Math.abs(l - old[2]) * 0.5 + Math.abs(s - old[1]) * 0.2;
  return LIP_COLORS.reduce((best, c) =>
    dist(rgbToHsl(c[2])) < dist(rgbToHsl(best[2])) ? c : best,
  )[0];
}
const lipColor = () => LIP_COLORS.find(([k]) => k === lipKey())[2];
/**
 * リップで変えられるのは、色（見本）と濃さの 2 つだけ。
 * 濃さ: 元の唇の色から選んだ色へ、どこまで寄せるか（薄付き〜しっかり）。色の彩度を下げると唇が灰色っぽく、上げると蛍光色のように浮くので、彩度ではなく寄せる量にする
 */
function lipColorPicker(tool, f) {
  const cur = lipKey();
  return h(
    'div',
    { class: 'lip-picker' },
    h(
      'div',
      { class: 'chips lip-colors', role: 'group', 'aria-label': 'リップの色' },
      LIP_COLORS.map(([k, label, rgb]) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(k === cur),
            onclick: () => {
              prefs.set('lipCol', k);
              refocusOps('lip', { col: lipColor() });
              buildPanel();
            },
          },
          h('span', {
            class: 'lip-dot',
            'aria-hidden': 'true',
            style: { background: `rgb(${rgb.join(' ')})` },
          }),
          label,
        ),
      ),
    ),
    slider({
      label: '濃さ',
      min: 10,
      max: 100,
      value: f.amt,
      def: f.def.amt,
      unit: '%',
      onChange: (v) => {
        setFxPrefs(tool, { amt: v });
        refocusOps('lip', { amt: v / 100 });
      },
    }).el,
  );
}
/** AI で見つけた口の輪郭を、保存する形に（座標は 5 桁まで） */
const round5 = (pts) => pts.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);
const roundLips = (lips) => lips.map((l) => ({ outer: round5(l.outer), inner: round5(l.inner) }));
/** AI で見つけた両目を、保存する形に */
const roundEyes = (faces) =>
  faces.map((f) =>
    f.map((e) => ({
      lid: round5(e.lid),
      iris: round5(e.iris),
      pose: (e.pose || [0, 0]).map((v) => +v.toFixed(4)),
    })),
  );
/** なぞる操作。形を整えるは、なぞりながらその場で動かす。ほかは指を離したときに当てる */
function fxAction(tool, c, p) {
  const f = fxPrefs(tool);
  const type = FX[tool].type(f.mode);
  const r = Math.min(0.3, Math.max(0.002, (f.size / 100) * outputScaleToSrc())); // 元写真の短い辺に対する割合
  const amt = f.amt / 100;
  const toSrc = (q) => outToSrc(...toOut(q), p);
  const pts = [toSrc(c)];
  const path = [c];
  E.cursor = c;
  drawHandles(); // 指を置いた所にブラシの丸を出す
  if (E.state.retouch.length >= S.MAX_RETOUCH) {
    toast('修復・仕上げは300回までです');
    return null;
  }
  const step = r * Math.min(E.W, E.H) * (type === 'warp' ? 0.15 : 0.3); // 点の間隔（元写真の画素）
  const far = (a, b) => Math.hypot((a[0] - b[0]) * E.W, (a[1] - b[1]) * E.H) >= step;
  let live = null;
  let raf = 0;
  if (type === 'warp') {
    // なぞりながら動かす: 編集用の画素に 1 区間ずつ当てて、画面に反映する
    if (!E.src) {
      const rr = retouchCanvas(srcBase(), E.state.retouch, E.state.portrait, E.skinCache);
      E.src = rr.canvas;
      E.srcData = rr.data;
    }
    const ctx = ctx2d(E.src, { willReadFrequently: true });
    if (!E.srcData) E.srcData = ctx.getImageData(0, 0, E.W, E.H);
    // 背景を動かさないために、なぞり始めのまわりの人物の地図を AI に頼む。届くまでの区間はためておき、届いたらまとめて当てる
    // （保存した線から作り直すときと同じ順になる）。AI を使えなければ地図なし（背景も動く）
    const rp = Math.max(1.5, r * Math.min(E.W, E.H));
    const p0 = [pts[0][0] * E.W, pts[0][1] * E.H];
    live = { ctx, dirty: null, rad: rp, stroke: null, done: 1, pm: undefined };
    const e0 = E;
    live.ready = personMap(E.srcData, warpProtectBox(pts[0], r, E.W, E.H), WARP_MAP_N).then(
      (pm) => {
        if (E !== e0) return;
        live.pm = pm || undefined;
        live.stroke = warpStroke(
          E.srcData,
          rp,
          warpProtect(live.pm, rp, { W: E.W, H: E.H, ox: 0, oy: 0 }, p0),
          WARP_SHAPE,
        );
        live.apply();
      },
    );
    live.apply = () => {
      if (!live.stroke) return;
      for (; live.done < pts.length; live.done++) {
        const a0 = [pts[live.done - 1][0] * E.W, pts[live.done - 1][1] * E.H];
        const a1 = [pts[live.done][0] * E.W, pts[live.done][1] * E.H];
        const box = live.stroke.seg(a0, a1, amt);
        if (box) {
          const d = live.dirty;
          live.dirty = d
            ? [
                Math.min(d[0], box[0]),
                Math.min(d[1], box[1]),
                Math.max(d[0] + d[2], box[0] + box[2]) - Math.min(d[0], box[0]),
                Math.max(d[1] + d[3], box[1] + box[3]) - Math.min(d[1], box[1]),
              ]
            : box;
        }
      }
      if (live.dirty && !raf) raf = requestAnimationFrame(flush);
    };
  }
  const flush = () => {
    raf = 0;
    if (!live?.dirty) return;
    const [x, y, w, hh] = live.dirty;
    live.ctx.putImageData(E.srcData, 0, 0, x, y, w, hh);
    live.dirty = null;
    E.engine.setSource(E.src, E.W, E.H);
    requestRender();
  };
  return {
    move: (e) => {
      const q = canvasPoint(e);
      const s = toSrc(q);
      if (!far(s, pts.at(-1)) || pts.length >= S.MAX_BRUSH_POINTS) return;
      pts.push(s);
      path.push(q);
      if (live) {
        live.apply();
        E.cursor = q;
        drawHandles();
      } else {
        E.fxPath = path;
        E.cursor = q;
        drawHandles();
      }
    },
    end: (e) => {
      E.fxPath = null;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (e?.pointerType !== 'mouse') E.cursor = null; // 指で描いたときは、離したら丸を消す
      const op = { type, pts, r, amt, ...(type === 'lip' ? { col: lipColor() } : {}) };
      if (live) {
        if (pts.length < 2) {
          drawHandles();
          return;
        }
        op.v = 5;
        const e0 = E;
        const finish = () => {
          if (E !== e0) return;
          E.stageEl.classList.remove('busy', 'warp');
          if (live.pm) op.pm = live.pm;
          live.apply();
          if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
          }
          flush();
          E.state.retouch.push(op);
          E.retouchKey = sourceKey(E.state);
          E.small = null;
          commit();
          buildPanel();
          requestRender();
        };
        if (live.stroke) finish();
        else {
          E.stageEl.classList.add('busy', 'warp');
          live.ready.then(finish);
        } // 人物の地図がまだなら、届いてから当てる
        return;
      } else if (type === 'gaze') {
        // タップした所は目印。そのそばの顔の両目を AI で見つけ、黒目をカメラの方へ動かす（見つからなければ何もしない）
        drawHandles();
        E.stageEl.classList.add('busy', 'lips');
        const e0 = E;
        findEyes(baseImageData(), pts, r).then((eyes) => {
          if (E !== e0) return;
          E.stageEl.classList.remove('busy', 'lips');
          if (!eyes?.length) {
            toast(
              eyes
                ? '顔が見つかりませんでした'
                : '顔を見つける AI を使えないので、目線は直せません',
            );
            return;
          }
          op.eyes = roundEyes(eyes);
          addRetouch(op);
          commit();
          buildPanel();
          requestRender();
        });
        return;
      } else if (type === 'lip' || type === 'teeth') {
        // なぞった所・タップした所は目印。そのそばの口を AI で見つけ、唇・歯の範囲はアプリが決める（はじめての 1 回は少し時間がかかる）
        drawHandles(); // なぞった線は、AI を待たずにすぐ消す
        E.stageEl.classList.add('busy', 'lips');
        const e0 = E;
        findMouth(baseImageData(), pts, r).then((lips) => {
          if (E !== e0) return;
          E.stageEl.classList.remove('busy', 'lips');
          if (lips?.length) {
            op.lips = roundLips(lips);
            op.whole = true;
          } else {
            // 口が見つからないときは、今までどおり、なぞった所の唇・歯の色の所だけ
            const what = type === 'lip' ? '唇' : '歯';
            toast(
              lips
                ? `口が見つからないので、なぞった所だけ補正しました`
                : `なぞった所だけ補正しました`,
            );
          }
          addRetouch(op);
          commit();
          buildPanel();
          requestRender();
        });
        return;
      } else if (type === 'nose') {
        // タップした所の顔を AI で見つけ、鼻の点（鼻筋のまん中・ふち・頬の境目）から範囲をアプリが決める。顔が見つからなければ何もしない
        drawHandles();
        E.stageEl.classList.add('busy', 'face');
        const e0 = E;
        findFaceAt(baseImageData(), pts, r).then((face) => {
          if (E !== e0) return;
          E.stageEl.classList.remove('busy', 'face');
          if (!face) {
            toast(
              face === null
                ? '顔を見つける AI を使えないので、鼻筋は補正できませんでした'
                : '顔が見つかりませんでした（小さい顔は拡大してからタップ）',
            );
            return;
          }
          op.nose = {};
          for (const [k, ids] of Object.entries(NOSE_POINTS))
            op.nose[k] = ids.map((i) => [+face[i][0].toFixed(5), +face[i][1].toFixed(5)]);
          op.v = 2; // 2 版（はっきり効く・鼻の横を細くする）
          addRetouch(op);
          commit();
          buildPanel();
          requestRender();
        });
        return;
      } else addRetouch(op);
      commit();
      buildPanel();
      requestRender();
    },
    cancel: () => {
      E.fxPath = null;
      E.cursor = null;
      if (raf) cancelAnimationFrame(raf);
      if (live && pts.length > 1) {
        const e0 = E;
        live.ready.then(() => {
          if (E !== e0) return;
          E.state.retouch.push({ type, pts, r, amt, v: 5, ...(live.pm ? { pm: live.pm } : {}) });
          E.retouchKey = sourceKey(E.state);
          rebuildSource();
        });
      }
      drawHandles();
    },
  };
}

function healAction(c, o, p) {
  const size = (prefs.get('healSize', 3) / 100) * 0.6; // 短い辺に対する半径の割合
  const path = [c];
  return {
    move: (e) => {
      path.push(canvasPoint(e));
      E.healPath = path;
      drawHandles();
    },
    end: () => {
      E.healPath = null;
      // なぞった線に沿って、半径ごとに修復点を置く
      const rCanvas = size * Math.min(E.L.iw, E.L.ih);
      const spots = [path[0]];
      for (const q of path)
        if (Math.hypot(q[0] - spots.at(-1)[0], q[1] - spots.at(-1)[1]) > rCanvas * 1.2)
          spots.push(q);
      const srcR = size * outputScaleToSrc();
      for (const q of spots.slice(0, 40)) {
        const [s, t] = outToSrc(...toOut(q), p);
        if (s >= 0 && s <= 1 && t >= 0 && t <= 1)
          addRetouch({
            type: 'heal',
            x: s,
            y: t,
            r: Math.min(0.2, Math.max(0.002, srcR)),
            sx: null,
            sy: null,
          });
      }
      commit();
      buildPanel();
      requestRender();
    },
    cancel: () => {
      E.healPath = null;
      drawHandles();
    },
  };
}
/** 出力画像の短い辺に対する割合 → 元写真の短い辺に対する割合 */
function outputScaleToSrc() {
  const o = outputSize(E.state.geo, E.W, E.H);
  return Math.min(o.w, o.h) / Math.min(E.W, E.H) / gp().zoom;
}

function hideAction(c, o, p) {
  const start = c;
  return {
    move: (e) => {
      E.rect = [start, canvasPoint(e)];
      drawHandles();
    },
    end: () => {
      const r = E.rect;
      E.rect = null;
      if (!r || Math.abs(r[0][0] - r[1][0]) < 6 || Math.abs(r[0][1] - r[1][1]) < 6) {
        drawHandles();
        toast('隠したい場所を四角く囲むようにドラッグしてください');
        return;
      }
      const corners = [
        [r[0][0], r[0][1]],
        [r[1][0], r[0][1]],
        [r[0][0], r[1][1]],
        [r[1][0], r[1][1]],
      ].map((q) => outToSrc(...toOut(q), p));
      const xs = corners.map((q) => Math.min(1, Math.max(0, q[0])));
      const ys = corners.map((q) => Math.min(1, Math.max(0, q[1])));
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      addRetouch({
        type: prefs.get('hideMode', 'mosaic'),
        x,
        y,
        w: Math.max(0.001, Math.max(...xs) - x),
        h: Math.max(0.001, Math.max(...ys) - y),
        size: prefs.get('hideSize', 20),
      });
      commit();
      buildPanel();
      requestRender();
    },
    cancel: () => {
      E.rect = null;
      drawHandles();
    },
  };
}

/** 操作点・選択枠などを SVG で重ねて描く */
function drawHandles() {
  if (!E?.L) return;
  const svg = E.svg;
  const NS = 'http://www.w3.org/2000/svg';
  svg.setAttribute('viewBox', `0 0 ${E.view.width} ${E.view.height}`);
  svg.replaceChildren();
  const k = E.view.width / Math.max(1, E.view.getBoundingClientRect().width || E.view.width);
  const el = (tag, attrs) => {
    const e = document.createElementNS(NS, tag);
    for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v);
    svg.append(e);
    return e;
  };
  const dot = (x, y, r = 9) => {
    el('circle', { cx: x, cy: y, r: r * k, class: 'hd' });
  };
  const L = E.L;
  if (E.showOriginal) return;
  if (E.tool === 'local') {
    const cur = E.state.locals.find((l) => l.id === E.sel);
    if (cur?.type === 'linear') {
      const [a, b, m] = localHandles(cur).map((x) => x.at);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 2000;
      const ny = (dx / len) * 2000;
      for (const q of [a, b])
        el('line', {
          x1: q[0] - nx,
          y1: q[1] - ny,
          x2: q[0] + nx,
          y2: q[1] + ny,
          class: 'guide',
          'stroke-width': 2 * k,
        });
      el('line', {
        x1: a[0],
        y1: a[1],
        x2: b[0],
        y2: b[1],
        class: 'guide dashed',
        'stroke-width': 1.5 * k,
      });
      dot(...a);
      dot(...b);
      dot(...m, 7);
    } else if (cur?.type === 'radial') {
      const [c, rx, ry] = localHandles(cur).map((x) => x.at);
      const a = (Math.atan2(rx[1] - c[1], rx[0] - c[0]) * 180) / Math.PI;
      el('ellipse', {
        cx: c[0],
        cy: c[1],
        rx: Math.hypot(rx[0] - c[0], rx[1] - c[1]),
        ry: Math.hypot(ry[0] - c[0], ry[1] - c[1]),
        transform: `rotate(${a} ${c[0]} ${c[1]})`,
        class: 'guide',
        'stroke-width': 2 * k,
      });
      dot(...c);
      dot(...rx, 7);
      dot(...ry, 7);
    }
  }
  if (E.tool === 'faceai' && E.faceDets) {
    // 見つけた顔（番号つき。オンは緑）
    const p = gp();
    const fa = E.state.faceai;
    E.faceDets.forEach((g, i) => {
      const [x, y] = outToCanvas(srcToOut(g.x, g.y, p));
      const r = g.w * L.iw * 0.85;
      const cy = y - r * 0.3; // 鼻先より少し上を中心に
      const on = fa.faces.some(
        (q) => q.on && Math.hypot(q.x - g.x, q.y - g.y) < Math.max(g.w * 0.4, 0.01),
      );
      el('circle', {
        cx: x,
        cy,
        r,
        class: `face-ring${on ? ' on' : ''}`,
        'stroke-width': (on ? 3 : 2) * k,
      });
      const bx = x - r * 0.7;
      const by = cy - r * 0.7;
      const br = 12 * k;
      el('circle', { cx: bx, cy: by, r: br, class: `face-num${on ? ' on' : ''}` });
      const t = el('text', {
        x: bx,
        y: by,
        class: 'face-num-t',
        'font-size': 15 * k,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
      });
      t.textContent = String(i + 1);
    });
  }
  if (E.tool === 'skin') {
    // 肌として選んだ場所
    const p = gp();
    for (const [sx, sy] of E.state.portrait.seeds) {
      const [x, y] = outToCanvas(srcToOut(sx, sy, p));
      el('circle', { cx: x, cy: y, r: 7 * k, class: 'skin-seed' });
    }
  }
  if (E.healPath)
    el('polyline', {
      points: E.healPath.map((q) => q.join(',')).join(' '),
      class: 'heal-path',
      'stroke-width': (prefs.get('healSize', 3) / 100) * 0.6 * Math.min(L.iw, L.ih) * 2,
    });
  if (E.rect) {
    const [a, b] = E.rect;
    el('rect', {
      x: Math.min(a[0], b[0]),
      y: Math.min(a[1], b[1]),
      width: Math.abs(a[0] - b[0]),
      height: Math.abs(a[1] - b[1]),
      class: 'sel-rect',
      'stroke-width': 2 * k,
    });
  }
  if (E.fxPath)
    el('polyline', {
      points: E.fxPath.map((q) => q.join(',')).join(' '),
      class: 'heal-path',
      'stroke-width': fxRadiusCanvas(E.tool) * 2,
    });
  if (E.cursor && FX[E.tool])
    el('circle', {
      cx: E.cursor[0],
      cy: E.cursor[1],
      r: fxRadiusCanvas(E.tool),
      class: 'cursor',
      'stroke-width': 1.5 * k,
    });
  if (E.cursor && (E.tool === 'heal' || E.tool === 'local')) {
    const r =
      E.tool === 'heal'
        ? (prefs.get('healSize', 3) / 100) * 0.6 * Math.min(L.iw, L.ih)
        : ((prefs.get('brush', { size: 8 }).size / 200) * Math.min(L.iw, L.ih)) /
          outputScaleToSrc();
    el('circle', { cx: E.cursor[0], cy: E.cursor[1], r, class: 'cursor', 'stroke-width': 1.5 * k });
  }
}

// ───────────────────────── キーボード ─────────────────────────
function onKey(e) {
  if (!E) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range';
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y' && !typing) {
    e.preventDefault();
    redo();
    return;
  }
  if (typing) return;
  if (e.key === '\\') {
    E.setOrig(true);
    return;
  }
  if (e.key === 'Escape') {
    E.wbPick = false;
    E.colorPick = false;
    buildPanel();
    requestRender();
  }
  if (e.key === '0') {
    E.zoom = 1;
    E.pan = [0, 0];
    requestRender();
  }
}
function onKeyUp(e) {
  if (E && e.key === '\\') E.setOrig(false);
}

// ───────────────────────── 書き出し ─────────────────────────
const canWebp = (() => {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    return c.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    return false;
  }
})();

/** 1枚を書き出す（元の大きさで描き直す） */
/** 編集内容を当てた画像を、Canvas に描く（書き出し・グリッドで使う） */
function renderToCanvas({ base, W, H, state }, { maxSide } = {}) {
  const glc = document.createElement('canvas');
  const eng = new Engine(glc);
  try {
    const st = S.validateState(state);
    let src = base;
    if (st.retouch.length || portraitActive(st.portrait))
      src = retouchCanvas(base, st.retouch, st.portrait).canvas;
    eng.setSource(src, W, H);
    eng.setMask(buildMask(st, W, H));
    const o = outputSize(st.geo, W, H);
    // 枠・余白を含めた最終的な大きさで、長辺の指定と端末の上限（iPhone の Canvas は約1,670万画素まで）を守る
    const L0 = layout(o.w, o.h, st.frame);
    const s = Math.min(
      1,
      (maxSide || Infinity) / Math.max(L0.cw, L0.ch),
      eng.maxSize / Math.max(o.w, o.h),
      Math.sqrt((MAX_PIXELS * 0.99) / (L0.cw * L0.ch)),
    ); // 丸めで上限を超えないよう少し余裕を持たせる
    const w = Math.max(1, Math.round(o.w * s));
    const hgt = Math.max(1, Math.round(o.h * s));
    eng.render(effective(st), w, hgt);
    const out = document.createElement('canvas');
    compose(out, glc, st);
    return out;
  } finally {
    eng.dispose();
  }
}
async function canvasToBlob(canvas, format, quality, space = COLOR_SPACE) {
  let out = canvas;
  // JPEG は透明にできないので白で埋める。sRGB で書き出すときは、sRGB の Canvas に描き写す（ブラウザが色を変換する）
  if (format === 'image/jpeg' || space !== COLOR_SPACE) {
    const f = document.createElement('canvas');
    f.width = out.width;
    f.height = out.height;
    const ctx = f.getContext('2d', { colorSpace: space });
    if (format === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, f.width, f.height);
    }
    ctx.drawImage(out, 0, 0);
    out = f;
  }
  const blob = await new Promise((r) => out.toBlob(r, format, quality));
  if (!blob) throw new Error('toBlob');
  return { blob, w: out.width, h: out.height };
}
/**
 * 1枚を書き出す。編集用に縮めた写真（約1,670万画素まで）より大きく書き出すときは、元の写真から帯ごとに描き直す（fullres.js）
 * @param {object} src { base, W, H, state, full?（元の大きさの写真）, origW, origH, hqCanvas?・hqRes?（編集中に作った、暗所補正・ブレ補正をした写真とブレ補正の差分） }
 */
async function renderToBlob(src, { format, quality, maxSide, space = COLOR_SPACE, onProgress }) {
  const st0 = S.validateState(src.state);
  const ll = lowlightActive(st0.adj) ? lowlightOptions(st0.adj) : null; // 暗所補正（ノイズ除去 → 明るさ）
  const db = deblurActive(st0.adj); // ブレ補正（明るさの後、粒の前）
  const fa = faceaiActive(st0); // 顔 AI
  const bk = bokehActive(st0.adj); // 背景のぼかし（いちばん後）
  const cr = crispActive(st0.adj); // 髪・服をくっきり（全体 AI の差分を重みで）
  // 暗所補正・ブレ補正をするときは、美肌の肌の判定・修復のコピー元も、補正した写真（編集用の大きさ）で決める。編集中と同じになる
  let work = src.base;
  let pre = 0;
  let res = null;
  let faces = null;
  let whole = null;
  let bokeh = null; // pre: 進捗のうち、ここで使った割合
  if (ll || db || fa || bk || cr) {
    if (!src.hqCanvas) pre = db || fa || cr ? 0.6 : 0.3;
    if (src.hqCanvas) {
      work = src.hqCanvas;
      res = src.hqRes || null;
      faces = src.hqFaces || null;
      whole = src.hqWhole || null;
      bokeh = src.hqBokeh || null;
    } else {
      ({
        canvas: work,
        res,
        faces,
        whole,
        bokeh,
      } = await enhanceSource(
        {
          base: src.base,
          W: src.W,
          H: src.H,
          origW: src.origW || src.W,
          origH: src.origH || src.H,
        },
        st0.adj,
        { state: st0, onProgress: (t) => onProgress?.(t * pre) },
      ));
    }
    if (portraitActive(st0.portrait))
      await ensureSkinSeg(
        ctx2d(toCanvas(work, src.W, src.H), { willReadFrequently: true }).getImageData(
          0,
          0,
          src.W,
          src.H,
        ),
      );
  }
  if (useFull(src, format, maxSide)) {
    const st = st0;
    // 修復で自動で選んだコピー元は、編集用の大きさで決めておく（プレビューと同じ場所になる）
    if (st.retouch.some((o) => o.type === 'heal' && o.sx == null))
      retouchCanvas(work, st.retouch, null);
    try {
      return await exportFull({
        full: src.full,
        work,
        lowlightFrom: src.base,
        lowlightPre: src.lowlightPre || null,
        state: st,
        mask: buildMask(st, src.full.width, src.full.height),
        format,
        quality,
        space,
        maxSide,
        lowlight: ll,
        deblur: db ? { res, amount: deblurAmount(st0.adj), grain: 0 } : null, // 暗所補正があるときの粒は、書き出しで測ったノイズの量で決まる
        faces:
          fa && faces?.length ? { list: faces, editW: src.W, amount: faceaiAmount(st0) } : null,
        whole: (fa && faceaiWhole(st0)) || cr ? whole : null,
        bokeh: bk ? bokeh : null,
        onProgress: onProgress && ((t) => onProgress(pre + (1 - pre) * t)),
      });
    } catch (e) {
      console.warn('元の大きさで書き出せなかったので、編集用の大きさで書き出します', e);
    }
  }
  if (ll || db || fa || bk || cr) src = { ...src, base: work, state: withoutLowlight(st0) };
  return canvasToBlob(renderToCanvas(src, { maxSide }), format, quality, space);
}
/**
 * 書き出し用に、元の大きさの写真を読み込む。RAW（LibRaw）は元の大きさで現像し直す（時間がかかる）。
 * gain: 編集中と同じ明るさになるよう、編集中の現像で決めた倍率を使う
 */
async function loadFull(proj, blob, state, gain) {
  if (proj.raw?.kind === 'libraw') {
    const r = await decodeLibRaw(await blob.arrayBuffer(), { half: false });
    return pixelSource(prepareLin(r.lin, r.fullW, gain), state.raw);
  }
  return (await decodeAny(blob, proj.fileName, proj)).image;
}
/** 元の写真から描き直すか（編集用に縮めていて、それより大きく書き出すとき。WebP は帯ごとに作れないので縮めたまま） */
function useFull(src, format, maxSide) {
  return (
    !!src.full &&
    format !== 'image/webp' &&
    (src.full.width > src.W || src.full.height > src.H) &&
    (!maxSide || maxSide > Math.max(src.W, src.H))
  );
}
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const safeName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || 'photo';

/** 書き出しを写真アプリへ渡すか（スマホ・タブレットで、画像を共有できるとき）。パソコンはダウンロードにする */
function savesToPhotos() {
  if (!navigator.canShare) return false;
  return (
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ||
    matchMedia('(pointer: coarse)').matches
  );
}

/**
 * スマホで写真アプリに保存するときに、先に作っておいた画像（{ sig, items: [{ blob, i, p }] }）。
 * iPhone は、押してから時間がたつと共有メニューを開けない。書き出しの画面を開いたらすぐ作り始め、
 * 「写真アプリに保存」を押したときには、待たずにその場で共有メニューを開く（1 回押すだけで保存できる）。
 * 同じ写真・同じ編集・同じ設定でもう一度開いたときは、作り直さずに使う
 */
let exportReady = null;
let exportRun = Promise.resolve(); // 作っている途中の書き出し（閉じても止まらないので、次はこれが終わってから作る。メモリを取り合わないように）

function openExport({ batch }) {
  const opt = prefs.get('export', { format: 'image/jpeg', quality: 92, maxSide: 0 });
  if (opt.format === 'image/webp' && !canWebp) opt.format = 'image/jpeg';
  if (opt.space !== 'srgb' || COLOR_SPACE === 'srgb') opt.space = COLOR_SPACE;
  const toPhotos = savesToPhotos();
  const save = () => {
    prefs.set('export', opt);
    if (toPhotos) {
      refresh();
      prepareAhead();
    }
  };
  const status = h('p', { class: 'muted small', 'aria-live': 'polite' });
  // 書き出しの進み具合は、ダイアログの下ではなく画面の真ん中のポップアップ（丸い円と %）に出す
  const ring = progressRing('画像の書き出し進捗');
  const popText = h('span', {});
  // スマホは、開いたら画面をふさがずに裏で画像を作っておく（画質などを選んでいる間に）。
  // 「写真アプリに保存」を押したときにできていれば、その場で共有メニューを開く（1 回で保存）。
  // まだなら、押したあとに丸い円で進み具合を出し、できたら円の下の「写真アプリに保存」を押してもらう（iPhone は待つと共有メニューを開けないため）
  let quiet = true; // 裏で作っている（ポップアップは出さない）
  let waiting = false; // 押したが、まだできていない
  let pct = null;
  let hold = null; // 作っている間は画面を消さない（スマホ。消えると止まる）
  const eta = makeEta();
  const finish = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      hidden: true,
      onclick: () => {
        finish.hidden = true;
        waiting = false;
        quiet = true;
        idle();
        refresh();
        shareNow();
      },
    },
    '写真アプリに保存',
  );
  // popover にして、モーダルのダイアログよりも上（最前面）に出す
  const pop = h(
    'div',
    { class: 'prog-pop', popover: 'manual', hidden: true },
    h('div', { class: 'prog-card' }, ring.el, popText, ...(toPhotos ? [finish] : [])),
  );
  /** 進み具合を出す（p: 0〜100、null は準備中。text は円の下の説明。ダイアログの説明にも同じ文を出す） */
  const busy = (p, text) => {
    hold ||= holdScreen();
    if (quiet && toPhotos) {
      pct = p;
      status.textContent = `保存の用意をしています…${p == null ? '' : ` ${p}%`}`;
      return;
    }
    if (pop.hidden) {
      pop.hidden = false;
      try {
        pop.showPopover?.();
      } catch {
        /* 開いている */
      }
    }
    ring.set(p);
    if (text != null) {
      popText.textContent = text;
      status.textContent = text;
    }
  };
  const unhold = () => {
    hold?.();
    hold = null;
    eta.reset();
  };
  const idle = () => {
    unhold();
    if (pop.hidden) return;
    try {
      pop.hidePopover?.();
    } catch {
      /* 閉じている */
    }
    pop.hidden = true;
  };
  const name = h('input', {
    id: 'exp-name',
    maxlength: 80,
    value: batch ? '' : `${E.proj.name}_edit`,
    placeholder: batch ? '（元の名前 + _edit）' : '',
  });
  const q = slider({
    label: '画質',
    min: 50,
    max: 100,
    value: opt.quality,
    def: 92,
    unit: '%',
    onChange: (v) => {
      opt.quality = v;
      save();
    },
  });
  const qWrap = h('div', { hidden: opt.format === 'image/png' }, q.el);
  // ボタンは 1 つだけ。スマホは写真アプリへ（共有メニューの「画像を保存」）、パソコンはダウンロードまでする
  const SAVE_LABEL = toPhotos ? '写真アプリに保存' : 'ダウンロード';
  const go = iconize(
    h('button', { type: 'button', class: 'primary' }, SAVE_LABEL),
    toPhotos ? 'photo' : 'export',
    '保存',
  );
  /** 先に作った画像を見分ける印（写真・編集・設定。ファイル名は含めない） */
  const sig = () =>
    JSON.stringify([
      batch ? batch.map((p) => [p.id, p.updated]) : [E.id, E.state],
      opt.format,
      opt.quality,
      opt.maxSide,
      opt.space,
    ]);
  const fresh = () => exportReady?.sig === sig();
  const refresh = () => {
    if (toPhotos) go.disabled = waiting;
  };
  const dlg = h(
    'dialog',
    { class: 'dlg export', 'aria-labelledby': 'exp-h' },
    h('h2', { id: 'exp-h' }, batch ? `まとめて書き出し（${batch.length}枚）` : '書き出し'),
    h('div', { class: 'sub-head' }, h('b', {}, '形式')),
    chips(
      [
        ['image/jpeg', 'JPEG'],
        ['image/png', 'PNG（劣化なし）'],
        ...(canWebp ? [['image/webp', 'WebP（小さい）']] : []),
      ],
      opt.format,
      (v) => {
        opt.format = v;
        qWrap.hidden = v === 'image/png';
        save();
      },
      { label: '形式' },
    ).el,
    qWrap,
    h('div', { class: 'sub-head' }, h('b', {}, '大きさ（長い辺）')),
    chips(
      [
        [0, batch || !E.proj.w ? '元の大きさ' : `元の大きさ（${E.proj.w}×${E.proj.h}）`],
        [4096, '4096px'],
        [2048, '2048px'],
        [1080, '1080px（SNS）'],
      ],
      opt.maxSide,
      (v) => {
        opt.maxSide = v;
        save();
      },
      { label: '大きさ' },
    ).el,
    ...(COLOR_SPACE === 'display-p3'
      ? [
          h('div', { class: 'sub-head' }, h('b', {}, '色')),
          chips(
            [
              ['display-p3', 'Display P3（鮮やかなまま）'],
              ['srgb', 'sRGB（プリント店・古い機器向け）'],
            ],
            opt.space,
            (v) => {
              opt.space = v;
              save();
            },
            { label: '色' },
          ).el,
          h('p', { class: 'muted small' }, 'プリント店向けは sRGB'),
        ]
      : []),
    h('div', { class: 'field' }, h('label', { for: 'exp-name' }, 'ファイル名'), name),
    ...(toPhotos ? [h('p', { class: 'muted small' }, '「写真アプリに保存」→「画像を保存」')] : []),
    h('p', { class: 'ok-note' }, '✓ 位置情報などは書き出しに含まれません'),
    status,
    pop,
    h(
      'div',
      { class: 'dlg-actions' },
      iconize(
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, '閉じる'),
        'close',
      ),
      go,
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  const one = async () => {
    flushSave();
    const st = S.clone(E.state);
    busy(null, '書き出しています…');
    let full = null;
    if (
      useFull(
        { full: { width: E.proj.w || 0, height: E.proj.h || 0 }, W: E.W, H: E.H },
        opt.format,
        opt.maxSide,
      )
    ) {
      busy(
        null,
        E.rawLin
          ? 'RAW を元の大きさで現像しています…（しばらくかかります）'
          : '元の大きさの写真を読み込んでいます…',
      );
      try {
        full = await loadFull(E.proj, await db.getBlob(E.id), st, E.rawLin?.gain);
      } catch (e) {
        console.warn('元の大きさの写真を読み込めませんでした', e);
        full = null;
      }
    }
    const progress = (t) => {
      const p = Math.min(99, Math.max(0, Math.floor(t * 100)));
      const left = fmtEta(eta.update(t));
      busy(p, `画像を生成しています… 残り${100 - p}%${left ? `・${left}` : ''}`);
    };
    let r;
    const lowlightPre = E.pre && E.pre.key === preKey(st) ? E.pre.promise : null;
    try {
      r = await renderToBlob(
        {
          base: E.base,
          W: E.W,
          H: E.H,
          state: st,
          full,
          hqCanvas: hqReady() && !E.hq.saved ? E.hq.canvas : null,
          hqRes: hqResidual(),
          hqFaces: hqFaces(),
          hqWhole: hqWhole(),
          hqBokeh: hqBokeh(),
          origW: E.proj.w || E.W,
          origH: E.proj.h || E.H,
          lowlightPre,
        },
        {
          format: opt.format,
          quality: opt.quality / 100,
          maxSide: opt.maxSide,
          space: opt.space,
          onProgress: progress,
        },
      );
    } finally {
      full?.close?.();
    }
    idle();
    status.textContent = `✓ できました（${r.w}×${r.h}・${fmtBytes(r.blob.size)}）`;
    return { ...r, file: fileName(1, null) };
  };
  /** ファイル名（まとめてのときは i 枚目・写真 p） */
  const fileName = (i, p) =>
    `${safeName(batch ? (name.value.trim() ? `${name.value.trim()}_${i}` : `${p.name}_edit`) : name.value.trim() || `${E.proj.name}_edit`)}.${EXT[opt.format]}`;
  /** まとめて書き出す。1枚できるごとに onFile(blob, ファイル名) */
  const many = async (onFile) => {
    let i = 0;
    // まとめて書き出すときも、全体の進み具合をバーに出す（暗所補正・ブレ補正のある写真は 1 枚に数分かかる）
    const step = (t) => {
      busy(Math.min(99, Math.floor((100 * (i - 1 + t)) / batch.length)));
    };
    for (const p of batch) {
      busy(null, `書き出しています… ${++i}/${batch.length}`);
      step(0);
      const blob = await db.getBlob(p.id);
      const prep = await prepare(p, blob, undefined, { keepFull: true });
      if (portraitActive(S.validateState(p.state).portrait))
        await ensureSkinSeg(
          ctx2d(toCanvas(prep.base, prep.W, prep.H), { willReadFrequently: true }).getImageData(
            0,
            0,
            prep.W,
            prep.H,
          ),
        ); // 美肌の肌を AI で見分ける
      if (
        !prep.full &&
        prep.lin &&
        useFull(
          { full: { width: p.w, height: p.h }, W: prep.W, H: prep.H },
          opt.format,
          opt.maxSide,
        )
      ) {
        busy(null, `RAW を元の大きさで現像しています… ${i}/${batch.length}`);
        try {
          prep.full = await loadFull(p, blob, S.validateState(p.state), prep.lin.gain);
        } catch {
          prep.full = null;
        }
      }
      let r;
      try {
        r = await renderToBlob(
          {
            base: prep.base,
            W: prep.W,
            H: prep.H,
            state: p.state,
            full: prep.full,
            origW: p.w,
            origH: p.h,
          },
          {
            format: opt.format,
            quality: opt.quality / 100,
            maxSide: opt.maxSide,
            space: opt.space,
            onProgress: step,
          },
        );
      } finally {
        prep.base.close?.();
        if (prep.full !== prep.base) prep.full?.close?.();
      }
      await onFile(r.blob, fileName(i, p), i, p);
    }
    idle();
    status.textContent = `✓ ${batch.length}枚を書き出しました`;
  };
  const downloadAll = async () => {
    if (!batch) {
      const r = await one();
      download(r.blob, r.file);
      toast('ダウンロードしました');
    } else
      await many(async (blob, file) => {
        download(blob, file);
        await new Promise((res) => setTimeout(res, 400));
      });
  };
  /** 写真アプリ用の画像を先に作る（設定が変わったら作り直す） */
  const prepareAhead = () => {
    if (fresh()) return;
    exportRun = exportRun
      .then(async () => {
        for (;;) {
          if (!dlg.isConnected) {
            unhold();
            return;
          }
          const key = sig();
          if (exportReady?.sig === key) break;
          pct = null;
          const items = [];
          if (batch)
            await many((blob, f, i, p) => {
              items.push({ blob, i, p });
            });
          else {
            flushSave();
            const r = await one();
            items.push({ blob: r.blob, i: 1, p: null });
          }
          exportReady = { sig: key, items };
        }
        if (!dlg.isConnected) {
          unhold();
          return;
        }
        status.textContent = batch ? `✓ ${batch.length}枚の用意ができました` : '✓ 用意ができました';
        if (waiting) {
          quiet = false;
          busy(100, 'できました。押すと写真アプリに保存します');
          finish.hidden = false;
          finish.focus();
        } else idle();
      })
      .catch((e) => {
        console.warn('書き出しの用意', e);
        idle();
        waiting = false;
        quiet = true;
        refresh();
        if (dlg.isConnected)
          status.textContent = '書き出せませんでした。大きさを小さくしてお試しください。';
      });
  };
  /** 写真アプリに渡す。押してすぐ（待たずに）共有メニューを開く */
  const shareNow = () => {
    if (!fresh()) {
      waiting = true;
      quiet = false;
      refresh();
      busy(pct, batch ? '書き出しています…' : '画像を生成しています…');
      prepareAhead();
      return;
    }
    const files = exportReady.items.map(
      ({ blob, i, p }) => new File([blob], fileName(i, p), { type: opt.format }),
    );
    if (!navigator.canShare({ files })) {
      for (const f of files) download(f, f.name);
      toast('写真アプリに渡せないので、ファイルに保存しました');
      return;
    }
    navigator.share({ files }).then(
      () => {
        status.textContent = '✓ 写真アプリに渡しました';
      },
      (e) => {
        if (e?.name === 'NotAllowedError')
          status.textContent = 'もう一度「写真アプリに保存」を押してください。';
        else if (e?.name !== 'AbortError') status.textContent = '写真アプリに保存できませんでした';
      },
    );
  };
  go.addEventListener('click', async () => {
    if (toPhotos) {
      shareNow();
      return;
    }
    go.disabled = true;
    try {
      await downloadAll();
    } catch {
      idle();
      status.textContent = '書き出せませんでした。大きさを小さくしてお試しください。';
    } finally {
      go.disabled = false;
    }
  });
  document.body.append(dlg);
  dlg.showModal();
  if (toPhotos) {
    refresh();
    prepareAhead();
  }
}

// ───────────────────────── グリッド（複数の写真を1枚に） ─────────────────────────
let GR = null;
async function showGrid(projects) {
  closeEditor();
  prefs.set('editing', null);
  const ps = projects.slice(0, MAX_GRID);
  if (ps.length < 2) {
    toast('グリッドには2枚以上の写真を選んでください');
    return;
  }
  render(
    app,
    h(
      'div',
      { class: 'loading' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      `グリッドを準備しています…（${ps.length}枚）`,
    ),
  );
  const imgs = {};
  try {
    for (const p of ps) {
      const prep = await prepare(p, await db.getBlob(p.id));
      imgs[p.id] = renderToCanvas(
        { base: prep.base, W: prep.W, H: prep.H, state: p.state },
        { maxSide: 1400 },
      ); // 各写真の編集を当てたもの
      prep.base.close?.();
    }
  } catch {
    toast('写真を準備できませんでした');
    showLibrary();
    return;
  }
  GR = {
    ps,
    imgs,
    grid: { ...defaultGrid(ps.map((p) => p.id)), ...prefs.get('gridStyle', {}) },
    sel: -1,
    swap: false,
    tab: 'layout',
  };
  if (!LAYOUTS[ps.length].some((l) => l.id === GR.grid.layout))
    GR.grid.layout = LAYOUTS[ps.length][0].id;
  buildGrid();
}
const gridImages = () => GR.grid.cells.map((c) => GR.imgs[c.id]);

function buildGrid() {
  document.title = 'グリッド — てもとフォト';
  GR.view = h('canvas', {
    class: 'view grid-view',
    role: 'img',
    'aria-label': `${GR.ps.length}枚の写真のグリッド`,
  });
  GR.stage = h('div', { class: 'stage', 'data-tool': 'grid' }, GR.view);
  GR.panel = h('div', { class: 'panel', role: 'tabpanel', id: 'grid-panel' });
  const TABS = [
    ['layout', 'grid', 'レイアウト'],
    ['style', 'margin', '余白・色'],
    ['photo', 'photo', '写真'],
  ];
  GR.tabs = h(
    'nav',
    {
      class: 'tabs rail',
      role: 'tablist',
      'aria-label': 'グリッドの設定',
      'aria-orientation': 'vertical',
    },
    TABS.map(([k, icon, label]) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `gtab-${k}`,
          'aria-controls': 'grid-panel',
          'aria-selected': String(GR.tab === k),
          tabindex: GR.tab === k ? '0' : '-1',
          onclick: () => {
            GR.tab = k;
            for (const b of GR.tabs.children) {
              const on = b.id === `gtab-${k}`;
              b.setAttribute('aria-selected', String(on));
              b.tabIndex = on ? 0 : -1;
            }
            gridPanel();
          },
        },
        h('span', { class: 'tab-icon', 'aria-hidden': 'true' }, uiIcon(icon)),
        h('span', { class: 'tab-label' }, label),
      ),
    ),
  );
  render(
    app,
    h(
      'div',
      { class: 'editor grid-editor' },
      h(
        'header',
        { class: 'ed-head' },
        h(
          'button',
          {
            type: 'button',
            class: 'back',
            'aria-label': '‹ 写真',
            title: '写真の一覧に戻る',
            onclick: () => {
              GR = null;
              showLibrary();
            },
          },
          uiIcon('back'),
        ),
        h('span', { class: 'ed-title' }, `グリッド（${GR.ps.length}枚）`),
        h(
          'div',
          { class: 'ed-tools' },
          h(
            'button',
            { type: 'button', class: 'primary export', onclick: openGridExport },
            uiIcon('export'),
            h('span', { class: 'export-label' }, '書き出し'),
          ),
        ),
      ),
      GR.tabs,
      h('aside', { class: 'side' }, GR.panel),
      GR.stage,
    ),
  );
  gridPointer(GR.stage);
  gridPanel();
  drawGridView();
  addEventListener('resize', drawGridView);
}

function drawGridView() {
  if (!GR?.view?.isConnected) {
    removeEventListener('resize', drawGridView);
    return;
  }
  const st = GR.stage.getBoundingClientRect();
  const dpr = Math.min(2, devicePixelRatio || 1);
  const base = gridSize(GR.grid.aspect, 1000);
  const fit = Math.min(((st.width - 24) * dpr) / base.w, ((st.height - 24) * dpr) / base.h, 2);
  const W = Math.max(1, Math.round(base.w * fit));
  const H = Math.max(1, Math.round(base.h * fit));
  if (GR.view.width !== W || GR.view.height !== H) {
    GR.view.width = W;
    GR.view.height = H;
  }
  GR.rects = drawGrid(ctx2d(GR.view), W, H, GR.grid, gridImages(), {
    selected: GR.sel,
    handles: true,
    active: GR.line,
  });
  GR.view.style.width = `${W / dpr}px`;
  GR.view.style.height = `${H / dpr}px`;
}
function saveGridStyle() {
  const { aspect, gap, margin, radius, bg } = GR.grid;
  prefs.set('gridStyle', { aspect, gap, margin, radius, bg });
}

function gridPanel() {
  const G = GR.grid;
  const n = G.cells.length;
  let body;
  if (GR.tab === 'layout') {
    const thumbs = h(
      'div',
      { class: 'grid-layouts', role: 'group', 'aria-label': 'レイアウト' },
      LAYOUTS[n].map((l) => {
        const c = h('canvas', { width: 64, height: 64, 'aria-hidden': 'true' });
        const ctx = ctx2d(c);
        ctx.fillStyle = isDark() ? '#232326' : '#efeff1';
        ctx.fillRect(0, 0, 64, 64);
        ctx.fillStyle = isDark() ? '#8b8b92' : '#9a9aa1';
        for (const r of cellRects(l, 64, 64, { gap: 6, margin: 6 }))
          ctx.fillRect(r.x, r.y, r.w, r.h);
        return h(
          'button',
          {
            type: 'button',
            class: 'grid-layout',
            'aria-pressed': String(G.layout === l.id),
            onclick: () => {
              G.layout = l.id;
              G.lines = {};
              gridPanel();
              drawGridView();
            },
          },
          c,
          h('span', {}, l.name),
        );
      }),
    );
    // タブの名前どおり、レイアウトの見本をいちばん上に（狭い画面で、前は比率の札の下で見本が半分隠れていた）
    body = [
      h('div', { class: 'sub-head' }, h('b', {}, 'レイアウト')),
      thumbs,
      hint('線をドラッグで大きさを変更'),
      Object.keys(G.lines || {}).length
        ? iconize(
            btn(
              '線の位置を元に戻す',
              () => {
                G.lines = {};
                gridPanel();
                drawGridView();
              },
              'ghost small',
            ),
            'reset',
            '線を戻す',
          )
        : null,
      h('div', { class: 'sub-head' }, h('b', {}, '比率')),
      chips(
        Object.keys(GRID_ASPECTS).map((k) => [k, k]),
        G.aspect,
        (v) => {
          G.aspect = v;
          saveGridStyle();
          drawGridView();
        },
        { label: '比率' },
      ).el,
    ];
  } else if (GR.tab === 'style') {
    const upd =
      (k, f = (v) => v) =>
      (v) => {
        G[k] = f(v);
        saveGridStyle();
        drawGridView();
      };
    body = [
      slider({
        label: '写真のすき間',
        min: 0,
        max: 10,
        step: 0.5,
        value: G.gap,
        def: 2,
        onInput: upd('gap'),
      }).el,
      slider({
        label: '外側の余白',
        min: 0,
        max: 10,
        step: 0.5,
        value: G.margin,
        def: 2,
        onInput: upd('margin'),
      }).el,
      slider({
        label: '角の丸み',
        min: 0,
        max: 100,
        value: G.radius,
        def: 0,
        onInput: upd('radius'),
      }).el,
      colorPicker({ label: '背景の色', value: G.bg, onPick: upd('bg') }).el,
    ];
  } else {
    const i = GR.sel;
    const cell = G.cells[i];
    body = cell
      ? [
          hint(GR.swap ? '入れ替える相手の写真をタップしてください。' : 'ドラッグで位置を調整'),
          slider({
            label: '拡大',
            min: 100,
            max: 400,
            value: Math.round(cell.zoom * 100),
            def: 100,
            unit: '%',
            onInput: (v) => {
              cell.zoom = v / 100;
              drawGridView();
            },
          }).el,
          row(
            iconize(
              btn(
                GR.swap ? '入れ替えをやめる' : '⇄ ほかの写真と入れ替え',
                () => {
                  GR.swap = !GR.swap;
                  gridPanel();
                },
                GR.swap ? 'active' : '',
              ),
              GR.swap ? 'close' : 'swap',
              GR.swap ? 'やめる' : '入れ替え',
            ),
            iconize(
              btn(
                '位置と拡大をリセット',
                () => {
                  Object.assign(cell, { zoom: 1, ox: 0, oy: 0 });
                  gridPanel();
                  drawGridView();
                },
                'ghost small',
              ),
              'reset',
              'リセット',
            ),
          ),
        ]
      : [hint('写真をタップして選択')];
  }
  GR.panel.setAttribute('aria-labelledby', `gtab-${GR.tab}`);
  render(GR.panel, h('div', { class: 'panel-inner' }, body));
}

function gridPointer(stage) {
  const pts = new Map();
  let drag = null;
  let pinch = null;
  let line = null;
  const pos = (e) => {
    const r = GR.view.getBoundingClientRect();
    return [
      ((e.clientX - r.left) / r.width) * GR.view.width,
      ((e.clientY - r.top) / r.height) * GR.view.height,
    ];
  };
  const layout = () => layoutById(GR.grid.cells.length, GR.grid.layout);
  // 線の近く（指で押しやすいよう、画面上で 14px 以内）なら線をつかむ
  const lineAt = (e) => {
    const r = GR.view.getBoundingClientRect();
    return hitDivider(layout(), GR.rects, ...pos(e), 14 * (GR.view.width / r.width));
  };
  const overflow = (i) => {
    const img = gridImages()[i];
    const rc = GR.rects[i];
    const c = GR.grid.cells[i];
    const sc = Math.max(rc.w / img.width, rc.h / img.height) * c.zoom;
    return [(img.width * sc - rc.w) / 2, (img.height * sc - rc.h) / 2];
  };
  stage.addEventListener('pointerdown', (e) => {
    if (!GR) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    stage.setPointerCapture(e.pointerId);
    if (line) return; // 線を動かしている間は、ほかの指は使わない
    if (pts.size === 2 && GR.sel >= 0) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: GR.grid.cells[GR.sel].zoom };
      drag = null;
      return;
    }
    const d = pts.size === 1 && lineAt(e);
    if (d) {
      const G = GR.grid;
      G.lines ||= {};
      const e0 = cellEdges(layout(), G.lines)[d.after[0]][d.axis === 'v' ? 0 : 1];
      line = {
        d,
        id: e.pointerId,
        start: pos(e),
        v0: e0,
        range: dividerRange(layout(), G.lines, d),
      };
      GR.line = d.id;
      drawGridView();
      return;
    }
    const i = hitCell(GR.rects, ...pos(e));
    if (i < 0) {
      GR.sel = -1;
      GR.swap = false;
      gridPanel();
      drawGridView();
      return;
    }
    if (GR.swap && GR.sel >= 0 && i !== GR.sel) {
      const c = GR.grid.cells;
      [c[GR.sel], c[i]] = [c[i], c[GR.sel]];
      GR.sel = i;
      GR.swap = false;
      gridPanel();
      drawGridView();
      toast('入れ替えました');
      return;
    }
    if (GR.sel !== i) {
      GR.sel = i;
      if (GR.tab !== 'photo') {
        GR.tab = 'photo';
        for (const b of GR.tabs.children) {
          const on = b.id === 'gtab-photo';
          b.setAttribute('aria-selected', String(on));
          b.tabIndex = on ? 0 : -1;
        }
      }
      gridPanel();
      drawGridView();
    }
    const c = GR.grid.cells[i];
    drag = { i, start: pos(e), ox: c.ox, oy: c.oy, ov: overflow(i) };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!GR) return;
    if (!pts.size && e.pointerType === 'mouse') {
      const d = lineAt(e);
      stage.style.cursor = d ? (d.axis === 'v' ? 'col-resize' : 'row-resize') : '';
    }
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (line) {
      if (e.pointerId !== line.id) return;
      const p = pos(e);
      const m = gridMetrics(GR.view.width, GR.view.height, GR.grid);
      const v =
        line.d.axis === 'v'
          ? line.v0 + (p[0] - line.start[0]) / m.iw
          : line.v0 + (p[1] - line.start[1]) / m.ih;
      GR.grid.lines[line.d.id] = Math.max(line.range[0], Math.min(line.range[1], v));
      drawGridView();
      return;
    }
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      GR.grid.cells[GR.sel].zoom = Math.min(
        4,
        Math.max(1, (pinch.z * Math.hypot(a[0] - b[0], a[1] - b[1])) / pinch.d),
      );
      drawGridView();
      return;
    }
    if (!drag) return;
    const p = pos(e);
    const c = GR.grid.cells[drag.i];
    if (drag.ov[0] > 0.5)
      c.ox = Math.max(-1, Math.min(1, drag.ox - (p[0] - drag.start[0]) / drag.ov[0]));
    if (drag.ov[1] > 0.5)
      c.oy = Math.max(-1, Math.min(1, drag.oy - (p[1] - drag.start[1]) / drag.ov[1]));
    drawGridView();
  });
  const end = (e) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (line && e.pointerId === line.id) {
      line = null;
      if (GR) {
        GR.line = null;
        drawGridView();
        if (GR.tab === 'layout') gridPanel();
      }
    }
    if (!pts.size) {
      drag = null;
      if (GR?.tab === 'photo') gridPanel();
    }
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!GR || GR.sel < 0) return;
      e.preventDefault();
      const c = GR.grid.cells[GR.sel];
      c.zoom = Math.min(4, Math.max(1, c.zoom * Math.exp(-e.deltaY * 0.002)));
      drawGridView();
    },
    { passive: false },
  );
}

/** 書き出し用に、元の画質で描く（各写真は、そのマスに必要な大きさで描き直す） */
async function renderGridFull(longSide) {
  let { w, h: hh } = gridSize(GR.grid.aspect, longSide);
  const k = Math.min(1, Math.sqrt((MAX_PIXELS * 0.99) / (w * hh)));
  w = Math.round(w * k);
  hh = Math.round(hh * k);
  const n = GR.grid.cells.length;
  const rects = cellRects(layoutById(n, GR.grid.layout), w, hh, GR.grid);
  const images = [];
  for (let i = 0; i < n; i++) {
    const c = GR.grid.cells[i];
    const p = GR.ps.find((q) => q.id === c.id);
    const need = Math.min(4096, Math.ceil(Math.max(rects[i].w, rects[i].h) * c.zoom * 1.6));
    const prep = await prepare(p, await db.getBlob(p.id));
    images.push(
      renderToCanvas({ base: prep.base, W: prep.W, H: prep.H, state: p.state }, { maxSide: need }),
    );
    prep.base.close?.();
  }
  const out = document.createElement('canvas');
  out.width = w;
  out.height = hh;
  drawGrid(ctx2d(out), w, hh, GR.grid, images);
  return out;
}

function openGridExport() {
  const opt = prefs.get('gridExport', { format: 'image/jpeg', size: 2048 });
  const status = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const name = h('input', {
    id: 'grid-name',
    maxlength: 80,
    value: `grid_${new Date().toISOString().slice(0, 10)}`,
  });
  const busy = (on) => {
    for (const b of dlg.querySelectorAll('.dlg-actions button')) b.disabled = on;
  };
  // 同じ設定でもう一度作るとき（書き出した後に一覧へ保存など）は、前の結果を使う
  let last = null;
  const gridKey = () => JSON.stringify([GR.grid, opt.size, opt.format]);
  const make = async () => {
    const key = gridKey();
    if (last?.key === key) return last.r;
    busy(true);
    status.textContent = '作っています…';
    try {
      const c = await renderGridFull(opt.size);
      const r = await canvasToBlob(c, opt.format, 0.92);
      status.textContent = `${r.w}×${r.h}・${fmtBytes(r.blob.size)}`;
      last = { key, r };
      return r;
    } finally {
      busy(false);
    }
  };
  const fileName = () => `${safeName(name.value.trim() || 'grid')}.${EXT[opt.format]}`;
  const toPhotos = savesToPhotos();
  // スマホは開いたらすぐ（設定を変えたらまた）作っておき、押したときに待たずに渡せるようにする
  let making = Promise.resolve();
  const ahead = () => {
    if (toPhotos)
      making = making
        .then(() => (dlg.isConnected ? make() : null))
        .catch(() => {
          status.textContent = '書き出せませんでした。大きさを小さくしてお試しください。';
        });
  };
  const dlg = h(
    'dialog',
    { class: 'dlg export', 'aria-labelledby': 'gexp-h' },
    h('h2', { id: 'gexp-h' }, 'グリッドを書き出し'),
    h('div', { class: 'sub-head' }, h('b', {}, '形式')),
    chips(
      [
        ['image/jpeg', 'JPEG'],
        ['image/png', 'PNG（劣化なし）'],
        ...(canWebp ? [['image/webp', 'WebP（小さい）']] : []),
      ],
      opt.format,
      (v) => {
        opt.format = v;
        prefs.set('gridExport', opt);
        ahead();
      },
      { label: '形式' },
    ).el,
    h('div', { class: 'sub-head' }, h('b', {}, '大きさ（長い辺）')),
    chips(
      [
        [1080, '1080px（SNS）'],
        [2048, '2048px'],
        [4096, '4096px'],
      ],
      opt.size,
      (v) => {
        opt.size = v;
        prefs.set('gridExport', opt);
        ahead();
      },
      { label: '大きさ' },
    ).el,
    h('div', { class: 'field' }, h('label', { for: 'grid-name' }, 'ファイル名'), name),
    h('p', { class: 'ok-note' }, '✓ 位置情報などは書き出しに含まれません'),
    status,
    h(
      'div',
      { class: 'dlg-actions' },
      iconize(
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, '閉じる'),
        'close',
      ),
      iconize(
        h(
          'button',
          {
            type: 'button',
            onclick: async () => {
              try {
                const r = await make();
                const id = uid();
                const bmp = await createImageBitmap(r.blob);
                await db.addProject(
                  {
                    id,
                    name: name.value.trim().slice(0, 80) || 'グリッド',
                    fileName: fileName(),
                    created: Date.now(),
                    updated: Date.now(),
                    w: r.w,
                    h: r.h,
                    size: r.blob.size,
                    type: opt.format,
                    exif: null,
                    state: S.defaultState(),
                    thumb: await thumbBlob(bmp),
                    thumbV: THUMB_V,
                  },
                  r.blob,
                );
                bmp.close?.();
                status.textContent = '写真一覧に保存しました。';
                toast('写真一覧に保存しました');
              } catch (e) {
                status.textContent = db.isFull(e)
                  ? '端末の空きが足りないので、保存できませんでした'
                  : '保存できませんでした';
              }
            },
          },
          '写真一覧に保存',
        ),
        'grid',
        '一覧へ',
      ),
      iconize(
        h(
          'button',
          {
            type: 'button',
            class: 'primary',
            onclick: async () => {
              // スマホは写真アプリへ（共有メニュー）、パソコンはダウンロード。スマホは先に作っておいた画像を、待たずにその場で渡す（iPhone は待つと開けない）
              const share = (r) => {
                const f = new File([r.blob], fileName(), { type: opt.format });
                if (!navigator.canShare({ files: [f] })) return false;
                navigator.share({ files: [f] }).catch((e) => {
                  if (e?.name !== 'AbortError')
                    status.textContent =
                      e?.name === 'NotAllowedError'
                        ? '用意ができました。もう一度押してください。'
                        : '写真アプリに保存できませんでした';
                });
                return true;
              };
              if (toPhotos && last?.key === gridKey() && share(last.r)) return;
              try {
                const r = await make();
                if (!(toPhotos && share(r))) {
                  download(r.blob, fileName());
                  toast('ダウンロードしました');
                }
              } catch {
                status.textContent = '書き出せませんでした。大きさを小さくしてお試しください。';
              }
            },
          },
          toPhotos ? '写真アプリに保存' : 'ダウンロード',
        ),
        toPhotos ? 'photo' : 'export',
        '保存',
      ),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  ahead();
}

// ───────────────────────── はじまり ─────────────────────────
document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])].filter(isImage);
  if (files.length && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) {
    e.preventDefault();
    importFiles(files);
  }
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  if (e.dataTransfer?.files?.length && !e.target.closest?.('#drop')) {
    e.preventDefault();
    importFiles(e.dataTransfer.files);
  }
});
// ふつうに閉じた・読み込み直した（pagehide が来た）ときは、次に開いたとき写真一覧から。ページが落ちたとき（iPhone でメモリが足りないときなど）は pagehide が来ないので、編集していた写真に戻る
addEventListener('pagehide', () => {
  flushSave();
  prefs.set('editing', null);
  prefs.set('heavy', null);
}); // 自分で閉じたのは、落ちたのではない
addEventListener('pageshow', (e) => {
  if (e.persisted && E) prefs.set('editing', E.id);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});
// ホーム画面のアプリとして「ファイルを開く」から起動されたとき
if ('launchQueue' in window)
  window.launchQueue.setConsumer(async (p) => {
    const files = await Promise.all((p.files || []).map((f) => f.getFile()));
    if (files.length) importFiles(files);
  });
// Service Worker の登録と、新しい版の確認（アプリに戻ってきたときも）。更新で読み込み直す前に、編集を保存する
initUpdate(VERSION, {
  flush: () => {
    flushSave();
    if (E) prefs.set('resume', E.id);
  },
}); // 更新で読み込み直したときも、編集していた写真に戻る
applyTheme();
// 編集中にページが落ちて読み込み直された（iPhone でメモリが足りなくなったとき）・アプリの更新で読み込み直した: 写真一覧ではなく、編集していた写真を開き直す。
// 編集の値はいつも自動で保存しているので、続きから。開き直してすぐまた落ちたとき（1 分以内）は、くり返さないように写真一覧にする
{
  const id = prefs.get('resume', null) || prefs.get('editing', null);
  const last = prefs.get('resumedAt', 0);
  prefs.set('resume', null);
  if (id && !(Date.now() - last < 60_000)) {
    prefs.set('resumedAt', Date.now());
    openEditor(id);
  } else showLibrary();
}
// テスト・デバッグ用（中身の確認だけ。外部には何も送らない）
window.__temoto = {
  get state() {
    return E && S.clone(E.state);
  },
  get editor() {
    return E;
  },
  get grid() {
    return GR;
  },
};
