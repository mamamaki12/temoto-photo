// てもとフォト（写真編集）: 実際に画素が変わること・端末の外に出ないこと・書き出しにメタデータが残らないこと
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import {
  makePhoto,
  viewMean,
  withExif,
  savedExposures,
  openTool,
  openInfo,
  closeInfo,
} from './photo-helpers.js';

const URL0 = '/';
const SKY = [0.05, 0.05, 0.5, 0.3]; // 表示中の写真の、空の部分（左上）

async function openWith(page, file) {
  await page.goto(URL0);
  await page.locator('#open-file').setInputFiles(file || (await makePhoto(page)));
  // CI（ソフトウェアのGPU）ではシェーダーの準備に時間がかかる
  await expect(page.locator('canvas.view')).toBeVisible({ timeout: 20000 });
  await page.waitForFunction(() => window.__temoto.editor?.L);
  await page.waitForTimeout(150);
}
/** スライダーを動かす（離したときの change まで送る） */
async function setSlider(page, label, value) {
  const s = page.getByLabel(label, { exact: true });
  await s.evaluate((el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await page.waitForTimeout(120);
}
const tab = (page, name) => openTool(page, name === '自動' ? '自動補正' : name);
/** 美肌の計算（「仕上げ中」）が終わって、描き直すまで待つ */
async function skinDone(page) {
  await page.waitForFunction(() => !document.querySelector('.stage.busy'));
  await page.waitForTimeout(250);
}
/** さっとタップ（押してすぐ離す） */
const tapNow = (loc) =>
  loc.evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** 表示中の写真の上の点（0〜1）を押す・なぞる */
async function viewBox(page) {
  return page.locator('canvas.view').boundingBox();
}
async function tapAt(page, x, y) {
  const b = await viewBox(page);
  await page.mouse.click(b.x + b.width * x, b.y + b.height * y);
}
async function dragOn(page, from, to, steps = 8) {
  const b = await viewBox(page);
  await page.mouse.move(b.x + b.width * from[0], b.y + b.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * to[0], b.y + b.height * to[1], { steps });
  await page.mouse.up();
}
async function exportFile(page, opts = {}) {
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  const dlg = page.getByRole('dialog');
  if (opts.format) await dlg.getByRole('button', { name: opts.format }).click();
  if (opts.size) await dlg.getByRole('button', { name: opts.size }).click();
  const dl = page.waitForEvent('download');
  await dlg.getByRole('button', { name: 'ダウンロード', exact: true }).click();
  const d = await dl;
  const buf = await readFile(await d.path());
  await dlg.getByRole('button', { name: '閉じる' }).click();
  return { name: d.suggestedFilename(), buf };
}
/** 画像ファイルの大きさを読む（ブラウザでデコード） */
async function imageSize(page, buf, mime) {
  return page.evaluate(
    async ({ b64, mime }) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: mime }));
      return [bmp.width, bmp.height];
    },
    { b64: buf.toString('base64'), mime },
  );
}

test.describe.configure({ timeout: 60000 });

test.beforeEach(async ({ page }) => {
  // 外部への通信が一切ないこと（同じサイトの静的ファイルだけ）
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (
      !['127.0.0.1', 'localhost'].includes(u.hostname) &&
      !u.protocol.startsWith('blob') &&
      !u.protocol.startsWith('data')
    )
      throw new Error(`外部通信: ${r.url()}`);
  });
});

test('写真一覧: 通信を禁止する CSP・横スクロールなし', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL0);
  await expect(page.getByRole('heading', { name: 'てもとフォト' })).toBeVisible();
  expect(
    await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'),
  ).toContain("connect-src 'none'");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(0);
  // 画像以外は読み込まない
  await page
    .locator('#open-file')
    .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('.toast')).toContainText('画像ファイルを選んでください');
  expect(errors).toEqual([]);
});

test('露光・彩度で画素が変わり、元に戻す／やり直す／編集前の表示ができる', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openWith(page);
  const before = await viewMean(page);
  await tab(page, 'ライト');
  await setSlider(page, '露光量', 60);
  await expect
    .poll(async () => lum(await viewMean(page)), { timeout: 5000 })
    .toBeGreaterThan(lum(before) + 20); // 描き直しを待つ
  await tab(page, 'カラー');
  await setSlider(page, '彩度', -100);
  await expect
    .poll(
      async () => {
        const [r, g, b] = await viewMean(page, SKY);
        return Math.max(Math.abs(r - g), Math.abs(g - b));
      },
      { timeout: 5000 },
    )
    .toBeLessThan(4); // 描き直しを待つ
  // 編集前を長押ししている間だけ元の画像
  const cmp = page.getByRole('button', { name: /編集前を表示/ });
  const edited = lum(await viewMean(page));
  await cmp.dispatchEvent('pointerdown');
  await page.waitForTimeout(400);
  expect(Math.abs(lum(await viewMean(page)) - lum(before))).toBeLessThan(2);
  await expect(page.locator('.orig-badge')).toBeVisible();
  await cmp.dispatchEvent('pointerup');
  await page.waitForTimeout(150);
  expect(Math.abs(lum(await viewMean(page)) - edited)).toBeLessThan(2);
  // さっとタップすると切り替わったまま。もう一度タップで戻る
  await tapNow(cmp);
  await page.waitForTimeout(150);
  await expect(cmp).toHaveAttribute('aria-pressed', 'true');
  expect(Math.abs(lum(await viewMean(page)) - lum(before))).toBeLessThan(2);
  await tapNow(cmp);
  await page.waitForTimeout(150);
  await expect(cmp).toHaveAttribute('aria-pressed', 'false');
  // 編集前のまま、ほかの道具を触ると、編集後の表示に戻る
  await tapNow(cmp);
  await page.locator('.panel input[type=range]').first().click();
  await expect(cmp).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(150);
  // 元に戻す（キーボード）
  await page.locator('body').press('Control+z');
  await page.waitForTimeout(150);
  const undone = await viewMean(page, SKY);
  expect(Math.abs(undone[2] - undone[0])).toBeGreaterThan(20); // 色が戻った
  await page.getByRole('button', { name: /やり直す/ }).click();
  await page.waitForTimeout(150);
  const re = await viewMean(page, SKY);
  expect(Math.abs(re[2] - re[0])).toBeLessThan(4);
  expect(errors).toEqual([]);
});

test('フィルター（モノクロ）と強さ、自動補正', async ({ page }) => {
  await openWith(page);
  await tab(page, 'フィルター');
  await page.getByRole('button', { name: 'モノクロ', exact: true }).click();
  await page.waitForTimeout(150);
  let [r, g, b] = await viewMean(page, SKY);
  expect(Math.abs(b - r)).toBeLessThan(4);
  await setSlider(page, '強さ', 0);
  [r, g, b] = await viewMean(page, SKY);
  expect(b - r).toBeGreaterThan(40);
  // 見本の画像が描かれている
  const thumbFilled = await page
    .locator('.look canvas')
    .nth(3)
    .evaluate((c) => {
      const d = c.getContext('2d').getImageData(40, 40, 1, 1, { colorSpace: 'srgb' }).data;
      return d[3] > 0;
    });
  expect(thumbFilled).toBe(true);
  await tab(page, '自動');
  await page.getByRole('button', { name: '✦ 自動補正' }).click();
  await page.waitForTimeout(150);
  const st = await page.evaluate(() => window.__temoto.state.adj);
  expect(st.vibrance).toBe(8); // 自動補正が当たった
});

