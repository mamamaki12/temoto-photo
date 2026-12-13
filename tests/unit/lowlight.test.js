// 暗所補正（restoration-lowlight.js）の仕組みのテスト。
// 仕上がりの良し悪しは、ここでは決めない（実際の写真を 100% で見て確かめる。docs/lowlight-handoff.md）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  measureNoise,
  planTone,
  enhanceBand,
  denoiseBand,
  finishBand,
  keepBand,
  previewPlanes,
  tonePreview,
  boxBlur,
  addGrain,
  grainScale,
  fineScale,
  grainFor,
  autoNr,
  applyTone,
  BAND_MARGIN,
} from '../../restoration-lowlight.js';

function randomNormal(seed = 521) {
  const uniform = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}
/** 8bit の RGBA。fn(x, y) は [r, g, b]（0〜255、小数可） */
function rgba(w, h, fn) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = fn(x, y);
      d.set([v[0], v[1], v[2], 255], (y * w + x) * 4);
    }
  return d;
}
const whole = (data, w, h, o) =>
  enhanceBand({ width: w, height: h, data }, { top: 0, bottom: h, y0: 0, fullW: w, fullH: h }, o);
const binAt = (y) => Math.floor(y * 12 * 1.6);

test('lowlight: ノイズの量を、細かい粒でも大きな粒（高感度のにじんだ粒）でも同じように測る', () => {
  const w = 256;
  const h = 256;
  const rand = randomNormal();
  // 細かい粒: 画素ごとに独立。標準偏差 4/255
  const fine = rgba(w, h, () => {
    const v = 50 + 4 * rand();
    return [v, v, v];
  });
  // 大きな粒: 独立なノイズを 3×3 で平均して、同じ標準偏差 4/255 に戻したもの（2〜3 画素の粒）
  const raw = new Float32Array(w * h).map(() => rand());
  const blurred = boxBlur(raw, w, h, 1);
  const k = 4 * 3; // 3×3 の平均で標準偏差は 1/3
  const coarse = rgba(w, h, (x, y) => {
    const v = 50 + k * blurred[y * w + x];
    return [v, v, v];
  });
  for (const [name, img] of [
    ['細かい粒', fine],
    ['大きな粒', coarse],
  ]) {
    const s = measureNoise(img, w, h)[0][binAt(50 / 255)] * 255;
    assert.ok(Math.abs(s - 4) < 0.8, `${name}: ${s.toFixed(2)}（正しくは 4）`);
  }
});

test('lowlight: 帯に分けて処理しても、写真全体を一度に処理したのと同じ（継ぎ目が出ない）', () => {
  const w = 160;
  const h = 300;
  const rand = randomNormal(7);
  const data = rgba(w, h, (x, y) => [
    30 + 25 * Math.sin(x / 9) + 6 * rand(),
    20 + (y % 40 < 20 ? 15 : 0) + 6 * rand(),
    12 + 6 * rand(),
  ]);
  const profile = measureNoise(data, w, h);
  const small = {
    width: 80,
    height: 150,
    data: rgba(80, 150, (x, y) => [
      data[(y * 2 * w + x * 2) * 4],
      data[(y * 2 * w + x * 2) * 4 + 1],
      data[(y * 2 * w + x * 2) * 4 + 2],
    ]),
  };
  const o = { nr: 1, profile, tone: planTone(small, 50) };
  const all = whole(data, w, h, o);
  const ROWS = 64;
  for (let y = 0; y < h; y += ROWS) {
    const end = Math.min(h, y + ROWS);
    const top = Math.max(0, y - BAND_MARGIN);
    const bottom = Math.min(h, end + BAND_MARGIN);
    const part = enhanceBand(
      { width: w, height: bottom - top, data: data.slice(top * w * 4, bottom * w * 4) },
      { top: y - top, bottom: end - top, y0: top, fullW: w, fullH: h },
      o,
    );
    assert.deepEqual(part, all.subarray(y * w * 4, end * w * 4), `${y} 行目からの帯`);
  }
});

