// 静的セキュリティチェック: node scripts/security-check.mjs
// - 危険なAPI（innerHTML への代入、eval、new Function、document.write、insertAdjacentHTML）を禁止
// - HTML のインラインスクリプト・インラインイベントハンドラを禁止
// - すべての HTML に CSP（script-src 'self'、object-src 'none'）があること
// - target="_blank" には rel="noopener" を必須
// - 外部スクリプトの読み込みを禁止
// - CSP で外部への通信を禁止していること（connect-src 'none'。写真を端末の外に出さない）
// - アプリの JavaScript に外部の URL を書かない（Worker の中には画面の CSP が効かないため。sw.js でも外への通信は止める）
// - vendor/（そのまま入れた外部のライブラリ。WebAssembly のつなぎで new Function を使う）は上の規則の対象外にし、
//   代わりに「外部の URL を含まない」「決めたファイルだけ」を確かめる（Worker の中で、同じサイトのファイルだけを読む）
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set([
  'node_modules',
  '.git',
  'test-results',
  'playwright-report',
  'tests',
  'scripts',
  '_site',
  'playwright.config.js',
  'vendor',
]);
const VENDOR = {
  'vendor/libraw': ['index.js', 'worker.js', 'libraw.js', 'libraw.wasm', 'LICENSE.txt'],
  // 人物の肌を見分ける AI（MediaPipe。モデルも同梱し、Worker の中で同じサイトのファイルだけを読む）
  'vendor/mediapipe': [
    'seg-worker.js',
    'vision_bundle.js',
    'selfie_multiclass_256x256.tflite',
    'face_landmarker.task',
    'LICENSE.txt',
    'wasm',
  ],
  'vendor/mediapipe/wasm': ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'],
  // 被写体ブレの補正の AI を動かす ONNX Runtime Web と、そのモデル（Worker の中で同じサイトのファイルだけを読む）
  'vendor/ort': [
    'ort.webgpu.min.mjs',
    'ort-wasm-simd-threaded.asyncify.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
    'LICENSE.txt',
  ],
  'vendor/deblur': ['nafnet-gopro-w32.onnx', 'LICENSE.txt'],
  // 顔専用 AI のモデル（GFPGAN v1.4。170MB を 2 つに分けた。Worker の中で同じサイトのファイルだけを読む）
  'vendor/faceai': ['gfpgan-v1.4-int8.onnx', 'LICENSE.txt'],
  // 全体 AI のモデル（Real-ESRGAN realesr-general-x4v3、5MB。Worker の中で同じサイトのファイルだけを読む）
  'vendor/wholeai': ['realesr-general-x4v3.onnx', 'LICENSE.txt'],
  // 顔の見分けの AI（SFace。本人の写真の、何人も写った写真から本人の顔を選ぶ。Worker の中で同じサイトのファイルだけを読む）
  'vendor/facerec': ['sface-int8.onnx', 'LICENSE.txt'],
};
// vendor/ のスクリプトに書かれていてよい URL（警告の文に出てくる説明のページ。読み込みはしない）
const DOC_URLS = [/https:\/\/web\.dev\/cross-origin-isolation-guide\/?/g];
// アプリの JavaScript に書かれていてよい URL（SVG・XML の名前空間。通信には使わない）
const NS_URLS = /http:\/\/www\.w3\.org\/[\w./-]*/g;
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    if (SKIP.has(n)) continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|mjs|html)$/.test(n)) files.push(p);
  }
})(root);