test('HSL・カーブ・カラーグレーディング・効果', async ({ page }) => {
  await openWith(page);
  const sky0 = await viewMean(page, SKY);
  await tab(page, 'HSL');
  await page.getByRole('button', { name: 'ブルー' }).click();
  await setSlider(page, '彩度', -100);
  const sky1 = await viewMean(page, SKY);
  expect(sky1[2] - sky1[0]).toBeLessThan((sky0[2] - sky0[0]) * 0.4);
  await tab(page, 'カーブ');
  const l0 = lum(await viewMean(page));
  await page.getByRole('button', { name: '明るく' }).click();
  await page.waitForTimeout(150);
  expect(lum(await viewMean(page))).toBeGreaterThan(l0 + 8);
  // カーブを直接ドラッグして点を追加
  const svg = page.locator('svg.curve');
  await svg.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const bb = await svg.boundingBox();
  await page.mouse.move(bb.x + bb.width * 0.3, bb.y + bb.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(bb.x + bb.width * 0.3, bb.y + bb.height * 0.2, { steps: 4 });
  await page.mouse.up();
  expect((await page.evaluate(() => window.__temoto.state.curves.rgb)).length).toBe(4);
  await tab(page, '効果');
  const corner0 = lum(await viewMean(page, [0, 0, 0.08, 0.08]));
  await setSlider(page, '周辺光量', -100);
  expect(lum(await viewMean(page, [0, 0, 0.08, 0.08]))).toBeLessThan(corner0 - 15);
});

test('位置情報入りの写真: 警告を出し、書き出した JPEG・PNG・WebP には Exif が残らない', async ({
  page,
}) => {
  await page.goto(URL0);
  const file = withExif(await makePhoto(page));
  await page.locator('#open-file').setInputFiles(file);
  await expect(page.locator('canvas.view')).toBeVisible({ timeout: 20000 });
  await openInfo(page);
  await expect(page.locator('.gps-warn')).toContainText('位置情報');
  await expect(page.locator('.info')).toContainText('SecretCam');
  await closeInfo(page);
  const out = await exportFile(page, { format: 'JPEG', size: '1080px（SNS）' });
  expect(out.buf[0]).toBe(0xff);
  expect(out.buf[1]).toBe(0xd8);
  expect(out.buf.includes(Buffer.from('Exif'))).toBe(false);
  expect(out.buf.includes(Buffer.from('SecretCam'))).toBe(false);
  const [w, hh] = await imageSize(page, out.buf, 'image/jpeg');
  expect(Math.max(w, hh)).toBe(1080);
  for (const format of ['PNG（劣化なし）', 'WebP（小さい）']) {
    const o = await exportFile(page, { format, size: /^元の大きさ/ });
    expect(o.buf.length).toBeGreaterThan(1000);
    expect(o.buf.includes(Buffer.from('Exif')), format).toBe(false);
    expect(o.buf.includes(Buffer.from('SecretCam')), format).toBe(false);
  }
});

test('部分補正（丸く囲む）で中心だけ明るくなる・範囲を赤く表示', async ({ page }) => {
  await openWith(page);
  const center0 = lum(await viewMean(page, [0.45, 0.45, 0.55, 0.55]));
  const corner0 = lum(await viewMean(page, [0, 0.9, 0.05, 1]));
  await tab(page, '部分補正');
  await page.getByRole('button', { name: '＋ 丸く囲む' }).click();
  await setSlider(page, '露光量', 80); // 丸く囲むは、足すと「明るさ・色」が出ている（範囲は写真の上の丸で決める）
  expect(lum(await viewMean(page, [0.45, 0.45, 0.55, 0.55]))).toBeGreaterThan(center0 + 15);
  expect(Math.abs(lum(await viewMean(page, [0, 0.9, 0.05, 1])) - corner0)).toBeLessThan(3);
  // 中心の丸をドラッグして動かせる
  const cx0 = await page.evaluate(() => window.__temoto.state.locals[0].cx);
  await dragOn(page, [0.5, 0.5], [0.3, 0.5]);
  expect(await page.evaluate(() => window.__temoto.state.locals[0].cx)).toBeLessThan(cx0 - 0.1);
  await page.getByRole('button', { name: '範囲を選ぶ', exact: true }).click();
  await page.getByText('範囲を赤く表示').click();
  await page.waitForTimeout(150);
  const [r, , b] = await viewMean(page, [0.25, 0.45, 0.35, 0.55]);
  expect(r).toBeGreaterThan(b);
});

test('ブラシの部分補正: 塗った場所だけ暗くなり、元に戻すで消える', async ({ page }) => {
  test.setTimeout(120000); // ソフトウェアの GPU では、なぞる間の描き直し（15 回）だけで 20 秒ほどかかり、並べて動かすと 60 秒を超えることがある
  await openWith(page);
  const left0 = lum(await viewMean(page, [0.05, 0.1, 0.25, 0.2]));
  const right0 = lum(await viewMean(page, [0.75, 0.75, 0.95, 0.85]));
  await tab(page, '部分補正');
  await page.getByRole('button', { name: '＋ ブラシ' }).click();
  await page.getByRole('button', { name: '明るさ・色', exact: true }).click(); // ブラシは、足すと「範囲を選ぶ」が出ている
  await setSlider(page, '露光量', -100);
  await dragOn(page, [0.05, 0.15], [0.3, 0.15], 15);
  await page.waitForTimeout(200);
  expect(lum(await viewMean(page, [0.08, 0.12, 0.22, 0.18]))).toBeLessThan(left0 - 20);
  expect(Math.abs(lum(await viewMean(page, [0.75, 0.75, 0.95, 0.85])) - right0)).toBeLessThan(3);
  expect(await page.evaluate(() => window.__temoto.state.locals[0].strokes.length)).toBe(1);
  await page.getByRole('button', { name: '元に戻す（Ctrl+Z）' }).click();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.__temoto.state.locals[0].strokes.length)).toBe(0);
});