test('lowlight: ノイズ除去の結果を取っておいて、明るさ補正だけを変えて仕上げ直しても、最初から処理したのと同じ', () => {
  const w = 160;
  const h = 300;
  const rand = randomNormal(19);
  const data = rgba(w, h, (x, y) => [
    30 + 25 * Math.sin(x / 9) + 6 * rand(),
    20 + (y % 40 < 20 ? 15 : 0) + 6 * rand(),
    12 + 6 * rand(),
  ]);
  const profile = measureNoise(data, w, h);
  const small = {
    width: 80,
    height: 150,
    data: rgba(80, 150, (x, y) => [
      data[(y * 2 * w + x * 2) * 4],
      data[(y * 2 * w + x * 2) * 4 + 1],
      data[(y * 2 * w + x * 2) * 4 + 2],
    ]),
  };
  const ROWS = 64;
  for (let y = 0; y < h; y += ROWS) {
    const end = Math.min(h, y + ROWS);
    const top = Math.max(0, y - BAND_MARGIN);
    const bottom = Math.min(h, end + BAND_MARGIN);
    const band = () => ({
      width: w,
      height: bottom - top,
      data: data.slice(top * w * 4, bottom * w * 4),
    });
    const at = { top: y - top, bottom: end - top, y0: top, fullW: w, fullH: h };
    const kept = keepBand(denoiseBand(band(), at, { nr: 1, profile }), at);
    for (const light of [20, 50, 90]) {
      const o = { nr: 1, profile, tone: planTone(small, light) };
      const again = finishBand({ ...kept, Y: Float32Array.from(kept.Y) }, kept.at, o);
      assert.deepEqual(again, enhanceBand(band(), at, o), `${y} 行目からの帯・明るさ ${light}`);
    }
  }
});

test('lowlight: スライダーの見本は、縮めた絵に明るさの曲線を当てたもの（全体の明るさは、元の大きさで仕上げたのとほぼ同じ）', () => {
  const w = 160;
  const h = 128;
  const rand = randomNormal(23);
  const data = rgba(w, h, (x) => [
    30 + 25 * Math.sin(x / 9) + 6 * rand(),
    22 + 6 * rand(),
    12 + 6 * rand(),
  ]);
  const profile = measureNoise(data, w, h);
  const at = { top: 0, bottom: h, y0: 0, fullW: w, fullH: h };
  const small = {
    width: 80,
    height: 64,
    data: rgba(80, 64, (x) => [30 + 25 * Math.sin((x * 2) / 9), 22, 12]),
  };
  const o = { nr: 1, profile, tone: planTone(small, 70), grain: false };
  const d = denoiseBand({ width: w, height: h, data }, at, o);
  const full = finishBand(d, at, o);
  const pv = previewPlanes(d, at, 4);
  assert.equal(pv.w, 40);
  assert.equal(pv.h, 32);
  const prev = tonePreview(pv, o.tone);
  const mean = (a) => {
    let s = 0;
    for (let i = 0; i < a.length; i += 4) s += a[i] + a[i + 1] + a[i + 2];
    return s / ((a.length / 4) * 3);
  };
  assert.ok(
    Math.abs(mean(prev) - mean(full)) < 2,
    `${mean(prev).toFixed(1)} と ${mean(full).toFixed(1)}`,
  );
});

test('lowlight: ノイズを先に取ってから明るくする。平らな所のざらつきが減り、境目は残る', () => {
  const w = 128;
  const h = 128;
  const rand = randomNormal(11);
  const clean = (x) => (x < 64 ? [24, 18, 14] : [60, 40, 26]);
  const data = rgba(w, h, (x) => clean(x).map((v) => v + 5 * rand()));
  const profile = measureNoise(data, w, h);
  const small = { width: 64, height: 64, data: rgba(64, 64, (x) => clean(x * 2)) };
  const tone = planTone(small, 50);
  const plain = whole(data, w, h, { nr: 0, profile: null, tone });
  const cleaned = whole(data, w, h, { nr: 1, profile, tone });
  const spread = (img, x0, x1) => {
    let s = 0;
    let s2 = 0;
    let n = 0;
    for (let y = 8; y < h - 8; y++)
      for (let x = x0; x < x1; x++) {
        const v = img[(y * w + x) * 4 + 1];
        s += v;
        s2 += v * v;
        n++;
      }
    return Math.sqrt(s2 / n - (s / n) ** 2);
  };
  assert.ok(
    spread(cleaned, 8, 56) < spread(plain, 8, 56) * 0.6,
    `暗い側 ${spread(cleaned, 8, 56)} / ${spread(plain, 8, 56)}`,
  );
  assert.ok(spread(cleaned, 72, 120) < spread(plain, 72, 120) * 0.6, '明るい側');
  // 明るくなっていて、境目（左右の差）は残る
  const mean = (img, x0, x1) => {
    let s = 0;
    let n = 0;
    for (let y = 8; y < h - 8; y++)
      for (let x = x0; x < x1; x++) {
        s += img[(y * w + x) * 4 + 1];
        n++;
      }
    return s / n;
  };
  assert.ok(mean(cleaned, 8, 56) > 18 + 30, `明るさ ${mean(cleaned, 8, 56)}`);
  assert.ok(mean(cleaned, 66, 72) - mean(cleaned, 56, 62) > 20, '境目');
});

