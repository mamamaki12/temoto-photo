// 被写体ブレの補正（deblur.js）の仕組みのテスト。AI の代わりに、決まった直し方をする関数を使う。
// 仕上がりの良し悪しは、ここでは決めない（実際の写真を 100% で見て確かめる。docs/deblur-handoff.md）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deblurSize,
  deblurResidual,
  deblurResidual2,
  deconvResidual,
  addDeconv,
  applyResidual,
  gateMap,
  subjectWeight,
  weightResidual,
  TILE,
} from '../../deblur.js';
import { addGrain } from '../../restoration-lowlight.js';

/** 縮めた絵（RGB を並べたもの）。fn(x, y) は 0〜1 の明るさ */
function small(w, h, fn) {
  const d = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = fn(x, y);
      d[(y * w + x) * 3] = v;
      d[(y * w + x) * 3 + 1] = v * 0.8;
      d[(y * w + x) * 3 + 2] = v * 0.6;
    }
  return { width: w, height: h, data: d };
}
// 縦縞（輪郭のある所）と、平らな所
const stripes = (x) => (Math.floor(x / 8) % 2 ? 0.7 : 0.3);
const P = TILE * TILE;

test('deblur: AI に通す大きさは、元の写真の大きさで決まる（長い辺 1600 まで元のまま、3200 以上は半分）', () => {
  assert.deepEqual(deblurSize(1200, 800), { width: 1200, height: 800 });
  assert.deepEqual(deblurSize(5184, 3456), { width: 2592, height: 1728 });
  const m = deblurSize(2400, 1600);
  assert.equal(m.width, 1600);
  assert.equal(m.height, 1067);
  const big = deblurSize(8000, 6000);
  assert.ok(big.width * big.height <= 4_500_000);
});

test('deblur: AI が全体の明るさ・色を少し変えても、それは足さない（輪郭の直しだけ）', async () => {
  const img = small(300, 300, (x, y) => stripes(x + y));
  const res = await deblurResidual(img, async (input) => Float32Array.from(input, (v) => v * 0.97));
  let sum = 0;
  for (const v of res.data) sum += v;
  assert.ok(Math.abs(sum / res.data.length) < 0.0005, `平均 ${sum / res.data.length}`);
});

test('deblur: AI が何も変えなければ、差分は 0', async () => {
  const img = small(300, 280, stripes);
  const res = await deblurResidual(img, async (input) => Float32Array.from(input));
  assert.equal(res.width, 300);
  assert.equal(res.height, 280);
  assert.ok(res.data.every((v) => v === 0));
});

test('deblur: AI が色だけを変えた分（AI の癖の色のむら）は足さない。明るさの直しを R・G・B に同じだけ足す', async () => {
  const img = small(260, 260, stripes);
  // 赤を上げ、緑を明るさが変わらない分だけ下げる（色だけの変化）
  const tint = await deblurResidual(img, async (input, n) => {
    assert.equal(n, 1, 'AI には 1 区画ずつ（左右反転したものは通さない）');
    const out = Float32Array.from(input);
    for (let i = 0; i < P; i++) {
      out[i] += 0.05;
      out[P + i] -= (0.05 * 0.299) / 0.587;
    }
    return out;
  });
  assert.ok(tint.data.every((v) => Math.abs(v) < 1e-6));
  // 輪郭を強める直し（明るさが変わる）は、R・G・B に同じだけ
  const res = await deblurResidual(img, async (input) => {
    const out = Float32Array.from(input);
    for (let i = 0; i < out.length; i++) {
      const x = i % TILE;
      if (x > 0 && x < TILE - 1) out[i] += 0.3 * (2 * input[i] - input[i - 1] - input[i + 1]);
    }
    return out;
  });
  let mx = 0;
  for (let i = 0; i < 260 * 260; i++) {
    assert.ok(
      res.data[i * 3] === res.data[i * 3 + 1] && res.data[i * 3] === res.data[i * 3 + 2],
      '色は変えない',
    );
    mx = Math.max(mx, Math.abs(res.data[i * 3]));
  }
  assert.ok(mx > 0.01, `縞の所は直す: ${mx}`);
});

test('deblur: 平らな所には効かせず、輪郭のある所だけ直す', async () => {
  const w = 512;
  const h = 256;
  // 左半分は縞、右半分は平ら
  const img = small(w, h, (x) => (x < 256 ? stripes(x) : 0.5));
  // 輪郭を強める（左右の隣との差を足す）AI の代わり
  const res = await deblurResidual(img, async (input) => {
    const out = Float32Array.from(input);
    for (let i = 0; i < out.length; i++) {
      const x = i % TILE;
      if (x > 0 && x < TILE - 1) out[i] += 0.3 * (2 * input[i] - input[i - 1] - input[i + 1]);
    }
    return out;
  });
  const at = (x, y) => res.data[(y * w + x) * 3];
  let edge = 0;
  for (let x = 20; x < 230; x++) edge = Math.max(edge, Math.abs(at(x, 128)));
  assert.ok(edge > 0.02, `縞の所: ${edge}`);
  assert.equal(at(450, 128), 0, '平らな所は直さない');
  // 直す量は、まわりのばらつきに見合う大きさまで
  const A = gateMap(img.data, w, h);
  for (let i = 0; i < w * h; i++) assert.ok(Math.abs(res.data[i * 3]) <= A[i] + 1e-6);
});