test('部分補正: 補正を足した後は「追加」を「＋ 追加」1つにたたみ、選んだ補正の操作を上に出す（幅 320px でも見える）', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openWith(page);
  await tab(page, '部分補正');
  const panel = page.locator('.panel');
  // パネルを下まで送ってから足しても（文字の大きさ・字形で「＋」のボタンが下に回ると、押す前に送られる）、足した補正の操作が上に隠れない
  await panel.evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await page.getByRole('button', { name: '＋ ブラシ' }).click();
  await expect(panel.getByRole('button', { name: '＋ 丸く囲む' })).toHaveCount(0);
  const more = panel.getByRole('button', { name: '＋ 追加', exact: true });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  // なぞる・消す・削除が、スクロールしなくてもパネルの中に見えている
  const pb = await panel.boundingBox();
  for (const loc of [
    panel.getByText('補正する所をなぞる'),
    panel.getByRole('button', { name: '消す', exact: true }),
    panel.getByRole('button', { name: 'この補正を削除' }),
  ]) {
    const b = await loc.boundingBox();
    expect(b.y).toBeGreaterThanOrEqual(pb.y - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(pb.y + pb.height + 1);
  }
  // 「＋ 追加」で5つの選択が出て、選ぶと足されて、またたたまれる
  await more.click();
  await expect(panel.getByRole('button', { name: '＋ 追加', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  // パネルを下へ送った状態で足しても、足した補正の番号の札と「削除」がパネルの中に見える（送った位置のままにしない）
  await panel.evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  expect(await panel.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await panel.getByRole('button', { name: '＋ 丸く囲む' }).click();
  expect(await page.evaluate(() => window.__temoto.state.locals.map((l) => l.type))).toEqual([
    'brush',
    'radial',
  ]);
  await expect(panel.getByRole('button', { name: '＋ 追加', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(panel.getByRole('button', { name: '2. 丸く囲む' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const pb2 = await panel.boundingBox();
  for (const loc of [
    panel.locator('.local-head'),
    panel.getByRole('button', { name: '2. 丸く囲む' }),
    panel.getByRole('button', { name: 'この補正を削除' }),
  ]) {
    const b = await loc.boundingBox();
    expect(b.y).toBeGreaterThanOrEqual(pb2.y - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(pb2.y + pb2.height + 1);
  }
});

test('部分補正: 補正を 5 つ足しても番号の札は 1 行で、切り替え・操作の位置が動かない。選んだ札は横に送って見せる（幅 320px）', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 320, height: 568 });
  await openWith(page);
  await tab(page, '部分補正');
  const panel = page.locator('.panel');
  const row = panel.locator('.local-head .locals');
  const sw = panel.getByRole('button', { name: '範囲を選ぶ', exact: true });
  const tops = [];
  const kinds = ['ブラシ', '色で選ぶ', '明るさで選ぶ', 'ブラシ', '色で選ぶ']; // 説明の行が無い種類どうし・ある種類どうしで比べる
  for (const [i, k] of kinds.entries()) {
    if (i) await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
    await panel.getByRole('button', { name: `＋ ${k}`, exact: true }).click();
    await expect(panel.getByRole('button', { name: `${i + 1}. ${k}` })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    tops.push({ k, y: (await sw.boundingBox()).y });
    // 札は全部同じ行、「＋ 追加」と「削除」も同じ行に見えている
    const ys = await row
      .locator('button')
      .evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().top)));
    expect(new Set(ys).size).toBe(1);
    for (const b of [
      panel.getByRole('button', { name: '＋ 追加', exact: true }),
      panel.getByRole('button', { name: 'この補正を削除' }),
    ])
      expect(Math.abs((await b.boundingBox()).y - ys[0])).toBeLessThan(12);
    // 選んだ札は、横の列の見えている所に入っている
    const on = await panel.getByRole('button', { name: `${i + 1}. ${k}` }).boundingBox();
    const rb = await row.boundingBox();
    expect(on.x).toBeGreaterThanOrEqual(rb.x - 1);
    expect(on.x + on.width).toBeLessThanOrEqual(rb.x + rb.width + 1);
  }
  for (const k of ['ブラシ', '色で選ぶ']) {
    const ys = tops.filter((t) => t.k === k).map((t) => t.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  // 前の札（左に送られて隠れている）を選び直せる
  await row.evaluate((e) => {
    e.scrollLeft = 0;
  });
  await panel.getByRole('button', { name: '1. ブラシ' }).click();
  await expect(panel.getByRole('button', { name: '1. ブラシ' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(errors).toEqual([]);
});

test('部分補正: 「範囲を選ぶ｜明るさ・色」の切り替えがパネルの上に見え、明るさ・色を押すとその補正のスライダーが出る（幅 320px でも）', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openWith(page);
  await tab(page, '部分補正');
  const panel = page.locator('.panel');
  // 種類の名前は、写真に詳しくない人にも分かる言葉
  for (const n of [
    '＋ ブラシ',
    '＋ 端からだんだん',
    '＋ 丸く囲む',
    '＋ 色で選ぶ',
    '＋ 明るさで選ぶ',
  ])
    await expect(panel.getByRole('button', { name: n, exact: true })).toHaveCount(1);
  await panel.getByRole('button', { name: '＋ ブラシ', exact: true }).click();
  const rangeBtn = panel.getByRole('button', { name: '範囲を選ぶ', exact: true });
  const adjBtn = panel.getByRole('button', { name: '明るさ・色', exact: true });
  await expect(rangeBtn).toHaveAttribute('aria-pressed', 'true');
  // 切り替えは、スクロールしなくてもパネルの中に見えている（字形で高さが変わっても、切り替えは補正の札と説明のすぐ下）
  await expect.poll(() => panel.evaluate((e) => e.scrollTop)).toBe(0);
  const pb = await panel.boundingBox();
  const ab = await adjBtn.boundingBox();
  expect(ab.y).toBeGreaterThanOrEqual(pb.y - 1);
  expect(ab.y + ab.height).toBeLessThanOrEqual(pb.y + pb.height + 1);
  // 範囲を選ぶの間は、ブラシの設定だけ（明るさ・色のスライダーは出さない）
  await expect(panel.getByRole('button', { name: '消す', exact: true })).toBeVisible();
  await expect(panel.getByRole('slider', { name: '露光量', exact: true })).toHaveCount(0);
  // 明るさ・色: パネルを下へ送ってから押しても、いちばん上から見せる。補正のスライダーが切り替えのすぐ下に出る
  await panel.evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await adjBtn.click();
  await expect(adjBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: '消す', exact: true })).toHaveCount(0);
  const exp = panel.getByRole('slider', { name: '露光量', exact: true });
  await expect(exp).toHaveCount(1);
  await expect.poll(() => panel.evaluate((e) => e.scrollTop)).toBe(0);
  const eb = await exp.boundingBox();
  const sb = await adjBtn.boundingBox();
  expect(eb.y).toBeGreaterThan(sb.y + sb.height - 1);
  expect(eb.y).toBeLessThan(sb.y + sb.height + 80);
  // 選んだ切り替えは、別の補正を選んでも残る。足したときは種類に合わせて切り替わる（丸く囲むは明るさ・色）
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ 色で選ぶ', exact: true }).click();
  await expect(rangeBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('slider', { name: 'くすんだ色を外す', exact: true })).toHaveCount(1);
  await adjBtn.click();
  await panel.getByRole('button', { name: '1. ブラシ', exact: true }).click();
  await expect(adjBtn).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: '範囲を選ぶ', exact: true }).click();
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ 丸く囲む', exact: true }).click();
  await expect(adjBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: '3. 丸く囲む', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ 明るさで選ぶ', exact: true }).click();
  await expect(rangeBtn).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.__temoto.state.locals.map((l) => l.type))).toEqual([
    'brush',
    'color',
    'radial',
    'luma',
  ]);
});

test('ブラシ: はじめて塗ったとき明るさ・色が 0 のままなら、「明るさ・色」へ誘う（補正ごとに 1 回だけ）', async ({
  page,
}) => {
  test.setTimeout(120000); // なぞる間の描き直しが、ソフトウェアの GPU では遅い
  await openWith(page);
  await tab(page, '部分補正');
  const panel = page.locator('.panel');
  await panel.getByRole('button', { name: '＋ ブラシ', exact: true }).click();
  const adjBtn = panel.getByRole('button', { name: '明るさ・色', exact: true });
  await expect(panel.getByText('補正する所をなぞる')).toBeVisible();
  await expect(adjBtn).not.toHaveClass(/nudge/);
  await dragOn(page, [0.1, 0.2], [0.3, 0.2], 3);
  // 塗っただけでは写真は変わらないので、説明が「次は…」になり、切り替えの札が光る（範囲を選ぶのまま。勝手に切り替えない）
  const nudgeHint = panel.locator('.nudge-hint');
  await expect(nudgeHint).toHaveText('次は「明るさ・色」で明るさなどを変える');
  await expect(nudgeHint).toHaveAttribute('role', 'status'); // 読み上げでも知らせる
  await expect(adjBtn).toHaveClass(/nudge/);
  await expect(panel.getByRole('button', { name: '範囲を選ぶ', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // 押すと明るさ・色が出て、誘いは消える。範囲を選ぶに戻って塗り足しても、もう出さない
  await adjBtn.click();
  await expect(panel.getByRole('slider', { name: '露光量', exact: true })).toHaveCount(1);
  await panel.getByRole('button', { name: '範囲を選ぶ', exact: true }).click();
  await expect(adjBtn).not.toHaveClass(/nudge/);
  await dragOn(page, [0.1, 0.3], [0.3, 0.3], 3);
  await expect
    .poll(() => page.evaluate(() => window.__temoto.state.locals[0].strokes.length))
    .toBe(2);
  await expect(adjBtn).not.toHaveClass(/nudge/);
  await expect(panel.getByText('補正する所をなぞる')).toBeVisible();
  // 先に明るさ・色を決めてから塗った（写真が変わる）ときは出さない
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ ブラシ', exact: true }).click();
  await adjBtn.click();
  await setSlider(page, '露光量', 50);
  await panel.getByRole('button', { name: '範囲を選ぶ', exact: true }).click();
  await dragOn(page, [0.6, 0.2], [0.8, 0.2], 3);
  await expect
    .poll(() => page.evaluate(() => window.__temoto.state.locals[1].strokes.length))
    .toBe(1);
  await expect(adjBtn).not.toHaveClass(/nudge/);
  await expect(panel.locator('.nudge-hint')).toHaveCount(0);
});

test('丸く囲む・端からだんだん: はじめて足したときだけ、写真の上で「丸をドラッグ」を知らせ、丸を動かすと消える', async ({
  page,
}) => {
  await openWith(page);
  await tab(page, '部分補正');
  const panel = page.locator('.panel');
  const stageHint = page.locator('.stage-hint');
  await panel.getByRole('button', { name: '＋ 丸く囲む', exact: true }).click();
  await expect(stageHint).toHaveText('丸をドラッグして範囲を動かせます');
  await expect(stageHint).toBeVisible();
  // パネルの操作（明るさ・色のスライダー）では消えない
  await setSlider(page, '露光量', 20);
  await expect(stageHint).toBeVisible();
  // 丸を動かすと消える
  await dragOn(page, [0.5, 0.5], [0.4, 0.5]);
  await expect(stageHint).toBeHidden();
  // 同じ種類は 2 回目から出さない。別の種類（端からだんだん）は、はじめての 1 回だけ出す
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ 丸く囲む', exact: true }).click();
  await expect(stageHint).toBeHidden();
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ 端からだんだん', exact: true }).click();
  await expect(stageHint).toHaveText('丸をドラッグして範囲を動かせます');
  // 動かさなくても、しばらくすると消える
  await expect(stageHint).toBeHidden({ timeout: 15000 });
  // ブラシで塗る｜消すの札は 8px 離れている
  await panel.getByRole('button', { name: '＋ 追加', exact: true }).click();
  await panel.getByRole('button', { name: '＋ ブラシ', exact: true }).click();
  const a = await panel.getByRole('button', { name: '塗る', exact: true }).boundingBox();
  const b = await panel.getByRole('button', { name: '消す', exact: true }).boundingBox();
  expect(b.x - (a.x + a.width)).toBeGreaterThanOrEqual(7.5);
});

test('指で使う端末: 選ぶ札・小さいボタンは高さ 36px 以上で、押せる範囲は上下に広い（44px）', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openWith(page);
  await tab(page, 'カーブ');
  // 札（チャンネル）と、小さいボタン（カーブの見本）
  for (const loc of [
    page.locator('.panel').getByRole('button', { name: 'RGB', exact: true }),
    page.locator('.panel .btn-row button').first(),
  ]) {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    expect(b.height).toBeGreaterThanOrEqual(36);
    // 上下の端から 3px 外を押しても、そのボタンに当たる
    const hit = await loc.evaluate(
      (el, [x, y1, y2]) =>
        [document.elementFromPoint(x, y1), document.elementFromPoint(x, y2)].map((e) => e === el),
      [b.x + b.width / 2, b.y - 3, b.y + b.height + 3],
    );
    expect(hit).toEqual([true, true]);
  }
});

test('スポット修復で黒い点が消え、モザイクで細部が消える', async ({ page }) => {
  await openWith(page);
  const dust = [0.61, 0.24, 0.63, 0.26];
  const d0 = lum(await viewMean(page, dust));
  await tab(page, '修復');
  await tapAt(page, 0.62, 0.25);
  await page.waitForTimeout(200);
  expect(lum(await viewMean(page, dust))).toBeGreaterThan(d0 + 25);
  await tab(page, 'モザイク');
  const sd = () =>
    page.evaluate(() => {
      const c = document.querySelector('canvas.view');
      const d = c
        .getContext('2d')
        .getImageData(
          Math.round(c.width * 0.22),
          Math.round(c.height * 0.5),
          Math.round(c.width * 0.16),
          Math.round(c.height * 0.3),
          { colorSpace: 'srgb' },
        ).data;
      let s = 0;
      let s2 = 0;
      const n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) {
        s += d[i];
        s2 += d[i] * d[i];
      }
      return Math.sqrt(s2 / n - (s / n) ** 2);
    });
  const before = await sd();
  await dragOn(page, [0.2, 0.48], [0.4, 0.82]);
  await page.waitForTimeout(200);
  const st = await page.evaluate(() => window.__temoto.state.retouch);
  expect(st.map((x) => x.type)).toEqual(['heal', 'mosaic']);
  expect(st[0].sx).not.toBeNull();
  expect(await sd()).not.toBe(before);
});

test('美肌: 肌だけ明るく整い、空は変わらない・修復と重ねられる', async ({ page }) => {
  await openWith(page);
  const FACE = [0.28, 0.57, 0.32, 0.63]; // テスト画像の肌色の円
  const f0 = lum(await viewMean(page, FACE));
  const s0 = await viewMean(page, SKY);
  await tab(page, '美肌');
  // 強さを選ぶとすぐかかる（AI で肌を見分ける）。顔をタップすると、その肌の色に絞れる
  await page.getByRole('button', { name: 'しっかり' }).click();
  await page.waitForFunction(() => window.__temoto.state.portrait.smooth === 75);
  await skinDone(page);
  await tapAt(page, 0.3, 0.6);
  await page.waitForFunction(
    () =>
      window.__temoto.state.portrait.smooth === 75 &&
      window.__temoto.state.portrait.seeds.length === 1,
  );
  await skinDone(page);
  expect(lum(await viewMean(page, FACE))).toBeGreaterThan(f0 + 2.5);
  const s1 = await viewMean(page, SKY);
  for (let c = 0; c < 3; c++) expect(Math.abs(s1[c] - s0[c])).toBeLessThan(1);
  await expect(page.getByRole('button', { name: 'しっかり' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // 美肌のあとに修復しても、両方が残る
  const dust = [0.61, 0.24, 0.63, 0.26];
  const d0 = lum(await viewMean(page, dust));
  await tab(page, '修復');
  await tapAt(page, 0.62, 0.25);
  await page.waitForTimeout(200);
  expect(lum(await viewMean(page, dust))).toBeGreaterThan(d0 + 25);
  expect(lum(await viewMean(page, FACE))).toBeGreaterThan(f0 + 2.5);
  // 元に戻すで修復だけが消える
  await page.getByRole('button', { name: '元に戻す（Ctrl+Z）' }).click();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__temoto.state.retouch.length)).toBe(0);
  expect(lum(await viewMean(page, FACE))).toBeGreaterThan(f0 + 2.5);
  // おまかせ仕上げ
  await tab(page, '美肌');
  await page.getByRole('button', { name: '✦ 写真館風におまかせ仕上げ' }).click();
  await page.waitForFunction(
    () =>
      window.__temoto.state.look.id === 'studio-clear' &&
      window.__temoto.state.portrait.smooth === 50,
  );
});

test('プレビューの画質: 大きな写真を縮めてもギザギザ（モアレ）にならない・拡大すると細かく描き直す', async ({
  page,
}) => {
  await page.goto(URL0);
  // 1画素ごとの白黒の縞（正しく縮めれば一様な灰色になる）
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 4000;
    c.height = 3000;
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, 4000, 3000);
    x.fillStyle = '#000';
    for (let i = 0; i < 4000; i += 2) x.fillRect(i, 0, 1, 3000);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  await openWith(page, {
    name: 'stripes.png',
    mimeType: 'image/png',
    buffer: Buffer.from(b64, 'base64'),
  });
  const sd = () =>
    page.evaluate(() => {
      const c = document.querySelector('canvas.view');
      const d = c
        .getContext('2d')
        .getImageData(
          Math.round(c.width * 0.3),
          Math.round(c.height * 0.3),
          Math.round(c.width * 0.4),
          Math.round(c.height * 0.4),
          { colorSpace: 'srgb' },
        ).data;
      let s = 0;
      let s2 = 0;
      const n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) {
        s += d[i];
        s2 += d[i] * d[i];
      }
      return Math.sqrt(s2 / n - (s / n) ** 2);
    });
  expect(await sd()).toBeLessThan(20);
  // 拡大すると、拡大したぶん細かく描く（画面上の大きさは同じ）
  const w1 = await page.evaluate(() => document.querySelector('canvas.view').width);
  const css1 = await page.evaluate(() => document.querySelector('canvas.view').style.width);
  await page.locator('.stage').dblclick();
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.querySelector('canvas.view').width)).toBeGreaterThan(
    w1 * 2,
  );
  expect(await page.evaluate(() => document.querySelector('canvas.view').style.width)).toBe(css1);
});

test('スライダーは、動かしたときだけ右に「元に戻す」（↺）が出て、押すと初期値に戻る（溝の長さは変わらない）', async ({
  page,
}) => {
  await openWith(page);
  await tab(page, 'ライト');
  const reset = page.getByRole('button', { name: '露光量を元に戻す', exact: true });
  await expect(reset).toBeHidden();
  const input = page.getByLabel('露光量', { exact: true });
  const w0 = (await input.boundingBox()).width;
  await setSlider(page, '露光量', 1);
  await expect(reset).toBeVisible();
  await expect(reset).toHaveAttribute('title', '露光量を元に戻す');
  const box = await reset.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect((await input.boundingBox()).width).toBe(w0);
  expect(await page.evaluate(() => window.__temoto.state.adj.exposure)).not.toBe(0);
  await reset.click();
  await expect.poll(() => page.evaluate(() => window.__temoto.state.adj.exposure)).toBe(0);
  await expect(reset).toBeHidden();
  // ひらがなで終わる名前は「」でくくる（「明るくを元に戻す」と読まないように）
  await expect(
    page.getByRole('button', {
      name: '「暗い写真を明るく」を元に戻す',
      exact: true,
      includeHidden: true,
    }),
  ).toHaveCount(1);
});

test('スマホでは、拡大している間だけ隅に倍率と「戻す」が出て、押すと全体表示に戻る', async ({
  page,
}) => {
  await openWith(page);
  const fit = page.locator('.zoom-fit');
  await expect(fit).toBeHidden();
  await page.locator('.stage').dblclick();
  await expect(fit).toBeVisible();
  await expect(fit).toContainText('250%');
  await expect(fit).toContainText('戻す');
  await expect(fit).toHaveAttribute('aria-label', '全体表示に戻す（今 250%）');
  const box = await fit.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  await fit.click();
  await expect.poll(() => page.evaluate(() => window.__temoto.editor.zoom)).toBe(1);
  await expect(fit).toBeHidden();
});

test('文字・スタンプ・描画のタブはない（成人式の写真の仕上げに使わないので消した）', async ({
  page,
}) => {
  await openWith(page);
  for (const t of ['文字', 'スタンプ', '描画'])
    await expect(page.getByRole('tab', { name: t, exact: true })).toHaveCount(0);
  for (const t of ['おまかせ', '顔', 'フレーム'])
    await expect(page.getByRole('tab', { name: t, exact: true })).toHaveCount(1);
});

test('前に選んでいたタブがなくなっていても（描画・RAW 以外の写真での RAW）、写真を表示してフィルターのタブで開く', async ({
  page,
}) => {
  for (const saved of ['draw', 'text', 'raw']) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(URL0);
    await page.evaluate((t) => localStorage.setItem('temoto:tool', JSON.stringify(t)), saved);
    await openWith(page);
    await expect(page.getByRole('tab', { name: 'おまかせ', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('tab', { name: 'フィルター', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect((await viewMean(page)).reduce((a, b) => a + b)).toBeGreaterThan(30); // 写真が描かれている
    expect(errors, saved).toEqual([]);
    page.removeAllListeners('pageerror');
  }
});

test('フレーム: 枠と、余白で正方形にする', async ({ page }) => {
  await openWith(page);
  const w0 = await page.locator('canvas.view').evaluate((c) => c.width / c.height);
  await tab(page, 'フレーム');
  await page.getByRole('button', { name: '正方形 1:1' }).click();
  await page.waitForTimeout(150);
  const w1 = await page.locator('canvas.view').evaluate((c) => c.width / c.height);
  expect(w0).toBeGreaterThan(1.3);
  expect(Math.abs(w1 - 1)).toBeLessThan(0.01);
  await setSlider(page, '枠の太さ', 10);
  const f = await exportFile(page, { format: 'JPEG' });
  const [w, hh] = await imageSize(page, f.buf, 'image/jpeg');
  expect(w).toBe(hh);
});

test('保存して再読み込みしても編集が残る・プリセット・編集の貼り付け・まとめて書き出し・削除', async ({
  page,
}) => {
  await openWith(page);
  await tab(page, 'ライト');
  await setSlider(page, '露光量', 40);
  await tab(page, 'フィルター');
  await page.getByLabel('プリセットの名前').fill('明るめ');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.menu summary').click();
  await page.getByRole('button', { name: '編集をコピー' }).click();
  // 保存が終わるまで待ってから再読み込み（遅い CI では決め打ちの待ち時間では足りない）
  await expect.poll(() => savedExposures(page), { timeout: 15000 }).toContain(40);
  await page.reload();
  await expect(page.locator('.lib-item')).toHaveCount(1);
  await expect(page.locator('.lib-badge')).toContainText('編集済み');
  // 2枚目を追加して、コピーした編集を貼り付け
  await page.locator('#open-file').setInputFiles(await makePhoto(page, { w: 600, h: 900 }));
  await expect(page.locator('canvas.view')).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await expect(page.locator('.lib-item')).toHaveCount(2);
  await page.getByRole('button', { name: 'すべて選択' }).click();
  await page.getByRole('button', { name: '編集を貼り付け' }).click();
  await expect(page.locator('.lib-badge')).toHaveCount(2);
  // 1枚目を開くと露光量が残っている
  await page.locator('.lib-open').last().click();
  await page.waitForFunction(() => window.__temoto.editor?.L);
  expect(await page.evaluate(() => window.__temoto.state.adj.exposure)).toBe(40);
  // プリセットが使える
  await tab(page, 'フィルター');
  await expect(page.getByRole('button', { name: '明るめ', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '‹ 写真' }).click();
  // まとめて書き出し
  await page.getByRole('button', { name: 'すべて選択' }).click();
  await page.getByRole('button', { name: 'まとめて書き出し' }).click();
  const files = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  await page.getByRole('dialog').getByRole('button', { name: 'ダウンロード', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('2枚を書き出しました', { timeout: 15000 });
  expect(files).toHaveLength(2);
  await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).click();
  // 削除（確認つき）
  await page.getByRole('button', { name: '削除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '削除する' }).click();
  await expect(page.locator('.lib-item')).toHaveCount(0);
});

test('a11y: 編集画面（重大な違反なし）', async ({ page }) => {
  await openWith(page);
  const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
  const axe = await readFile(axePath, 'utf8');
  for (const t of ['フィルター', 'フレーム']) {
    await tab(page, t);
    await page.evaluate(axe); // CSP は script-src 'self' だが evaluate は CDP 経由なので注入できる
    const res = await page.evaluate(async () =>
      window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      }),
    );
    const serious = res.violations
      .filter((v) => ['serious', 'critical'].includes(v.impact))
      .map(
        (v) =>
          `${v.id}: ${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(' '))
            .join(' | ')}`,
      );
    expect(serious, `${t}: ${serious.join('\n')}`).toEqual([]);
  }
});

/** 表示中の写真の一部の「細かさ」（隣の画素との差の平均）。ぼけると小さくなる */
const detail = (page, [x0, y0, x1, y1]) =>
  page.evaluate(
    ([x0, y0, x1, y1]) => {
      const c = document.querySelector('canvas.view');
      const w = Math.floor(c.width * (x1 - x0));
      const hh = Math.floor(c.height * (y1 - y0));
      const d = c
        .getContext('2d')
        .getImageData(Math.floor(c.width * x0), Math.floor(c.height * y0), w, hh, {
          colorSpace: 'srgb',
        }).data;
      let s = 0;
      let n = 0;
      for (let y = 0; y < hh; y++)
        for (let x = 1; x < w; x++) {
          const i = (y * w + x) * 4;
          s += Math.abs(d[i] - d[i - 4]) + Math.abs(d[i + 1] - d[i - 3]);
          n++;
        }
      return s / n;
    },
    [x0, y0, x1, y1],
  );

test('画質: ハイライト-100で明るい所が濁らない・明瞭度-100で全体がぼけない・HSLは色の境目でも効く', async ({
  page,
}) => {
  await openWith(page);
  const ridge = [0.2, 0.3, 0.45, 0.65]; // 山の稜線と人物の周り
  const d0 = await detail(page, ridge);
  await tab(page, 'ライト');
  await setSlider(page, 'ハイライト', -100);
  await page.waitForTimeout(300);
  // 太陽（いちばん明るい所）が中間の灰色より暗くならない
  expect(lum(await viewMean(page, [0.76, 0.18, 0.8, 0.22]))).toBeGreaterThan(150);
  await setSlider(page, 'ハイライト', 0);
  await tab(page, 'ディテール');
  await setSlider(page, '明瞭度', -100);
  await page.waitForTimeout(300);
  expect(await detail(page, ridge)).toBeGreaterThan(d0 * 0.6);
  await setSlider(page, '明瞭度', 0);
  // 草（黄緑。イエローとグリーンの間の色）がグリーンの彩度で十分に変わる
  const grass = [0.05, 0.85, 0.2, 0.95];
  const [r0, g0] = await viewMean(page, grass);
  await tab(page, 'HSL');
  await page.getByRole('button', { name: 'グリーン' }).click();
  await setSlider(page, '彩度', -100);
  await page.getByRole('button', { name: 'イエロー' }).click();
  await setSlider(page, '彩度', -100);
  await page.waitForTimeout(300);
  const [r1, g1] = await viewMean(page, grass);
  expect(g1 - r1).toBeLessThan((g0 - r0) * 0.35);
});

test('枠と余白をつけても、書き出しは端末の上限（約1,670万画素）を超えない・メニューは選ぶと閉じる', async ({
  page,
}) => {
  await page.goto(URL0);
  await page.locator('#open-file').setInputFiles(await makePhoto(page, { w: 4032, h: 3024 }));
  await expect(page.locator('canvas.view')).toBeVisible({ timeout: 20000 });
  await page.waitForFunction(() => window.__temoto.editor?.L);
  await tab(page, 'フレーム');
  await setSlider(page, '枠の太さ', 10);
  await page.getByRole('button', { name: 'ストーリー 9:16' }).click();
  await openInfo(page);
  await expect(page.locator('.info')).toContainText('端末の上限に合わせて縮小');
  await closeInfo(page);
  const f = await exportFile(page, { format: 'JPEG' });
  const [w, hh] = await imageSize(page, f.buf, 'image/jpeg');
  expect(w * hh).toBeLessThanOrEqual(16_700_000);
  expect(Math.abs(hh / w - 16 / 9)).toBeLessThan(0.01);
  // メニュー
  await page.locator('.menu summary').click();
  await page.getByRole('button', { name: '編集をコピー' }).click();
  expect(await page.locator('.menu').evaluate((m) => m.open)).toBe(false);
  await page.locator('.menu summary').click();
  await page.locator('.stage').click({ position: { x: 4, y: 4 } }); // メニューの外（写真の場所の左上）を押す
  expect(await page.locator('.menu').evaluate((m) => m.open)).toBe(false);
});

test('大きな写真は高画質に縮めて開く（縞模様がつぶれない）・縮めたことと大きさを知らせる', async ({
  page,
}) => {
  await page.goto(URL0);
  // 約2,200万画素（上限の約1,670万画素を超える）。4画素ごとの白黒の縞
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 5760;
    c.height = 3840;
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#000';
    for (let i = 0; i < c.width; i += 8) x.fillRect(i, 0, 4, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  await openWith(page, {
    name: 'big.png',
    mimeType: 'image/png',
    buffer: Buffer.from(b64, 'base64'),
  });
  await expect(
    page.locator('.toast').filter({ hasText: '書き出しは元の大きさ（5760×3840）' }),
  ).toBeVisible();
  const { W, H } = await page.evaluate(() => ({
    W: window.__temoto.editor.W,
    H: window.__temoto.editor.H,
  }));
  expect(W * H).toBeLessThanOrEqual(16_700_000);
  expect(W).toBeGreaterThan(4900);
  // 縮めた元画像の縞: 平均は灰色のまま、行ごとの縞の濃淡が残っている（ギザギザに欠けたりしない）
  const st = await page.evaluate(() => {
    const b = window.__temoto.editor.base;
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 1;
    c.getContext('2d').drawImage(b, 1000, 1000, 400, 1, 0, 0, 400, 1);
    const d = c.getContext('2d').getImageData(0, 0, 400, 1, { colorSpace: 'srgb' }).data;
    let s = 0;
    let mn = 255;
    let mx = 0;
    for (let i = 0; i < d.length; i += 4) {
      s += d[i];
      mn = Math.min(mn, d[i]);
      mx = Math.max(mx, d[i]);
    }
    return { mean: s / 400, mn, mx };
  });
  expect(Math.abs(st.mean - 127)).toBeLessThan(20);
  expect(st.mx - st.mn).toBeGreaterThan(120);
});

test('美肌: 顔をタップすると、肌に似た色の背景は変えない・範囲を赤で表示できる', async ({
  page,
}) => {
  await page.goto(URL0);
  // ベージュの壁の前の、髪に囲まれた顔
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 800;
    const x = c.getContext('2d');
    x.fillStyle = 'rgb(222,196,166)';
    x.fillRect(0, 0, 1200, 800);
    x.fillStyle = 'rgb(35,25,22)';
    x.beginPath();
    x.arc(420, 400, 250, 0, 7);
    x.fill();
    x.fillStyle = 'rgb(228,182,158)';
    x.beginPath();
    x.arc(420, 400, 200, 0, 7);
    x.fill();
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  await openWith(page, {
    name: 'wall.png',
    mimeType: 'image/png',
    buffer: Buffer.from(b64, 'base64'),
  });
  const WALL = [0.8, 0.2, 0.95, 0.8];
  const FACE = [0.32, 0.45, 0.38, 0.55];
  const w0 = await viewMean(page, WALL);
  const f0 = lum(await viewMean(page, FACE));
  await tab(page, '美肌');
  await expect(page.getByText('肌の場所: 未選択')).toBeVisible();
  await tapAt(page, 0.35, 0.5);
  await page.waitForFunction(
    () =>
      window.__temoto.state.portrait.seeds.length === 1 &&
      window.__temoto.state.portrait.smooth === 50,
  );
  await skinDone(page);
  await expect(page.getByText('肌として選んだ場所: 1か所')).toBeVisible();
  // 描き直しが終わるのを待ってから測る（決まった時間だけ待つと、機械が混んでいるときに描き直しの前を測って落ちていた）
  await expect
    .poll(async () => lum(await viewMean(page, FACE)), { timeout: 10000 })
    .toBeGreaterThan(f0 + 2);
  const w1 = await viewMean(page, WALL);
  for (let c = 0; c < 3; c++) expect(Math.abs(w1[c] - w0[c])).toBeLessThan(1);
  // 範囲の表示: 顔だけが赤くなる
  await page.getByLabel('肌と判定した範囲を赤で表示').check();
  await skinDone(page);
  await expect
    .poll(
      async () => {
        const fr = await viewMean(page, FACE);
        return fr[0] - fr[1];
      },
      { timeout: 10000 },
    )
    .toBeGreaterThan(90);
  const wr = await viewMean(page, WALL);
  for (let c = 0; c < 3; c++) expect(Math.abs(wr[c] - w0[c])).toBeLessThan(1);
  // 別の道具に移ると、赤い表示は消える（保存される編集には入らない）
  await tab(page, 'ライト');
  await expect
    .poll(
      async () => {
        const f = await viewMean(page, FACE);
        return f[0] - f[1];
      },
      { timeout: 10000 },
    )
    .toBeLessThan(60);
  // 選び直す
  await tab(page, '美肌');
  await page.getByRole('button', { name: '選び直す' }).click();
  await page.waitForFunction(() => window.__temoto.state.portrait.seeds.length === 0);
});

test('写真加工アプリのような画面: 種類 → 項目を押すと、写真を大きく、下にその項目のスライダーだけ。✓ で戻り、✕ で取り消す', async ({
  page,
}) => {
  await openWith(
    page,
    await (async () => {
      await page.goto(URL0);
      return makePhoto(page, { w: 2400, h: 4000 });
    })(),
  ); // 縦長の写真（下のパネルの高さで大きさが変わる）
  const height = () =>
    page.locator('canvas.view').evaluate((c) => c.getBoundingClientRect().height);
  // はじめは項目の一覧（スライダーは出ていない）
  await expect(page.locator('.editor')).toHaveClass(/side-closed/);
  await page.getByRole('tab', { name: '顔', exact: true }).click();
  for (const t of ['美肌', '目元', 'リップ', '鼻筋', '歯', '目線'])
    await expect(page.getByRole('tab', { name: t, exact: true })).toBeVisible();
  await expect(page.locator('.editor')).toHaveClass(/side-closed/); // 種類を押しただけでは開かない
  const h0 = await height();
  await page.getByRole('tab', { name: '鼻筋', exact: true }).click();
  await expect(page.locator('.editor')).not.toHaveClass(/side-closed/);
  await expect(page.locator('.side-name')).toHaveText('鼻筋');
  await expect(page.locator('.stage-hint')).toHaveText('鼻をタップ');
  await expect(page.getByLabel('強さ', { exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '顔', exact: true })).toBeHidden(); // 種類・項目の列は隠れて、写真が大きく
  await expect.poll(height).toBeGreaterThanOrEqual(h0 - 40); // 下はスライダーだけなので、写真はほとんど小さくならない
  // ✓ で項目の一覧へ戻る
  await page.getByRole('button', { name: '完了' }).click();
  await expect(page.locator('.editor')).toHaveClass(/side-closed/);
  await expect(page.locator('.stage-hint')).toBeHidden();
  // ✕ は、その項目を開いてから変えたことを取り消す
  await page.getByRole('tab', { name: '部分', exact: true }).click();
  await page.getByRole('tab', { name: 'しわ取り', exact: true }).count(); // 顔の項目
  await page.getByRole('tab', { name: '顔', exact: true }).click();
  await page.getByRole('tab', { name: '美肌', exact: true }).click();
  await page.evaluate(() => {
    const E = window.__temoto.editor;
    E.state.adj.exposure = 30;
  });
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.locator('.editor')).toHaveClass(/side-closed/);
  expect(await page.evaluate(() => window.__temoto.state.adj.exposure)).toBe(0);
});

test('パソコンの画面: 左で種類を選ぶと、その中の項目とパネルが開く。✓ で閉じて写真が広くなる・右下で拡大縮小', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWith(
    page,
    await (async () => {
      await page.goto(URL0);
      return makePhoto(page, { w: 4000, h: 2400 });
    })(),
  ); // 画面より大きな写真（小さな写真は元の大きさより大きく表示しない）
  const width = () => page.locator('canvas.view').evaluate((c) => c.getBoundingClientRect().width);
  await page.getByRole('tab', { name: '調整', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'ライト', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'ライト' })).toBeVisible();
  // 前に使っていた項目（種類の中）に戻る
  await page.getByRole('tab', { name: 'カーブ', exact: true }).click();
  await page.getByRole('tab', { name: 'おまかせ', exact: true }).click();
  await page.getByRole('tab', { name: '調整', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'カーブ', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const w0 = await width();
  await page.getByRole('button', { name: '完了' }).click();
  await expect(page.locator('.editor')).toHaveClass(/side-closed/);
  await expect(page.getByRole('tab', { name: 'ライト', exact: true })).toBeVisible(); // 項目の列は出たまま
  // 拡大・縮小
  await page.getByRole('button', { name: '拡大', exact: true }).click();
  await expect(page.locator('.zoom-val')).toHaveText('125%');
  await page.getByRole('button', { name: /表示の大きさ/ }).click();
  await expect(page.locator('.zoom-val')).toHaveText('100%');
  expect(w0).toBeGreaterThan(100);
});

test.describe('はじめて使う端末', () => {
  test.use({ storageState: { cookies: [], origins: [] } }); // 設定なし
  test('調整・部分補正は最初は隠してあり、「表示する道具を選ぶ」で出せる（編集は残る）', async ({
    page,
  }) => {
    await openWith(page);
    const rail = page.locator('.rail [role=tab]');
    await expect(rail).toHaveText(['おまかせ', '顔', '部分', 'フレーム']);
    // 「ライト」を出す
    await page.locator('.menu summary').click();
    await page.getByRole('button', { name: '表示する道具を選ぶ…' }).click();
    const dlg = page.getByRole('dialog', { name: '表示する道具を選ぶ' });
    await dlg.getByLabel('ライト').check();
    await dlg.getByRole('button', { name: '決定' }).click();
    await expect(rail).toHaveText(['おまかせ', '顔', '調整', '部分', 'フレーム']);
    await rail.filter({ hasText: '調整' }).click(); // 中の項目が1つだけなら、すぐ開く
    await expect(page.locator('.side-name')).toHaveText('ライト');
    await setSlider(page, '露光量', 40);
    // また隠しても、編集は写真に残る
    await page.locator('.menu summary').click();
    await page.getByRole('button', { name: '表示する道具を選ぶ…' }).click();
    await dlg.getByLabel('ライト').uncheck();
    await dlg.getByRole('button', { name: '決定' }).click();
    await expect(rail).toHaveText(['おまかせ', '顔', '部分', 'フレーム']);
    expect(await page.evaluate(() => window.__temoto.state.adj.exposure)).toBe(40);
    // 全部隠そうとすると止める
    await page.locator('.menu summary').click();
    await page.getByRole('button', { name: '表示する道具を選ぶ…' }).click();
    for (const b of await dlg.getByRole('checkbox').all()) await b.uncheck();
    await dlg.getByRole('button', { name: '決定' }).click();
    await expect(page.locator('.toast').last()).toContainText('1つは表示');
    await dlg.getByRole('button', { name: 'すべて表示' }).click();
    await dlg.getByRole('button', { name: '決定' }).click();
    await expect(rail).toHaveCount(5);
  });

  test('スペシャリストモードをオンにすると、隠した道具も全部出る（オフで元に戻る・覚えている）', async ({
    page,
  }) => {
    await openWith(page);
    const rail = page.locator('.rail [role=tab]');
    await expect(rail).toHaveCount(4);
    await page.locator('.menu summary').click();
    await page.getByLabel('スペシャリストモード（隠した道具も全部出す）').check();
    await expect(rail).toHaveText(['おまかせ', '顔', '調整', '部分', 'フレーム']);
    await rail.filter({ hasText: '調整' }).click();
    await expect(page.locator('.items [role=tab]')).toHaveCount(7);
    // 再読み込みしても続く
    await page.reload();
    await page.locator('.lib-open').first().click();
    await page.waitForFunction(() => window.__temoto.editor?.L);
    await expect(rail).toHaveCount(5);
    // オフにすると隠した道具は消え、開いていた道具（調整）からフィルターに戻る
    await page.locator('.menu summary').click();
    await page.getByLabel('スペシャリストモード（隠した道具も全部出す）').uncheck();
    await expect(rail).toHaveCount(4);
    await expect(page.getByRole('tab', { name: 'おまかせ', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});

test('書き出し: スマホは画面をふさがずに裏で画像を作り、できていれば「写真アプリに保存」1 回で（押したその場で）共有メニューに渡す', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.canShare = (d) => !!d?.files?.length;
    // iPhone は、押してから時間がたつと共有メニューを開けない（押したことが続いているときだけ開ける）
    navigator.share = async (d) => {
      if (!navigator.userActivation.isActive)
        throw new DOMException('no activation', 'NotAllowedError');
      window.__shared.push({ name: d.files[0].name, type: d.files[0].type, size: d.files[0].size });
    };
  });
  await openWith(page);
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  const dlg = page.getByRole('dialog');
  const save = dlg.getByRole('button', { name: '写真アプリに保存' });
  // 開いただけでは、ポップアップで画面をふさがない（画質などを選べる）
  await expect(save).toBeEnabled();
  await expect(dlg).toContainText('用意ができました', { timeout: 20000 });
  await expect(page.locator('.prog-pop')).toBeHidden();
  await dlg.getByLabel('ファイル名').fill('mine');
  await save.click();
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(1);
  const f = (await page.evaluate(() => window.__shared))[0];
  expect(f.type).toBe('image/jpeg');
  expect(f.name).toBe('mine.jpg');
  expect(f.size).toBeGreaterThan(1000);
  // できる前に押したときは、丸い円で進み具合を出し、できたら円の下の「写真アプリに保存」で渡す
  await page.evaluate(() => {
    // 設定を変えてすぐ押す（まだできていない）
    const d = document.querySelector('dialog[open]');
    [...d.querySelectorAll('button')].find((b) => b.textContent === 'PNG（劣化なし）').click();
    [...d.querySelectorAll('.dlg-actions button')]
      .find((b) => b.textContent === '写真アプリに保存')
      .click();
  });
  expect(await page.evaluate(() => window.__shared.length)).toBe(1);
  const fin = page.locator('.prog-pop').getByRole('button', { name: '写真アプリに保存' });
  await expect(fin).toBeVisible({ timeout: 20000 });
  await fin.click();
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(2);
  expect((await page.evaluate(() => window.__shared))[1].type).toBe('image/png');
  await expect(page.locator('.prog-pop')).toBeHidden();
  // 閉じて同じ設定で開き直すと、作り直さずにすぐ渡せる
  await dlg.getByRole('button', { name: '閉じる' }).click();
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '写真アプリに保存' }).click();
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(3);
  await page.getByRole('dialog').getByRole('button', { name: 'JPEG', exact: true }).click(); // 次のテストのために戻す（設定は端末に残る）
});

test('書き出し: 写真アプリに保存できる端末では、1枚でもまとめてでもボタンは「写真アプリに保存」の 1 つだけ。まとめては全部を一度に渡す', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.canShare = (d) => !!d?.files?.length;
    navigator.share = async (d) => {
      window.__shared.push(d.files.map((f) => f.name));
    };
  });
  await openWith(page);
  const green = page.getByRole('dialog').locator('.dlg-actions button.primary');
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  await expect(green).toHaveText('写真アプリに保存');
  await expect(page.getByRole('dialog').locator('.dlg-actions button')).toHaveText([
    '閉じる',
    '写真アプリに保存',
  ]);
  await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).click();
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await page.locator('#open-file').setInputFiles(await makePhoto(page, { w: 600, h: 900 }));
  await expect(page.locator('canvas.view')).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await expect(page.locator('.lib-item')).toHaveCount(2);
  await page.getByRole('button', { name: 'すべて選択' }).click();
  await page.getByRole('button', { name: 'まとめて書き出し' }).click();
  await expect(green).toHaveText('写真アプリに保存');
  await expect(page.getByRole('dialog').locator('.dlg-actions button')).toHaveText([
    '閉じる',
    '写真アプリに保存',
  ]);
  await expect(page.getByRole('dialog')).toContainText('2枚の用意ができました', { timeout: 20000 });
  await green.click();
  await expect.poll(() => page.evaluate(() => window.__shared)).toHaveLength(1);
  const [names] = await page.evaluate(() => window.__shared);
  expect(names).toHaveLength(2);
  expect(names.every((n) => n.endsWith('_edit.jpg'))).toBe(true);
});

test('編集の見出し: 戻るボタンは矢印の絵だけ（「写真」の文字は出さない。名前は読み上げ用）', async ({
  page,
}) => {
  await openWith(page);
  await expect(page.locator('.ed-head .back')).toHaveText('');
  await expect(page.locator('.ed-head .back svg')).toBeVisible();
  await expect(page.getByRole('button', { name: '‹ 写真' })).toBeVisible();
});

test('スマホ: 長いダイアログでも決定のボタンが見え、写真一覧は写真があると見出しが小さく、選んだ写真の操作は下のバーに出る', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await openWith(page);
  await page.getByRole('button', { name: '書き出し', exact: true }).click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'ダウンロード', exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await page.locator('.menu summary').click();
  await page.getByRole('button', { name: '表示する道具を選ぶ…' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: '決定' })).toBeInViewport({
    ratio: 1,
  });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await expect(page.locator('.lib-head')).toHaveClass(/compact/);
  expect((await page.locator('.lib-head').boundingBox()).height).toBeLessThan(130);
  await page.locator('.lib-check').first().check();
  const bar = page.getByRole('toolbar', { name: '選んだ写真の操作' });
  const bb = await bar.boundingBox();
  expect(bb.y + bb.height).toBeGreaterThan(636); // 画面の下にくっついている
  expect(bb.height).toBeLessThan(160);
  await expect(bar.getByRole('button', { name: '選択をやめる' })).toBeVisible();
});

test('スマホの横向き: 写真は左、道具は右の列。項目を開くとスライダーが 3 本以上見え、写真も大きいまま', async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openWith(page);
  const box = (sel) => page.locator(sel).boundingBox();
  const stage = await box('.stage');
  const items = await box('.items');
  const rail = await box('.rail-box');
  expect(items.x).toBeGreaterThanOrEqual(stage.x + stage.width - 1); // 道具は写真の右
  expect(rail.x).toBeGreaterThanOrEqual(stage.x + stage.width - 1);
  expect(stage.height).toBeGreaterThan(300); // 写真の場所は画面の高さいっぱい（下に積むと 150px ほど）
  await openTool(page, 'ライト');
  const panel = await box('.panel');
  expect(panel.x).toBeGreaterThanOrEqual(stage.x + stage.width - 1);
  expect(panel.height).toBeGreaterThan(240);
  const shown = await page.locator('.panel input[type=range]').evaluateAll(
    (els) =>
      els.filter((el) => {
        const b = el.getBoundingClientRect();
        const p = el.closest('.panel').getBoundingClientRect();
        return b.top >= p.top && b.bottom <= p.bottom;
      }).length,
  );
  expect(shown).toBeGreaterThanOrEqual(3);
  await expect(page.getByRole('button', { name: '完了', exact: true })).toBeInViewport({
    ratio: 1,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(844);
  // 縦に戻すと、今までどおり下のシート
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  const p2 = await box('.panel');
  const s2 = await box('.stage');
  expect(p2.y).toBeGreaterThanOrEqual(s2.y + s2.height - 1);
});

test('写真一覧の見本は高画質（短い辺 720px）。前の版の小さい見本は、一覧を開くと編集を当てたまま作り直す', async ({
  page,
}) => {
  await page.goto(URL0);
  await page.locator('#open-file').setInputFiles(await makePhoto(page, { w: 2400, h: 1800 }));
  await page.waitForFunction(() => window.__temoto.editor?.L, null, { timeout: 30000 });
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await expect(page.locator('.lib-item')).toHaveCount(1);
  const size = () =>
    page.evaluate(async () => {
      const db = await import('/db.js');
      const [p] = await db.listProjects();
      const b = await createImageBitmap(p.thumb);
      return { w: b.width, h: b.height, v: p.thumbV, updated: p.updated };
    });
  const t1 = await size();
  expect(Math.min(t1.w, t1.h)).toBe(720);
  expect(t1.v).toBe(2);
  // 前の版の見本（長い辺 360px・目印なし）にして、モノクロの編集を入れておく
  await page.evaluate(async () => {
    const db = await import('/db.js');
    const [p] = await db.listProjects();
    const c = document.createElement('canvas');
    c.width = 360;
    c.height = 270;
    c.getContext('2d').fillRect(0, 0, 360, 270);
    const thumb = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
    const { thumbV, ...old } = p;
    old.state.adj.saturation = -100;
    await db.putProject({ ...old, thumb });
  });
  await page.reload();
  await expect.poll(async () => (await size()).v, { timeout: 20000 }).toBe(2);
  const t2 = await size();
  expect(Math.min(t2.w, t2.h)).toBe(720);
  expect(t2.updated).toBe(t1.updated); // 並び順（更新日時）は変えない
  // 画面の見本も新しくなり、編集（モノクロ）が当たっている
  await expect
    .poll(() => page.locator('.lib-open img').evaluate((img) => img.naturalWidth), {
      timeout: 10000,
    })
    .toBe(960);
  const [r, g, b] = await page.locator('.lib-open img').evaluate((img) => {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 30;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0, 40, 30);
    const d = x.getImageData(0, 0, 40, 10).data;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i];
      g += d[i + 1];
      b += d[i + 2];
    }
    return [r, g, b];
  });
  expect(Math.abs(b - r) / (b + r)).toBeLessThan(0.03); // 空が青くない（モノクロ）
});

test('写真一覧: スマホでは写真を 3 列に小さく敷き詰め、写真の右上の丸で選べる', async ({
  page,
}) => {
  await page.goto(URL0);
  const files = [];
  for (let i = 0; i < 4; i++)
    files.push({ ...(await makePhoto(page, { w: 600, h: 400 })), name: `p${i}.jpg` });
  await page.locator('#open-file').setInputFiles(files);
  await expect(page.locator('.lib-item')).toHaveCount(4, { timeout: 20000 });
  const boxes = await page
    .locator('.lib-open')
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  expect(new Set(boxes.slice(0, 3).map((b) => Math.round(b.top))).size).toBe(1); // 1 行目に 3 枚
  expect(boxes[3].top).toBeGreaterThan(boxes[0].bottom - 1); // 4 枚目は次の行
  expect(boxes[0].width).toBeLessThan(140);
  // 選ぶ丸は写真の中（右上）
  const pick = await page.locator('.lib-check').first().boundingBox();
  const b0 = boxes[0];
  expect(pick.x).toBeGreaterThan(b0.left);
  expect(pick.x + pick.width).toBeLessThanOrEqual(b0.right + 1);
  expect(pick.y).toBeGreaterThanOrEqual(b0.top - 1);
  expect(pick.y + pick.height).toBeLessThan(b0.top + b0.height / 2);
  // 丸を押すと選ばれ、選んでいる間は写真を押しても選ぶ・外す
  await page.mouse.click(pick.x + pick.width / 2, pick.y + pick.height / 2);
  await expect(page.locator('.lib-item').first()).toHaveClass(/selected/);
  await page.locator('.lib-open').nth(1).click();
  await expect(page.locator('.lib-item').nth(1)).toHaveClass(/selected/);
  await expect(page.getByText('2枚を選択中')).toBeVisible();
  await page.locator('.lib-open').first().click();
  await expect(page.locator('.lib-item').first()).not.toHaveClass(/selected/);
});

test('写真一覧: 写真を選んでいる間は、お知らせを下の選択バーの上に出す（重ねない）', async ({
  page,
}) => {
  await page.goto(URL0);
  const files = [];
  for (let i = 0; i < 3; i++)
    files.push({ ...(await makePhoto(page, { w: 600, h: 400 })), name: `p${i}.jpg` });
  await page.locator('#open-file').setInputFiles(files);
  await expect(page.locator('.lib-item')).toHaveCount(3, { timeout: 20000 });
  await page.locator('.lib-check').first().check();
  await page.evaluate(() => import('./lib.js').then((m) => m.toast('お知らせのテスト', 8000)));
  const t = page.locator('.toast', { hasText: 'お知らせのテスト' });
  await expect(t).toBeVisible();
  await page.waitForTimeout(300); // 出てくる動きが終わるまで
  const tb = await t.boundingBox();
  const bb = await page.locator('.lib-actions').boundingBox();
  expect(tb.y + tb.height).toBeLessThanOrEqual(bb.y);
});

test('幅 320px: 「アプリとして入れる」の見出しは 1 行のまま、「入れる」と × は下の行に（幅 390px では横に並ぶ）', async ({
  page,
}) => {
  for (const [w, below] of [
    [320, true],
    [390, false],
  ]) {
    await page.setViewportSize({ width: w, height: 700 });
    await page.goto(URL0);
    await page.evaluate(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      e.prompt = async () => {};
      e.userChoice = Promise.resolve({ outcome: 'dismissed' });
      dispatchEvent(e);
    });
    const card = page.locator('.install-card');
    const title = card.locator('b').first();
    await expect(title).toHaveText('アプリとして入れる');
    // 見出しは 1 行（字形で高さが変わっても、2 行なら行の高さの 2 倍近くになる）
    const lh = await title.evaluate(
      (e) =>
        parseFloat(getComputedStyle(e).lineHeight) ||
        parseFloat(getComputedStyle(e).fontSize) * 1.5,
    );
    expect((await title.boundingBox()).height).toBeLessThan(lh * 1.5);
    const tb = await card.locator('> div').first().boundingBox();
    const bb = await card.getByRole('button', { name: '入れる' }).boundingBox();
    if (below) expect(bb.y).toBeGreaterThanOrEqual(tb.y + tb.height - 1);
    else expect(bb.y).toBeLessThan(tb.y + tb.height);
  }
});