test('lowlight: ノイズ除去なし・明るさなしなら、元のまま（1 階調以内）', () => {
  const w = 40;
  const h = 30;
  const data = rgba(w, h, (x, y) => [x * 6, y * 8, (x + y) * 3]);
  const out = whole(data, w, h, { nr: 0, profile: null, tone: null });
  for (let i = 0; i < data.length; i++)
    assert.ok(Math.abs(out[i] - data[i]) <= 1, `${i}: ${out[i]} / ${data[i]}`);
});

test('lowlight: 明るくしても白は飛ばさず、色の順番（赤 > 緑 > 青）を保つ', () => {
  const w = 64;
  const h = 64;
  const data = rgba(w, h, (x) => (x < 48 ? [40, 26, 16] : [250, 246, 238]));
  const tone = planTone({ width: w, height: h, data }, 50);
  const out = whole(data, w, h, { nr: 0, profile: null, tone });
  const px = (x) => [...out.subarray((32 * w + x) * 4, (32 * w + x) * 4 + 3)];
  const dark = px(10);
  const white = px(60);
  // 明るさ（輝度）で見る。赤だけで見ると、照明の色を白に戻す分（赤が下がる）と混ざる
  const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
  assert.ok(lum(dark) > lum([40, 26, 16]) * 1.7, `暗い所が明るくなる ${dark}`);
  assert.ok(dark[0] > dark[1] && dark[1] > dark[2], `色の順番 ${dark}`);
  assert.ok(white.every((v) => v < 255) || white[2] < 255, `白に階調が残る ${white}`);
  assert.ok(tone.gain > 1 && tone.gain <= 16);
});

test('lowlight: 暗い舞台で大きく明るくしても、白い衣装のサテンのひだ（明るい所の濃淡）は 255 で切れずに残る', () => {
  // 暗い幕の前の、照明の当たった白いサテン（琥珀色の白。明るい筋と、少し暗い筋）。IMG_9296・9365 の衣装
  const w = 96;
  const h = 96;
  const data = rgba(w, h, (x, y) =>
    x > 32 && x < 64 && y > 32 && y < 64
      ? (x >> 2) & 1
        ? [200, 186, 168]
        : [160, 148, 132]
      : [22, 15, 10],
  );
  const tone = planTone({ width: w, height: h, data }, 50);
  const out = whole(data, w, h, { nr: 0, profile: null, tone });
  const px = (x) => [...out.subarray((48 * w + x) * 4, (48 * w + x) * 4 + 3)];
  for (let x = 36; x < 60; x++) assert.ok(Math.max(...px(x)) < 255, `白飛びしない ${x}: ${px(x)}`);
  const hi = px(37);
  const lo = px(41); // 明るい筋・暗い筋
  assert.ok(hi[0] - lo[0] >= 5, `赤でもひだの濃淡が残る ${hi} / ${lo}`);
});

test('lowlight: ノイズを取ったあとに残る小さな点は消し、細い線と光の点は残す', () => {
  const w = 160;
  const h = 160;
  const rand = randomNormal(11);
  const raw = new Float32Array(w * h).map(() => rand());
  const grain = boxBlur(raw, w, h, 1); // JPEG でにじんだような 2〜3 画素の粒。標準偏差 3/255
  const extra = (x, y) => {
    if (Math.abs(x - 40) <= 1 && Math.abs(y - 40) <= 1) return x === 40 || y === 40 ? 14 : 8; // 3×3 の点（ノイズの約 4 倍）
    if (x === 100 && y >= 20 && y < 140) return 12; // 1 画素の細い線（髪・糸）
    const r = Math.hypot(x - 70, y - 120);
    if (r < 3.5) return 90 * Math.exp((-r * r) / 4); // 光の点（ティアラ・目の光）。中心はノイズの 30 倍
    return 0;
  };
  const data = rgba(w, h, (x, y) => {
    const v = 60 + 9 * grain[y * w + x] + extra(x, y);
    return [v, v, v];
  });
  const profile = measureNoise(data, w, h);
  const out = whole(data, w, h, { nr: 1, profile, tone: null });
  const Y = (x, y) => out[(y * w + x) * 4 + 1];
  const around = (x, y) => {
    const v = [];
    for (let dy = -6; dy <= 6; dy++)
      for (let dx = -6; dx <= 6; dx++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) >= 4) v.push(Y(x + dx, y + dy));
    v.sort((a, b) => a - b);
    return v[v.length >> 1];
  };
  let line = 0;
  for (let y = 30; y < 130; y++) line += Y(100, y) - (Y(96, y) + Y(104, y)) / 2;
  assert.ok(
    Y(40, 40) - around(40, 40) < 4,
    `点が残っている: ${Y(40, 40)} / まわり ${around(40, 40)}`,
  );
  assert.ok(line / 100 > 6, `細い線が薄くなった: ${(line / 100).toFixed(1)}`);
  assert.ok(Y(70, 120) - around(70, 120) > 60, `光の点が消えた: ${Y(70, 120)}`);
});

