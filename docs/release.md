# ドパ素数大富豪の公開手順

## 公開範囲

- [GitHub Pages](https://greenplus.github.io/dopa/) は `main` ブランチの `/docs` を配信します。表紙から「対人・レート戦」「CPU練習」を選ぶと、同じページ内に `play.html` を表示します。CPU練習は対戦サーバーのメンテナンス中も利用できます。旧 `practice.html` は練習画面へ案内します。ローカル確認用の単独HTMLは `outputs/` 内だけに生成します。
- Railwayの専用プロジェクト `dopa` で[対戦版](https://dopa-production-e566159d.up.railway.app/)と[API](https://dopa-production-e566159d.up.railway.app/api/health)を同じホストから配信します。コードの発行・復元には同じ対戦サーバーを使用してください。
- プレイヤーの情報はGitの管理対象外です。引き継ぎコード、DB、セッション情報、対戦ログは公開しないでください。

## Railway

1. 新規プロジェクトのサービスに `greenplus/dopa` の `main` を接続します。ルートはリポジトリ直下です。DockerfileがNode.js 24で `node server.mjs` を起動します。ポートはRailwayの `PORT` を使用します。
2. 専用Volumeをサービスに追加し、マウント先を `/app/data` とします。アプリは `RAILWAY_VOLUME_MOUNT_PATH` を自動で読みます。独自に指定する場合は `DOPA_DATA_DIR=/app/data` を同じ場所に合わせてください。公開前に必ず永続化を確認します。
3. 1プロセスで運用します。ヘルスチェックは `/api/health` です。Settings の Networking から公開ドメインを生成します。対戦画面、ヘルスチェック、4種のCPUが取得できることを確認します。
4. 公開ドメインを `docs/online.json` の `url` にHTTPSで設定し、`node build.mjs` を実行します。`docs/play.html`、`docs/game.js`、`docs/game.css`、`docs/volt.svg` が生成されます。サーバー側の接続設定を先に確認し、生成物をコミットした後にPagesの両モードを確認します。

PagesからのAPI接続は `https://greenplus.github.io` のオリジンに限定しています。直通版のCookieとは別に、公式ページ専用の分割Cookieを使用します。保存できない場合はタブ内の接続情報に切り替わります。どちらの入口でも同じSQLiteと待機列を使用します。

## 更新時の確認

対戦サーバーを更新する際は、Railwayの `dopa` サービスの Deployments で目的のコミットが稼働したことを確認してください。自動反映されない場合は Settings → Source → Upstream Repo → Check for updates を確認します。Pagesのファイルだけを更新する場合も、自動デプロイの設定によってはサーバーが再起動します。

```sh
node --test tests/*.test.mjs
node build.mjs
node tests/browser.cjs
node tests/pages.cjs
node tests/clock.cjs
node tests/tablet.cjs
```

最後の4つのテストはPlaywrightとChromeがある環境で、ローカルで実行します。サーバー更新で進行中の対局と待機列はリセットされます。対局のない時間を選び、更新後に戦績・コード復元を確認してください。CPU評価と集計、バックアップの詳細は[アカウント管理](accounts.md)にあります。

[Railwayの永続ボリューム](https://docs.railway.com/volumes)・[ヘルスチェック](https://docs.railway.com/deployments/healthchecks)