test('写真の情報: 「書き出す大きさ」の項目名は短く、「元の大きさのとき」は値の側に書く', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openWith(page);
  await openInfo(page);
  const dt = page.locator('dialog[open] .info dt', { hasText: '書き出す大きさ' });
  await expect(dt).toHaveText('書き出す大きさ');
  // 1 行（dt の箱は隣の値の高さに伸びるので、文字そのものの行の数を数える）
  expect(
    await dt.evaluate((e) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
    }),
  ).toBe(1);
  await expect(dt.locator('+ dd')).toContainText('元の大きさのとき');
  await closeInfo(page);
});

test('アプリとして入れられるブラウザでは、写真一覧に「アプリとして入れる」を出し、押すとブラウザの確認を出す', async ({
  page,
}) => {
  await page.goto(URL0);
  await expect(page.locator('.install-card')).toHaveCount(0);
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = async () => {
      window.__prompted = true;
    };
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    dispatchEvent(e);
  });
  const card = page.locator('.install-card');
  await expect(card).toContainText('アプリとして入れる');
  await card.getByRole('button', { name: '入れる' }).click();
  await expect.poll(() => page.evaluate(() => window.__prompted)).toBe(true);
  await expect(card).toHaveCount(0);
});

test('編集中にページが落ちても、読み込み直すと編集していた写真が編集したまま開く（ふつうに閉じたときは写真一覧）', async ({
  page,
}) => {
  await openWith(page);
  await tab(page, 'ライト');
  await setSlider(page, '露光量', 40);
  await expect.poll(() => savedExposures(page), { timeout: 15000 }).toContain(40);
  // ページが落ちたとき（iPhone でメモリが足りないとき）は pagehide が来ない。来なかったことにする
  await page.evaluate(() =>
    addEventListener('pagehide', () =>
      localStorage.setItem('temoto:editing', JSON.stringify(window.__temoto.editor.id)),
    ),
  );
  await page.reload();
  await page.waitForFunction(() => window.__temoto?.editor?.L);
  expect(await page.evaluate(() => window.__temoto.state.adj.exposure)).toBe(40);
  // ふつうに読み込み直したときは写真一覧
  await page.evaluate(() => localStorage.removeItem('temoto:resumedAt'));
  await page.reload();
  await expect(page.locator('.lib-item')).toHaveCount(1);
  expect(await page.evaluate(() => !!window.__temoto.editor)).toBe(false);
});

