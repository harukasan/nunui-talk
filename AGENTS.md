# AGENTS.md

AIエージェント（Claude Code、Codex、Gemini CLIなど）がこのリポジトリで作業する際のガイドです。全体像は [README.md](README.md)、各部の詳細は [firmware/README.md](firmware/README.md)、[gateway/README.md](gateway/README.md)、[server/README.md](server/README.md)、[speaker-identification/README.md](speaker-identification/README.md) を参照してください。

## 構成

| パス | 内容 | 言語 |
| --- | --- | --- |
| `firmware/` | ぬい本体のファームウェア（ESP-IDF v5.5.5 + R2P2-ESP32 + PicoRuby） | C/C++、Ruby（PicoRuby） |
| `firmware/app/` | デバイス上で動くRubyコード | PicoRuby |
| `server/` | Cloudflare WorkersのAPIサーバー | TypeScript |
| `speaker-identification/` | 声の特徴を計算するCloudflare Worker（話者推定）。サーバーからサービスバインディングで呼び出す | TypeScript |
| `gateway/` | パソコンのUSBにつないだAtomS3Uで、ぬいの通信を中継するゲートウェイ。AtomS3Uのファームウェア（ESP-IDF + R2P2-ESP32 + PicoRuby）と、パソコン側のプログラム（`gateway/mrbgems/nunui-gateway/`） | C、Ruby（PicoRuby） |
| `common/` | ほかのファームウェアからも使える、このリポジトリで書いたコード（mrbgem、ESP-IDFのコンポーネント） | C、Ruby（PicoRuby） |
| `vendor/` | 外部から取り込んだもの。R2P2-ESP32（サブモジュール。PicoRubyを含む）と、それに当てるパッチ（`vendor/patches/`） | C/C++、Ruby |
| `server/src/prompts/` | LLMに渡すキャラクター設定・体の構成・デバイスAPI仕様 | Markdown |
| `tools/` | 開発・動作確認用スクリプト（会話の確認、録音、回路図からの表生成など） | sh、Ruby、JavaScript |
| `tools/wake-word/` | ウェイクワードのモデルを作る道具（サンプルの生成、実機での録音、学習、評価） | Python |
| `docs/hardware/` | 基板と配線の資料 | Markdown |

## テストとビルド

変更対象に応じて以下を実行し、コマンドと結果をPRの「検証」に記載します。

| 変更対象 | コマンド |
| --- | --- |
| `server/` | `cd server && pnpm test && pnpm run typecheck && pnpm run lint`（`pnpm test`はPicoRubyのWasmをビルドしてからテストするため、リポジトリの直下での`rake setup`とemsdkが必要。[server/README.md](server/README.md)の「PicoRubyのWasmのビルド」を参照） |
| `speaker-identification/` | `cd speaker-identification && pnpm test && pnpm run typecheck && pnpm run lint` |
| 長期記憶の読み書き（`server/src/models/memory/`）、`server/src/prompts/`、`LLM_MODEL`、LLMに渡すツール | 上に加えて`cd server && pnpm run eval:memory`（本物のモデルに質問する。`OPENAI_API_KEY`が要り、費用がかかる。キーがない環境では「未検証」に書く） |
| `server/src/models/wiki/`、`server/src/jobs/wiki/`、`server/src/prompts/wiki.md`、`WIKI_MODEL` | `server/`の確認に加えて`cd server && pnpm run eval:wiki`（本物のモデルでページをつくる。`OPENAI_API_KEY`が要り、費用がかかる。キーがない環境では「未検証」に書く） |
| `firmware/app/`、`vendor/patches/picoruby/`の`wifi_connect.rb`の変更 | `cd firmware && rake test`（CRuby上でハードウェアをスタブ化して実行。リポジトリの直下で`rake setup`をしていなければ、`wifi_connect.rb`のテストは飛ばす） |
| `firmware/mrbgems/picoruby-nunui-mma8451q/src/read.c`、`firmware/components/nunui/tone_core.c`、`tone_listener.c`、`mic_filter.c`、`mic_decimator.c`、`wake_audio.c`、`common/components/nunui-espnow/`、`vendor/patches/picoruby/0002-ssl-timeout-and-reason.patch` | `cd firmware && rake test:c`（ESP-IDFに依存しないCの部分と、スタブで代わりができる部分をホストのCコンパイラで実行。先に`rake setup`が必要） |
| `firmware/` と `common/` のC/C++・`build_config`、`vendor/` のパッチ | `cd firmware && rake build`（ESP-IDF環境が必要。`build_config`や`mrbgems/`の変更時は事前に `rake clean_picoruby`。しないとビルドは通っても古いmrbgemのまま動くことがある） |
| `gateway/mrbgems/nunui-gateway/`、`gateway/build_config/nunui-gateway.rb` | `cd gateway && rake host && rake test`（Linuxのみ。事前にリポジトリの直下で`rake setup`。passtが無ければ、本物のpasstを使うテストだけ飛ばす） |
| `gateway/app/`、`gateway/mrbgems/picoruby-nunui-gateway/mrblib/`、`gateway/components/nunui-gateway/`の`ether.c`と`relay.c`、`gateway/Rakefile`の`rake install`と`rake install_tray`、`gateway/systemd/`、`gateway/tray/` | `cd gateway && rake test`（CRubyとホストのCコンパイラで、ハードウェアをスタブ化して実行。パソコン側のプログラムをビルドしていなければ、そのテストは飛ばす。`gateway/tray/`のテストには、システムのPythonのPyGObjectが要る） |
| `gateway/`のC（`mrbgems/nunui-gateway/`を除く）・`mrbgems/picoruby-nunui-gateway/`・`build_config/xtensa-esp-atoms3u.rb`・`sdkconfig.defaults` | `cd gateway && rake build`（ESP-IDF環境が必要。`build_config`や`mrbgems/`の変更時は事前に`rake clean_picoruby`） |
| `tools/stub/device.rb` | `cd server && pnpm test`（シミュレーターのテスト`server/test/simulate.test.ts`が、このスタブを使う） |
| `server/wasm/` | `cd server && pnpm test`（`server/wasm/build-test.sh`で`build.sh`をスタブで試してから、`build.sh`でビルドし直してテストする） |
| `tools/wake-word/` | `cd tools/wake-word && python -m unittest`（サンプルの言葉の割り振りと、学習に入れるクリップの選び方。学習や実機は要らない） |
| `tools/make-ds-key.py` | `python3 tools/test/make_ds_key_test.py`（Pythonの `cryptography` が必要。ESP-IDFのPython環境に含まれます） |