test('lowlight: ぼやけた輪郭は元の写真よりくっきりさせ、輪郭の外に縁（はみ出し）はほとんど作らない', () => {
  const w = 160;
  const h = 96;
  const rand = randomNormal(5);
  // 縦の輪郭（暗 50 → 明 110）を、ぶれたように 6 画素ほどの幅でなだらかにしたもの。ノイズ 3/255
  const edge = (x) => 50 + 60 / (1 + Math.exp(-(x - 80) / 1.6));
  const data = rgba(w, h, (x) => {
    const v = edge(x) + 3 * rand();
    return [v, v, v];
  });
  const profile = measureNoise(data, w, h);
  const out = whole(data, w, h, { nr: 1, profile, tone: null, grain: false });
  const col = (img, x) => {
    let s = 0;
    for (let y = 16; y < h - 16; y++) s += img[(y * w + x) * 4 + 1];
    return s / (h - 32);
  };
  const steep = (img) =>
    Math.max(...[77, 78, 79, 80, 81, 82].map((x) => col(img, x + 1) - col(img, x)));
  assert.ok(
    steep(out) > steep(data) * 1.15,
    `くっきりしていない: ${steep(out).toFixed(1)} / 元 ${steep(data).toFixed(1)}`,
  );
  assert.ok(
    col(out, 60) > 50 - 4 && col(out, 100) < 110 + 4,
    `縁が出た: ${col(out, 60).toFixed(1)} ${col(out, 100).toFixed(1)}`,
  );
});

test('lowlight: ノイズより小さな段差（塗り絵のような面の継ぎ目）はならし、はっきりした境目は残す', () => {
  const w = 160;
  const h = 96;
  const rand = randomNormal(9);
  // 左半分に 2 階調の小さな段（ノイズ 4/255 の半分）、右半分に 40 階調の境目
  const data = rgba(w, h, (x, y) => {
    const v = (x < 80 ? 70 + (y < 48 ? 0 : 2) : y < 48 ? 70 : 110) + 4 * rand();
    return [v, v, v];
  });
  const profile = measureNoise(data, w, h);
  const out = whole(data, w, h, { nr: 1, profile, tone: null, grain: false });
  const at = (x, y) => out[(y * w + x) * 4 + 1];
  const jump = (x0, x1) => {
    let s = 0;
    for (let x = x0; x < x1; x++) s += at(x, 48) - at(x, 47);
    return s / (x1 - x0);
  };
  assert.ok(jump(20, 60) < 1.2, `小さな段がそのまま: ${jump(20, 60).toFixed(2)}`);
  assert.ok(jump(100, 140) > 25, `境目がぼやけた: ${jump(100, 140).toFixed(1)}`);
});

test('lowlight: 足す粒は位置で決まり、となりの画素と少しつながっている（1 画素ずつばらばらのざらつきにしない）', () => {
  const w = 256;
  const h = 64;
  const mk = () => new Uint8ClampedArray(w * h * 4).fill(128);
  const a = addGrain(mk(), w, h, { y0: 0, fullW: w }, 1.5);
  const b = mk();
  addGrain(b.subarray(0, w * 20 * 4), w, 20, { y0: 0, fullW: w }, 1.5);
  addGrain(b.subarray(w * 20 * 4), w, h - 20, { y0: 20, fullW: w }, 1.5);
  assert.deepEqual(a, b);
  let s = 0;
  let s2 = 0;
  let c = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      const v = a[i] - 128;
      s += v;
      s2 += v * v;
      c += v * (a[i + 4] - 128);
      n++;
    }
  const sd = Math.sqrt(s2 / n - (s / n) ** 2);
  const corr = c / n / (sd * sd);
  assert.ok(sd > 1.1 && sd < 1.9, `粒の強さ: ${sd.toFixed(2)}`);
  assert.ok(corr > 0.2 && corr < 0.8, `となりとのつながり: ${corr.toFixed(2)}`);
});