test('進み具合のポップアップは、% や説明の文が変わっても大きさが変わらない', async ({ page }) => {
  await openWith(page);
  const sizes = await page.evaluate(() => {
    const e = document.querySelector('.hq-status');
    e.hidden = false;
    const out = [];
    for (const [p, t] of [
      [1, 'ノイズ除去と明るさ補正… 残り99%'],
      [42, 'ノイズ除去と明るさ補正… 残り58%'],
      [100, 'ブレ補正… 残り0%'],
      [7, 'ノイズ除去と明るさ補正・ブレ補正・顔 AI… 残り93%'],
    ]) {
      e.querySelector('.ring-num').textContent = `${p}%`;
      e.querySelector('.hq-status > span').textContent = t;
      const r = e.getBoundingClientRect();
      out.push([Math.round(r.width), Math.round(r.height)]);
    }
    e.hidden = true;
    return out;
  });
  for (const s of sizes) expect(s).toEqual(sizes[0]);
});

/** 端末内（IndexedDB）に記録を直接書く（壊れた記録・前の版の記録の代わり）。blobs の値が base64 の文字なら画像の Blob にする */
function putRecords(page, projects, blobs = []) {
  return page.evaluate(
    ([projects, blobs]) =>
      new Promise((res, rej) => {
        const r = indexedDB.open('temoto-photo');
        r.onsuccess = () => {
          const t = r.result.transaction(['projects', 'blobs'], 'readwrite');
          for (const p of projects) t.objectStore('projects').put(p);
          for (const [k, v] of blobs)
            t.objectStore('blobs').put(
              typeof v === 'string'
                ? new Blob([Uint8Array.from(atob(v), (c) => c.charCodeAt(0))], {
                    type: 'image/jpeg',
                  })
                : v,
              k,
            );
          t.oncomplete = () => {
            r.result.close();
            res();
          };
          t.onerror = () => rej(t.error);
        };
        r.onerror = () => rej(r.error);
      }),
    [projects, blobs],
  );
}