ツールのバージョンは [mise.toml](mise.toml) で固定しています（Node 24、pnpm、Python 3.13）。

実機での動作確認（書き込み、発話、タップ、ペンライト、リレーボードなど）はAIでは実施できないため、必要な確認事項をPRの「未検証」に具体的に記載します。

実機がUSBで接続されている環境では、書き込み後に`tools/selftest.sh`で自己診断を実行し、出力をPRの「検証」に記載します（項目は [firmware/README.md](firmware/README.md#自己診断selftest) を参照）。自己診断で確認できない項目（タップ、ウェイクワードの聞き取り、ペンライトなど）は引き続き「未検証」に記載します。

## 連動して更新するファイル

以下のファイルは内容が連動しているため、片方を変更した際はあわせて更新します。

- `firmware/app/lib/nui/device.rb`（デバイスAPI）を変更した場合: `server/src/prompts/device-api.md`、`tools/stub/device.rb`
- 部品・配線・実測値（`docs/hardware/`）を変更した場合: `server/src/prompts/body.md`
- `server/migrations/`（D1のスキーマ）を追加した場合: `docs/database.md`
- 依存（サブモジュール、`firmware/main/idf_component.yml`、`gateway/main/idf_component.yml`、`server/package.json`、`speaker-identification/package.json`、vendorコード）を追加・変更した場合: `CREDITS.md`

## 公開リポジトリでの注意事項

このリポジトリは公開リポジトリです。以下の情報はコミットおよびPR本文に含めません。

- 本番のドメイン、Cloudflare Accessのチームドメイン・AUD、IPアドレス、MACアドレス、`Machine.unique_id` の値（例示には `example.com` やプライベートIPを使用。本番の値はデプロイ時に環境変数で渡します。詳細は [server/README.md](server/README.md#デプロイ) を参照）
- APIキー、クライアント証明書・秘密鍵、`.dev.vars`、`wifi.yml`、`nui.json`
- 録音・TTSの音声ファイル、学習用データ（ウェイクワードのモデルを同梱する場合は、公開可能なデータのみで学習したものに限ります）
- 個人のメールアドレス

## 記述ルール

- ドキュメント（`README.md`、`docs/`、`AGENTS.md`）およびPR・コミットメッセージは日本語で書きます。`CREDITS.md` と `LICENSE` は英語とします。
- コード内のコメントは英語で書きます。
- カタカナで書くのが一般的な技術用語は、漢字やひらがなの言葉に置きかえず、カタカナで書きます。間違いやすい例は次のとおりです。図表の「表」や「Wasm版」のように、日本語でふつうに使う意味のときはそのままです。

  | 書き方 | 使わない言葉 |
  | --- | --- |
  | テーブル（データベース） | 表 |
  | ブランチ | 枝 |
  | バージョン | 版 |
  | エンドポイント | 入口 |
  | プロトコル | 決まり |

- 「正本」は使いません。本来は、原本と同じ効力をもつ公的な写しなどを指す言葉です。「ここを見れば正しい内容がわかる」という意味では、何のことかを具体的に表す次の言葉を選びます。食い違ったときにどちらに合わせるかを伝えたいときは、「食い違うときは、コードに合わせて文書を直します」のように、そのまま書きます。

  | 言葉 | 指すもの | 例 |
  | --- | --- | --- |
  | 定義 | 形や値を決めているコード、SQL、設定 | ビルドに入れるgemの定義は`firmware/build_config/`にあります |
  | 仕様 | 動作や形式の取り決め | ぬいRPCの仕様は`docs/rpc.md`にあります |
  | 生成元 | 変換や自動生成のもとになるファイル | 部品表の生成元はKiCadの回路図です |
  | 保存先 | データを保管している場所 | わざの保存先はD1です |
  | 原文 | 要約や翻訳をする前の文 | 引用するときは、要約ではなく原文を確かめます |

- 既存のコードスタイルに合わせ、依頼されていない整形や大規模な書き換えは行いません。
- AIエージェント向けのガイドは `AGENTS.md` に一本化し、`CLAUDE.md` と `GEMINI.md` は `@AGENTS.md` で参照するのみとします（複数ツール間での二重管理を避けるため）。

## コミット

- 1行目は日本語で変更内容を簡潔に書きます（例: `PRテンプレートを追加する`）。補足が必要な場合は2行目を空行とし、3行目以降に理由や背景を書きます。
- 作者のメールアドレスにはGitHubのnoreplyアドレスを使用します。
- コミッターは変更しません。Claude Code on the webの環境はClaudeの鍵でコミットに署名するため、コミッターをClaude以外にするとGitHubで「Unverified」になります。作者は `.claude/hooks/set-commit-author.sh`（SessionStartフック）がセッションの所有者に設定します。
- `Co-Authored-By` トレーラーは記載してかまいませんが、セッションへのリンク（`Claude-Session:` など）は含めません。

## プルリクエスト

[.github/pull_request_template.md](.github/pull_request_template.md) の見出しに沿って記載します。

- **目的**: 背景・課題と、このPRで実現すること
- **変更内容**: 変更点の概要。設定名・環境変数・API・ファイルパスを変更した場合は変更前後を明記する
- **決定事項**: 設計・仕様・運用上の決定事項（採用した方針、理由、見送った案など）と、その要点。このうち重要で、かつコードを読んでも自明ではないものは、マージ後も参照できるよう関連するドキュメント（`README.md`、`firmware/README.md`、`server/README.md`、`docs/`、`AGENTS.md` など）に記載し、PR本文からリンクする。PR本文では相対パスのリンクは開けないため、`https://github.com/harukasan/nunui-talk/blob/<コミットハッシュ>/<パス>#<見出し>` の形式でリンクする。決定事項だけをまとめる専用のファイルやディレクトリは作らない
- **検証**: 実際に実行したコマンド・方法と結果のみを記載する。未実施の項目（実機確認など）は「未検証」に分け、推測（「〜のはず」など）は書かない
- **レビューで確認してほしい点**: 懸念点、影響範囲が大きい箇所、挙動が変わるケースなど
- **マージ後の作業**: デプロイ、ファームウェアの書き込み、`rake setup`、設定やsecretの更新など、マージ後に手動で行う作業

### 運用ルール

- 1つのPRには1つの目的とし、このPRの変更に関係しない内容（無関係な修正、未マージの別ブランチ・別PRにしかない機能やファイル・コマンドへの言及など）は含めません。
- 作業が数日にわたりそうな場合のみDraft PRとして作成します。それ以外は通常のPRとして作成します。
- PR本文にAIセッションやチャットスレッドへのリンクは含めません。
- PR本文には、ベースブランチと比べた最終的な変更だけを書きます。作業途中で試してやめたことや、レビューを受けて変えた経緯など、最終的な差分に含まれない内容は書きません。必要であればPRコメントに書きます。PRを更新したときは、本文も最終的な差分に合わせて書き直します。
- マージ方法は原則としてマージコミットを使用します。コミットがそのまま履歴に残るため、レビュー前にコミットを整理し、1つのコミットには1つの変更をまとめ、コミットメッセージだけで内容がわかるようにします。
- コミットを整理するために、PRのブランチへ `git push --force-with-lease` してかまいません。`--force-with-lease` を付けない force push と、`main` への force push はしません。

## Review guidelines

- レビューコメントは日本語で書きます。
- バグ、セキュリティ上の問題、既存機能への影響を重点的に確認します。
- N+1クエリなどの不要な処理がないか確認します。`firmware/app/` のRubyコードでは、mruby VMで遅く、ヒープも消費するブロック（`each`、`select`、`times` など）を、頻繁に実行される経路で使っていないか確認します。
- `firmware/app/` のRubyコードが、デバイスのビルド（`firmware/build_config/`）に含まれないメソッドを使っていないか確認します。`rake test` はCRuby上で動くため、この誤りを検出できません。
- `firmware/` のC/C++コードにはほとんど自動テストがないため、メモリの扱いやタスクの間の競合などを重点的に確認します。
- サーバーとファームウェアは別々に更新するため、両者の間のAPIやメッセージの形式を変える変更では互換性を確認します。
- テストの不足と、「連動して更新するファイル」の更新漏れを指摘します。
- 指摘には、できるだけ修正コードの例を添えます。好みの違いにすぎない指摘はしません。
- 「公開リポジトリでの注意事項」に挙げた情報の混入はP0として扱います。デバイスにないメソッドの使用、頻繁に実行される経路でのブロックの使用、サーバーとファームウェアの互換性が崩れる変更、連動するファイルの更新漏れ、テストの不足はP1として扱います。