test('lowlight: 真っ暗に近い所の 1〜2 階調の塊（JPEG の名残り）は、模様として戻さない（大きく明るくすると髪の中の黒い点になる）', () => {
  const w = 160;
  const h = 160;
  const rand = randomNormal(21);
  // 明るさ 4/255 の髪のような暗い面に、2 階調暗い 3×3 の塊を 10 画素おきに置く。ノイズは 1/255 程度（0 で切れて小さく測れる所）。
  // 大きく明るくする（前は、明るくした後で 2 階調の差が残った）
  const blob = (x, y) => x % 10 >= 4 && x % 10 < 7 && y % 10 >= 4 && y % 10 < 7;
  const data = rgba(w, h, (x, y) => {
    const v = 4 + 0.8 * rand() - (blob(x, y) ? 2 : 0);
    return [v, v, v];
  });
  const profile = measureNoise(
    rgba(w, h, (x, y) => {
      const v = 4 + 0.8 * rand() + (y > 80 ? 60 : 0);
      return [v, v, v];
    }),
    w,
    h,
  );
  const tone = planTone({ width: w, height: h, data }, 50);
  const out = whole(data, w, h, { nr: 1, profile, tone, grain: false });
  let d = 0;
  let n = 0;
  for (let y = 20; y < h - 20; y += 10)
    for (let x = 20; x < w - 20; x += 10) {
      d += out[((y + 1) * w + x + 9) * 4 + 1] - out[((y + 5) * w + x + 5) * 4 + 1];
      n++;
    }
  assert.ok(d / n < 1.6, `暗い塊が残っている: ${(d / n).toFixed(2)} 階調`);
});

test('lowlight: 暗い所のやわらかい輪郭が、ノイズを取ったあとガタガタ（階段・ちぎれた縁）にならない', () => {
  const w = 160;
  const h = 160;
  const rand = randomNormal(33);
  // 斜めの輪郭（暗 4 → 明 14）を 4 画素ほどの幅でなだらかにしたもの。高感度のにじんだノイズ（3〜5 画素の粒、標準偏差 1/255）
  let grain = new Float32Array(w * h).map(() => rand());
  grain = boxBlur(boxBlur(grain, w, h, 1), w, h, 1);
  const sd = Math.sqrt(grain.reduce((s, v) => s + v * v, 0) / grain.length);
  const edge = (x, y) => 4 + 10 / (1 + Math.exp(-(x - 0.5 * y - 40) / 2));
  const data = rgba(w, h, (x, y) => {
    const v = edge(x, y) + grain[y * w + x] / sd;
    return [v, v, v];
  });
  const profile = measureNoise(data, w, h);
  const tone = planTone({ width: w, height: h, data }, 50);
  const out = whole(data, w, h, { nr: 1, profile, tone, grain: false });
  // 行ごとに、輪郭の位置（明るさが両側の中ほどを超える所）を求め、となりの行とのずれ（まっすぐなら 0.5 画素）を測る
  const pos = [];
  for (let y = 20; y < h - 20; y++) {
    const at = (x) => out[(y * w + x) * 4 + 1];
    const x0 = Math.round(0.5 * y + 40);
    const m = (at(x0 - 10) + at(x0 + 10)) / 2;
    let p = x0;
    for (let x = x0 - 8; x < x0 + 8; x++)
      if (at(x) < m && at(x + 1) >= m) {
        p = x + (m - at(x)) / (at(x + 1) - at(x));
        break;
      }
    pos.push(p);
  }
  let wig = 0;
  for (let i = 1; i < pos.length; i++) wig += Math.abs(pos[i] - pos[i - 1] - 0.5);
  // 前は 0.27 画素
  assert.ok(
    wig / (pos.length - 1) < 0.255,
    `輪郭がガタガタ: 1 行ごとに平均 ${(wig / (pos.length - 1)).toFixed(3)} 画素ずれる`,
  );
});