test('写真一覧: 見本が壊れた・ない写真があっても一覧を出し、見本を作り直す。撮影日時などが数の型の Exif でも「情報」を開ける', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openWith(page);
  await page.getByRole('button', { name: '‹ 写真' }).click();
  const photo = await makePhoto(page, { w: 600, h: 400 });
  await putRecords(
    page,
    [
      {
        id: 'odd1',
        name: '見本が壊れた写真',
        thumb: 'not a blob',
        w: 600,
        h: 400,
        type: 'image/jpeg',
        state: 'garbage',
        created: 1,
        updated: 1,
        exif: {
          make: 7,
          model: 'Cam',
          date: 5,
          lens: 0.5,
          fNumber: 'x',
          gps: { lat: 'a', lon: 1 },
        },
      },
    ],
    [['odd1', photo.buffer.toString('base64')]],
  );
  await page.reload();
  await expect(page.locator('.lib-item')).toHaveCount(2);
  // 見本は、元の写真から作り直す
  const odd = page.getByRole('button', { name: '見本が壊れた写真を編集' });
  await expect
    .poll(() => odd.locator('img').evaluate((img) => (img.hidden ? 0 : img.naturalWidth)), {
      timeout: 15000,
    })
    .toBeGreaterThan(0);
  await expect(odd.locator('.lib-noimg')).toHaveCount(0);
  await odd.click();
  await page.waitForFunction(() => window.__temoto.editor?.L);
  await openInfo(page);
  await expect(page.locator('.info')).toContainText('Cam');
  await expect(page.locator('.ok-note')).toBeVisible();
  await closeInfo(page);
  // 前の版で選んでいた道具が「情報」（今は道具ではない）のままでも開ける
  await page.evaluate(() => localStorage.setItem('temoto:tool', '"info"'));
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await odd.click();
  await page.waitForFunction(() => window.__temoto.editor?.L);
  await openInfo(page);
  await expect(page.locator('#proj-name')).toHaveValue('見本が壊れた写真');
  expect(errors).toEqual([]);
});