test('deblur: 差分を元の大きさに引き伸ばして足す（帯に分けても同じ）', () => {
  const res = { width: 4, height: 3, data: new Float32Array(4 * 3 * 3).fill(10 / 255) };
  const W = 16;
  const H = 12;
  const base = new Uint8ClampedArray(W * H * 4).fill(100);
  const whole = applyResidual(base.slice(), H, { y0: 0, fullW: W, fullH: H }, res, 1);
  assert.ok(
    whole.every((v, i) => (i % 4 === 3 ? v === 100 : v === 110)),
    '一様な差分は、そのまま足される',
  );
  // 場所によって違う差分でも、帯に分けた結果は写真全体と同じ
  const r2 = {
    width: 4,
    height: 3,
    data: Float32Array.from({ length: 36 }, (_, i) => (((i * 7) % 11) - 5) / 255),
  };
  const all = applyResidual(base.slice(), H, { y0: 0, fullW: W, fullH: H }, r2, 1.5);
  const top = applyResidual(base.slice(0, W * 5 * 4), 5, { y0: 0, fullW: W, fullH: H }, r2, 1.5);
  const bottom = applyResidual(
    base.slice(W * 5 * 4),
    H - 5,
    { y0: 5, fullW: W, fullH: H },
    r2,
    1.5,
  );
  assert.deepEqual([...top, ...bottom], [...all]);
  // 強さ 0 なら変えない
  assert.deepEqual(applyResidual(base.slice(), H, { y0: 0, fullW: W, fullH: H }, r2, 0), base);
});

test('deblur: 粒は位置で決まる（帯に分けても同じ）。真っ黒・真っ白には足さない', () => {
  const W = 32;
  const H = 8;
  const img = new Uint8ClampedArray(W * H * 4).fill(128);
  const all = addGrain(img.slice(), W, H, { y0: 0, fullW: W }, 1.5);
  const a = addGrain(img.slice(0, W * 3 * 4), W, 3, { y0: 0, fullW: W }, 1.5);
  const b = addGrain(img.slice(W * 3 * 4), W, 5, { y0: 3, fullW: W }, 1.5);
  assert.deepEqual([...a, ...b], [...all]);
  assert.ok(all.some((v, i) => i % 4 !== 3 && v !== 128));
  const black = new Uint8ClampedArray(W * 4).fill(0);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  assert.deepEqual(addGrain(black.slice(), W, 1, { y0: 0, fullW: W }, 1.5), black);
});

test('deblur: 2 段（半分の大きさ → 元の大きさ）でも、AI が何も変えなければ差分は 0。大きさは入力と同じ', async () => {
  const img = small(600, 540, stripes);
  let calls = 0;
  const res = await deblurResidual2(img, async (input) => {
    calls++;
    return Float32Array.from(input);
  });
  assert.equal(res.width, 600);
  assert.equal(res.height, 540);
  assert.ok(res.data.every((v) => Math.abs(v) < 1e-7));
  assert.ok(calls > 9, '半分の大きさの段と、元の大きさの段の両方で AI に通す');
});

test('deblur: 2 段の和も、元の絵の直してよい量までに抑える', async () => {
  const img = small(600, 540, (x) => (x < 300 ? stripes(x) : 0.5 + x / 6000));
  const res = await deblurResidual2(img, async (input) => {
    const out = Float32Array.from(input);
    for (let i = 0; i < out.length; i++) {
      const x = i % TILE;
      if (x > 0 && x < TILE - 1) out[i] += 0.5 * (2 * input[i] - input[i - 1] - input[i + 1]);
    }
    return out;
  });
  const A = gateMap(img.data, 600, 540);
  let mx = 0;
  for (let i = 0; i < 600 * 540; i++) {
    assert.ok(Math.abs(res.data[i * 3]) <= A[i] + 1e-6);
    mx = Math.max(mx, Math.abs(res.data[i * 3]));
  }
  assert.ok(mx > 0.02, `縞の所は直す: ${mx}`);
});