test('lowlight: 暗い所の小さな黒い部分（瞳・鼻の穴）は、くっきりさせるときに暗くしすぎない（明るくすると真っ黒につぶれる）', () => {
  const w = 160;
  const h = 160;
  const rand = randomNormal(45);
  // 肌（30/255）の中に、半径 4 画素の暗い丸（12/255）を 40 画素おきに置く。くっきりさせない場合（ノイズなしで明るさだけ）と比べる
  const eye = (x, y) => ((x % 40) - 20) ** 2 + ((y % 40) - 20) ** 2 <= 16;
  const data = rgba(w, h, (x, y) => {
    const v = (eye(x, y) ? 12 : 30) + 0.8 * rand();
    return [v, v, v];
  });
  const flat = rgba(w, h, (x, y) => {
    const v = eye(x, y) ? 12 : 30;
    return [v, v, v];
  });
  const profile = measureNoise(
    rgba(w, h, (x, y) => {
      const v = 30 + 0.8 * rand() + (y > 80 ? 40 : 0);
      return [v, v, v];
    }),
    w,
    h,
  );
  const tone = planTone({ width: w, height: h, data }, 50);
  const out = whole(data, w, h, { nr: 1, profile, tone, grain: false });
  const ref = whole(flat, w, h, { nr: 0, profile, tone, grain: false });
  let d = 0;
  let n = 0;
  for (let y = 20; y < h; y += 40)
    for (let x = 20; x < w; x += 40) {
      d += ref[(y * w + x) * 4 + 1] - out[(y * w + x) * 4 + 1];
      n++;
    }
  // 前は 13 階調暗くなった
  assert.ok(d / n < 6, `暗い丸が ${(d / n).toFixed(1)} 階調暗くなった`);
});

test('lowlight: fine: false なら、取った細かい粒（肌のきめ）を戻さない（ブレ補正の AI が粒を筋に変えるため）', () => {
  const w = 96;
  const h = 96;
  const rand = randomNormal(23);
  const data = rgba(w, h, () => {
    const n = 6 * rand();
    return [90 + n, 60 + n, 45 + n];
  });
  const profile = measureNoise(data, w, h);
  const fine = (img) => {
    // 3×3 の平均との差のばらつき
    let s2 = 0;
    let k = 0;
    for (let y = 4; y < h - 4; y++)
      for (let x = 4; x < w - 4; x++) {
        let m = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) m += img[((y + dy) * w + x + dx) * 4 + 1];
        const d = img[(y * w + x) * 4 + 1] - m / 9;
        s2 += d * d;
        k++;
      }
    return Math.sqrt(s2 / k);
  };
  const on = whole(data, w, h, { nr: 1, profile, tone: null, grain: false });
  const off = whole(data, w, h, { nr: 1, profile, tone: null, grain: false, fine: false });
  assert.ok(fine(off) < fine(on) * 0.8, `粒 ${fine(off).toFixed(2)} / ${fine(on).toFixed(2)}`);
});

test('lowlight: 大きく明るくする写真ほど、戻す細かい粒を減らす（暗い写真の肌がカサカサに見えないように）', () => {
  assert.equal(fineScale(null), 1); // 明るくしないときは、そのまま
  assert.equal(fineScale({ gain: 4.7 }), 1); // IMG_9365（そのままできれい）
  assert.ok(fineScale({ gain: 7.4 }) < 0.7); // IMG_9321
  assert.ok(fineScale({ gain: 13.5 }) < 0.4); // IMG_9348
});

test('lowlight: 消したノイズが多い写真ほど（ノイズの量 × 明るくした分）、足す粒を強くする（粒がないと、肌・髪が絵の具でなでたようでイラストっぽい）', () => {
  const prof = (s) => [new Float32Array(12).fill(s / 255)];
  assert.equal(grainFor(0, prof(2.6), { gain: 13.5 }), 0); // ノイズ軽減なし → 粒なし
  assert.equal(grainFor(1), 1.5); // 測っていないときは、いちばん弱い粒
  assert.equal(grainFor(1, prof(1), null), 1.5); // ノイズの少ない明るい写真は、いちばん弱い粒のまま
  const a = grainFor(1, prof(2.6), { gain: 4.7 });
  const b = grainFor(1, prof(2.6), { gain: 13.5 }); // IMG_9365・9348
  assert.ok(a > 2 && b > a && b <= 4, `${a.toFixed(2)} ${b.toFixed(2)}`);
  assert.equal(grainFor(1, prof(14), { gain: 13.5 }), 4); // 上限
  assert.equal(grainFor(0.5, prof(2.6), { gain: 13.5 }), b / 2); // ノイズ軽減を弱めると、粒も弱く
});