test('端末の空きが足りないとき: 作り直せる仕上げの保存を消して写真を入れる。それでも入らなければ、空きが足りないと知らせる', async ({
  page,
}) => {
  await page.addInitScript(() => {
    // 空きが足りないふり（'until-freed': 仕上げの保存（hq:）を消すまで、'always': ずっと、写真・編集を書けない）
    window.__full = 'off';
    const put = IDBObjectStore.prototype.put;
    const del = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.put = function (...a) {
      if (window.__full !== 'off' && this.name === 'projects')
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return put.apply(this, a);
    };
    IDBObjectStore.prototype.delete = function (k) {
      if (window.__full === 'until-freed' && k instanceof IDBKeyRange && k.lower === 'hq:')
        window.__full = 'off';
      return del.call(this, k);
    };
  });
  await openWith(page);
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await putRecords(
    page,
    [],
    [
      ['hq:old', new Blob(['x'])],
      ['stage:old', new Blob(['x'])],
    ],
  );
  await page.evaluate(() => {
    window.__full = 'until-freed';
  });
  await page
    .locator('#open-file')
    .setInputFiles({ ...(await makePhoto(page, { w: 600, h: 400 })), name: 'second.jpg' });
  await page.waitForFunction(() => window.__temoto.editor?.proj?.name === 'second');
  const keys = await page.evaluate(
    () =>
      new Promise((res) => {
        const r = indexedDB.open('temoto-photo');
        r.onsuccess = () => {
          const q = r.result.transaction('blobs').objectStore('blobs').getAllKeys();
          q.onsuccess = () => {
            res(q.result);
            r.result.close();
          };
        };
      }),
  );
  expect(keys).not.toContain('hq:old');
  expect(keys).not.toContain('stage:old');
  // それでも足りないときは、写真が壊れているのではなく、空きが足りないと知らせる
  await page.getByRole('button', { name: '‹ 写真' }).click();
  await page.evaluate(() => {
    window.__full = 'always';
  });
  await page
    .locator('#open-file')
    .setInputFiles({ ...(await makePhoto(page, { w: 600, h: 400 })), name: 'third.jpg' });
  await expect(page.locator('.toast')).toContainText('端末の空きが足りない');
  await expect(page.locator('.toast')).not.toContainText('読み込めませんでした');
  await page.evaluate(() => {
    window.__full = 'off';
  });
  await page.reload();
  await expect(page.locator('.lib-item')).toHaveCount(2);
});