test('deblur: にじんだ輪郭は、ぼけの形を仮定して戻すと急になる（外に縁は作らない）。なだらかな所・小さなムラはそのまま', () => {
  // 縦の輪郭を、標準偏差 2.5 のガウスでぼかしたもの + 小さなムラ（ノイズのムラ）
  const erf = (x) => {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y =
      1 -
      ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
        t *
        Math.exp(-x * x);
    return x >= 0 ? y : -y;
  };
  const edge = (x) => 0.2 + 0.5 * 0.5 * (1 + erf((x - 64.5) / (2.5 * Math.SQRT2)));
  const ripple = (x, y) => 0.004 * Math.sin(x * 1.3 + y * 0.7);
  const img = small(160, 64, (x, y) => edge(x) + ripple(x, y));
  const res = deconvResidual(img, { sigma: 2.5 });
  const Y = (x, y) => {
    const i = (y * 160 + x) * 3;
    return (
      0.299 * (img.data[i] + res.data[i]) +
      0.587 * (img.data[i + 1] + res.data[i + 1]) +
      0.114 * (img.data[i + 2] + res.data[i + 2])
    );
  };
  const Y0 = (x, y) => {
    const i = (y * 160 + x) * 3;
    return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
  };
  // 輪郭の真ん中の傾きが急になる
  assert.ok(
    Y(65, 32) - Y(64, 32) > (Y0(65, 32) - Y0(64, 32)) * 1.15,
    `傾き ${(Y(65, 32) - Y(64, 32)).toFixed(4)} / ${(Y0(65, 32) - Y0(64, 32)).toFixed(4)}`,
  );
  // 輪郭の外に、元の明るさの範囲を大きく超える縁を作らない
  let mn = 1;
  let mx = 0;
  for (let x = 40; x < 90; x++) {
    mn = Math.min(mn, Y(x, 32));
    mx = Math.max(mx, Y(x, 32));
  }
  const lo = Y0(40, 32);
  const hi = Y0(89, 32);
  assert.ok(
    mn > lo - 0.05 * (hi - lo) && mx < hi + 0.05 * (hi - lo),
    `範囲 ${mn.toFixed(3)}〜${mx.toFixed(3)}`,
  );
  // 輪郭から離れた平らな所（ムラだけ）は変えない
  let far = 0;
  for (let y = 0; y < 64; y++)
    for (let x = 120; x < 150; x++) far = Math.max(far, Math.abs(res.data[(y * 160 + x) * 3]));
  assert.ok(far < 1e-3, `平らな所 ${far}`);
});

test('deblur: AI がもう直した所には、逆畳み込みの差分を上乗せしない（直してよい量を分け合う）', () => {
  const img = small(64, 64, (x) => stripes(x));
  const A = gateMap(img.data, 64, 64);
  const full = { data: new Float32Array(64 * 64 * 3) };
  const none = { data: new Float32Array(64 * 64 * 3) };
  for (let i = 0; i < 64 * 64; i++) for (let c = 0; c < 3; c++) full.data[i * 3 + c] = A[i]; // AI が上限まで直した
  const dc = { data: new Float32Array(64 * 64 * 3).fill(0.05) };
  addDeconv(full, dc, img);
  addDeconv(none, dc, img);
  const i = 32 * 64 + 8; // 縞の境目
  assert.ok(Math.abs(full.data[i * 3] - A[i]) < 1e-6, 'AI が上限まで直した所は、そのまま');
  assert.ok(none.data[i * 3] > 0.01, 'AI が直していない所には足す');
});

test('deblur: 人物だけに効かせる（背景は 0）。肌のなめらかな所は弱く、肌の中の輪郭はそのまま。人物がいなければ全体（null）', () => {
  const w = 400;
  const h = 400;
  // 左半分が人物。その上半分が顔の肌で、y = 100 に横の輪郭（口のような明るさの段差）
  const img = small(w, h, (x, y) => (y < 100 ? 0.5 : 0.3));
  const pw = 100;
  const ph = 100;
  const m = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) m[y * pw + x] = x < 50 ? 1 : 0;
  const parts = new Float32Array(6 * pw * ph);
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++) parts[3 * pw * ph + y * pw + x] = x < 50 && y < 50 ? 1 : 0;
  const wt = subjectWeight(img, { m, w: pw, h: ph }, { w: pw, h: ph, parts });
  const at = (x, y) => wt[y * w + x];
  assert.ok(at(380, 300) < 0.01, `背景 ${at(380, 300)}`);
  assert.ok(at(50, 300) > 0.99, `人物（肌でない所） ${at(50, 300)}`);
  assert.ok(Math.abs(at(50, 40) - 0.15) < 0.02, `肌のなめらかな所 ${at(50, 40)}`);
  assert.ok(at(50, 100) > 0.9, `肌の中の輪郭 ${at(50, 100)}`);
  assert.equal(subjectWeight(img, { m: new Float32Array(pw * ph), w: pw, h: ph }, null), null);
  assert.equal(subjectWeight(img, null, null), null);
  const res = { width: w, height: h, data: new Float32Array(w * h * 3).fill(0.1) };
  weightResidual(res, wt);
  assert.ok(
    res.data[(300 * w + 380) * 3] < 0.001 && Math.abs(res.data[(300 * w + 50) * 3] - 0.1) < 0.001,
  );
});

test('deblur: 人物から離れた区画は AI に通さない', async () => {
  const w = 600;
  const h = 300;
  const img = small(w, h, (x, y) => stripes(x + y));
  const wt = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < 200; x++) wt[y * w + x] = 1;
  let calls = 0;
  let all = 0;
  await deblurResidual(
    img,
    async (input) => {
      calls++;
      return input;
    },
    { wt },
  );
  await deblurResidual(img, async (input) => {
    all++;
    return input;
  });
  assert.ok(calls < all, `${calls} / ${all}`);
});