test('lowlight: WebAssembly でも JavaScript でも、結果は 1 ビットも変わらない（ノイズの多い暗い絵）', async () => {
  const { useWasm } = await import('../../restoration-lowlight.js');
  const w = 160;
  const h = 120;
  const rgba = new Uint8ClampedArray(w * h * 4);
  let s = 12345;
  const rnd = () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const base = 20 + 30 * (x > 80) + 10 * Math.sin(y / 7);
      rgba[i] = base + 18 * rnd();
      rgba[i + 1] = base * 0.8 + 18 * rnd();
      rgba[i + 2] = base * 0.6 + 18 * rnd();
      rgba[i + 3] = 255;
    }
  const profile = measureNoise(rgba, w, h);
  const run = () =>
    enhanceBand(
      { width: w, height: h, data: rgba.slice() },
      { top: 0, bottom: h, y0: 0, fullW: w, fullH: h },
      { nr: 1, profile, tone: null },
    );
  useWasm(true);
  const a = run();
  useWasm(false);
  const b = run();
  useWasm(true);
  assert.deepEqual(a, b);
});

test('lowlight: 自動の明るさは、顔が写っていれば顔の肌の明るさに寄せる（顔が影なら明るめ、顔だけ明るければ控えめ）', () => {
  const w = 120;
  const h = 80;
  // 幕（8bit 70）の前に、顔（中央の 20×20）。顔の明るさだけを変えた 2 枚
  const photo = (fv) => ({
    width: w,
    height: h,
    data: rgba(w, h, (x, y) =>
      Math.abs(x - 60) < 10 && Math.abs(y - 40) < 10 ? [fv * 1.2, fv, fv * 0.85] : [70, 60, 50],
    ),
  });
  const m = new Float32Array(w * h);
  for (let y = 30; y < 50; y++) for (let x = 50; x < 70; x++) m[y * w + x] = 1;
  const face = { m, w, h };
  const faceOut = (img, tone) => {
    const out = new Float32Array(400);
    let k = 0;
    const px = new Uint8ClampedArray(4);
    for (let y = 30; y < 50; y++)
      for (let x = 50; x < 70; x++) {
        const i = (y * w + x) * 4;
        const r = img.data[i] / 255;
        const g = img.data[i + 1] / 255;
        const b = img.data[i + 2] / 255;
        const Y = 0.299 * r + 0.587 * g + 0.114 * b;
        applyTone(
          Float32Array.of(Y),
          Float32Array.of(b - Y),
          Float32Array.of(r - Y),
          1,
          1,
          tone,
          { y0: y, x0: x, fullW: w, fullH: h },
          px,
        );
        out[k++] = 0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2];
      }
    return out.sort()[200];
  };
  const dark = photo(12);
  const bright = photo(160);
  const d0 = planTone(dark, 50);
  const d1 = planTone(dark, 50, { face });
  const b0 = planTone(bright, 50);
  const b1 = planTone(bright, 50, { face });
  assert.ok(d1.byFace && b1.byFace);
  assert.ok(d1.gain > d0.gain * 1.1, `顔が暗い: ${d0.gain.toFixed(2)} → ${d1.gain.toFixed(2)}`);
  assert.ok(b1.gain < b0.gain * 0.9, `顔が明るい: ${b0.gain.toFixed(2)} → ${b1.gain.toFixed(2)}`);
  // どちらも、写真全体だけで決めたときより、顔の明るさが狙い（105）に近づく
  assert.ok(Math.abs(faceOut(dark, d1) - 105) < Math.abs(faceOut(dark, d0) - 105));
  assert.ok(Math.abs(faceOut(bright, b1) - 105) < Math.abs(faceOut(bright, b0) - 105));
  // 顔が小さすぎるときは、写真全体で決める
  const tiny = new Float32Array(w * h);
  tiny[40 * w + 60] = 1;
  const t = planTone(dark, 50, { face: { m: tiny, w, h } });
  assert.equal(t.byFace, false);
  assert.equal(t.gain, d0.gain);
  // 明るさ補正 0 では明るくしない（顔があっても）
  assert.equal(planTone(dark, 0, { face }).gain, 1);
});

test('lowlight: ノイズ軽減の自動の強さは、大きく明るくする写真ほど強い（0.8〜1）', () => {
  assert.equal(autoNr(null), 0.8);
  assert.equal(autoNr({ gain: 1 }), 0.8);
  assert.ok(autoNr({ gain: 3 }) > 0.8 && autoNr({ gain: 3 }) < autoNr({ gain: 5 }));
  assert.equal(autoNr({ gain: 6 }), 1);
  assert.equal(autoNr({ gain: 13.5 }), 1);
});

