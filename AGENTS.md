# AGENTS.md

## アプリの概要
写真を端末の外に出さずに編集できる写真編集 Web アプリ（てもとフォト）。アップロードもアカウントも要らず、ブラウザの中で処理する。

## 技術構成と Node のバージョン
- ビルドの要らない素の HTML／JavaScript（WebGL・Web Worker・WASM）。テストは Playwright 1.56.1 と `node --test`。公開は GitHub Pages（`pages.yml`）
- Node は今 22（CI は 22）。規格は Node 24（`.nvmrc` に `24`）。切り替えは、古いライブラリが 24 で動くかを確かめてから別の作業で行う。

## セットアップ・テスト・ビルド
```sh
npm install
npx playwright install chromium   # 初回だけ
npm test                          # セキュリティチェック・単体テスト・画面のテスト
npm run unit                      # 単体テストだけ
npm run serve                     # http://localhost:4173
```

## PRの作り方
- Anthropic 公式の `commit-commands` プラグインの `/commit-push-pr`（コミット・push・PR 作成を一度に行う）で作る。使うには `gh` の認証済みと、`git remote origin` の設定が必要。
- ブランチ名は「種類/短い説明」（`feat/` `fix/` `docs/` `chore/`）。AI が作る `claude/` と `codex/` もそのまま使ってよい。
- コミット文は日本語で、先頭に種類を付ける（例：`feat: ○○を追加`、`fix: ○○を直す`）。種類のあとのコロンは半角 `:`。
- CI が通ると PR を自動でマージするワークフロー（`.github/workflows/auto-merge.yml`）がある。

## ローカルで確かめてから push する
- 変更は、まず上の手順でローカルで動かして確かめてから push する。ローカルで確かめられないときは、push の前にユーザーに伝えて、どうするか聞く。
- 本番のデータベース・本番の設定（環境変数など）・本番へのデプロイを、確かめる目的で直接さわらない。
- ローカル開発では `.env` 系のファイルを使ってよい。値は commit しない（`.env.example` にはキー名だけを書く）。本番の値は各サービスの管理画面に置く。
- 作業の終わりに、ローカルで何を確かめたか（動かしたコマンドと結果）を伝える。

## My海馬（作業の記録）

このアプリの記録は、GitHub の `mamamaki12/my-kaiba-ai`（Obsidian の保管庫）の `20_開発/進行中/temoto-photo/` にある（アーカイブに移したら `20_開発/アーカイブ/temoto-photo/`）。

- 作業を始める前に、そのフォルダーの `概要.md` を読む。
- 作業が一区切りしたら（push した・プルリクエストを作った）、記録を更新して my-kaiba-ai の main に push する。ユーザーに毎回頼まれなくてよい。
- 細かい手順は my-kaiba-ai の `AGENTS.md` の「アプリのリポジトリから使うとき」に従う。