const problems = [];
const JS_RULES = [
  [/\.innerHTML\s*=(?!=)/, 'innerHTML への代入（h()/textContent を使う）'],
  [/\.outerHTML\s*=(?!=)/, 'outerHTML への代入'],
  [/insertAdjacentHTML\s*\(/, 'insertAdjacentHTML'],
  [/\beval\s*\(/, 'eval'],
  [/new\s+Function\s*\(/, 'new Function'],
  [/document\.write\s*\(/, 'document.write'],
  [/setTimeout\s*\(\s*['"`]/, '文字列を渡す setTimeout'],
  [/setInterval\s*\(\s*['"`]/, '文字列を渡す setInterval'],
  [/localStorage\.setItem\([^)]*(password|token|secret)/i, '秘密情報を localStorage に保存'],
];
for (const f of files) {
  const rel = relative(root, f);
  const src = readFileSync(f, 'utf8');
  if (f.endsWith('.html')) {
    if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(src)) problems.push(`${rel}: インラインスクリプト`);
    if (/\son[a-z]+\s*=\s*["']/i.test(src)) problems.push(`${rel}: インラインイベントハンドラ`);
    const csp = src.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    if (!csp) problems.push(`${rel}: CSP がない`);
    else {
      if (!/script-src 'self'(;|$)/.test(csp[1]))
        problems.push(`${rel}: script-src が 'self' のみになっていない`);
      if (!/object-src 'none'/.test(csp[1])) problems.push(`${rel}: object-src 'none' がない`);
      if (/unsafe-(inline|eval)/.test(csp[1])) problems.push(`${rel}: CSP に unsafe-* がある`);
      if (!/connect-src 'none'/.test(csp[1]))
        problems.push(`${rel}: connect-src 'none' がない（外部へ通信できてしまう）`);
    }
    for (const m of src.matchAll(/<script[^>]+src="([^"]+)"/g))
      if (/^(https?:)?\/\//.test(m[1])) problems.push(`${rel}: 外部スクリプト ${m[1]}`);
    for (const m of src.matchAll(/<a\s[^>]*target="_blank"[^>]*>/g))
      if (!/rel="[^"]*noopener/.test(m[0]))
        problems.push(`${rel}: target=_blank に rel=noopener がない`);
  } else {
    src.split('\n').forEach((line, i) => {
      for (const [re, msg] of JS_RULES) if (re.test(line)) problems.push(`${rel}:${i + 1}: ${msg}`);
      if (/target:\s*'_blank'/.test(line) && !/rel:\s*'[^']*noopener/.test(line))
        problems.push(`${rel}:${i + 1}: target=_blank に rel=noopener がない`);
    });
    if (/import\s[^;]*from\s+['"]https?:/.test(src))
      problems.push(`${rel}: 外部モジュールの import`);
    // 写真を処理する Worker の中には、画面の CSP（connect-src 'none'）が効かない。外のサイトの URL を書かない
    src
      .replace(NS_URLS, '')
      .split('\n')
      .forEach((line, i) => {
        if (/https?:\/\//i.test(line))
          problems.push(`${rel}:${i + 1}: 外部の URL（Worker の中では CSP で止まらない）`);
      });
  }
}

for (const [dir, allowed] of Object.entries(VENDOR)) {
  const names = readdirSync(join(root, dir));
  for (const n of names)
    if (!allowed.includes(n)) problems.push(`${dir}/${n}: 決めたファイル以外がある`);
  for (const n of names.filter((x) => /\.m?js$/.test(x))) {
    const src = DOC_URLS.reduce(
      (t, re) => t.replace(re, ''),
      readFileSync(join(root, dir, n), 'utf8'),
    );
    if (/https?:\/\//.test(src)) problems.push(`${dir}/${n}: 外部の URL がある`);
    if (/import\s*\(\s*['"`]https?:/.test(src) || /importScripts\s*\(\s*['"`]https?:/.test(src))
      problems.push(`${dir}/${n}: 外部のスクリプトを読み込む`);
  }
}

if (problems.length) {
  console.error(
    `✗ セキュリティチェック: ${problems.length} 件の問題\n${problems.map((p) => `  - ${p}`).join('\n')}`,
  );
  process.exit(1);
}
console.log(`✓ セキュリティチェック: ${files.length} ファイル、問題なし`);