test('lowlight: 顔の肌の粒は半分（顔を拡大したときザラザラしない）。顔の地図がなければ今までどおり', () => {
  const w = 64;
  const h = 64;
  const fw = 16;
  const fh = 16;
  const m = new Float32Array(fw * fh);
  for (let y = 0; y < fh; y++) for (let x = 0; x < 8; x++) m[y * fw + x] = 1; // 左半分が顔の肌
  const face = { m, w: fw, h: fh };
  assert.ok(Math.abs(grainScale(face, 5, 30, w, h) - 0.5) < 1e-6);
  assert.equal(grainScale(face, 60, 30, w, h), 1);
  assert.equal(grainScale(null, 5, 30, w, h), 1);
  const gray = () => new Uint8ClampedArray(w * h * 4).fill(128);
  const sd = (d, x0, x1) => {
    let s = 0;
    let n = 0;
    for (let y = 0; y < h; y++)
      for (let x = x0; x < x1; x++) {
        s += (d[(y * w + x) * 4] - 128) ** 2;
        n++;
      }
    return Math.sqrt(s / n);
  };
  const a = addGrain(gray(), w, h, { y0: 0, fullW: w, fullH: h }, 3, face);
  const b = addGrain(gray(), w, h, { y0: 0, fullW: w, fullH: h }, 3);
  assert.ok(sd(a, 0, 24) < sd(b, 0, 24) * 0.65, `${sd(a, 0, 24)} / ${sd(b, 0, 24)}`);
  assert.ok(Math.abs(sd(a, 40, 64) - sd(b, 40, 64)) < 1e-9);
});

test('lowlight: 粒を弱める地図は、肌の地図（顔・首・胸元・手）があればそれ、なければ顔の肌（胸元・こぶしが砂のように見えないように）', () => {
  const w = 120;
  const h = 80;
  const dark = { width: w, height: h, data: rgba(w, h, () => [20, 16, 12]) };
  const box = (x0, x1) => {
    const m = new Float32Array(w * h);
    for (let y = 20; y < 60; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1;
    return { m, w, h };
  };
  const face = box(20, 50);
  const skin = box(20, 100); // 肌の地図は顔のほかに右の手（70〜100）も入る
  const f = planTone(dark, 50, { face });
  const s = planTone(dark, 50, { face, skin });
  assert.equal(f.gain, s.gain); // 明るくする量は顔の肌だけで決める（肌の地図で変えない）
  assert.ok(grainScale(f.face, 85, 40, w, h) > 0.95); // 顔の地図だけ: 手の粒はそのまま
  assert.ok(Math.abs(grainScale(s.face, 85, 40, w, h) - 0.5) < 0.05); // 肌の地図: 手も半分
  assert.ok(Math.abs(grainScale(s.face, 35, 40, w, h) - 0.5) < 0.05);
  assert.ok(grainScale(s.face, 110, 5, w, h) > 0.95); // 肌でない所はそのまま
});

test('lowlight: WebAssembly のメモリは 1 組を使い回す（大きい絵の後の小さい絵、小さい絵の後の大きい絵でも、結果は JavaScript と同じ）', async () => {
  const { useWasm, nlmMemoryPages } = await import('../../restoration-lowlight.js');
  const make = (w, h) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    let s = 777;
    const rnd = () => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < w * h; i++) {
      const b = 25 + 20 * (i % w > w / 2);
      rgba[4 * i] = b + 16 * rnd();
      rgba[4 * i + 1] = b * 0.9 + 16 * rnd();
      rgba[4 * i + 2] = b * 0.7 + 16 * rnd();
      rgba[4 * i + 3] = 255;
    }
    return rgba;
  };
  const run = (w, h, rgba) =>
    enhanceBand(
      { width: w, height: h, data: rgba.slice() },
      { top: 0, bottom: h, y0: 0, fullW: w, fullH: h },
      { nr: 1, profile: measureNoise(rgba, w, h), tone: null },
    );
  const small = make(64, 48);
  const big = make(400, 320);
  useWasm(true);
  const s1 = run(64, 48, small);
  const p1 = nlmMemoryPages();
  assert.ok(p1 > 0);
  const b1 = run(400, 320, big);
  const p2 = nlmMemoryPages();
  assert.ok(p2 > p1, `${p1} → ${p2}`); // 足りなければ広げる
  const s2 = run(64, 48, small);
  assert.equal(nlmMemoryPages(), p2); // 小さい絵では広げない（使い回す）
  useWasm(false);
  assert.deepEqual(s1, run(64, 48, small));
  assert.deepEqual(b1, run(400, 320, big));
  assert.deepEqual(s2, s1);
  useWasm(true);
});
