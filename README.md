# nunui-talk

PicoRubyで動く「はなせるぬい」nunui（ぬぬい）のファームウェアとサーバー。

ぬいの頭をぽんとたたくか、「ぬぬい、きいて」と話しかけると、ぬいが聞き取りを始める。ぬいはマイクの音をサーバーに流し、サーバーが次の処理をして結果を返す。

1. OpenAIの`gpt-transcribe`で文字起こしをする
2. LLMでぬいのセリフと、デバイスで実行するPicoRubyのコードを生成する

ぬい（[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)を載せた本体基板、R2P2-ESP32上のPicoRuby）は、セリフを音声合成LSI（ATMC071）でしゃべり、返ってきたコードを実行する。

```mermaid
flowchart LR
  nunui["nunui<br>M5Stamp S3Bat + PicoRuby"]
  relay["リレーボード"]
  worker["Cloudflare Workers"]
  subgraph openai["OpenAI"]
    stt["gpt-transcribe"]
    llm["LLM<br>Structured Outputs"]
  end
  nunui -- "PCM<br>WebSocket + mTLS" --> worker
  worker -- "transcript, speech, code" --> nunui
  worker --> stt
  worker --> llm
  nunui -- "ESP-NOW" --> relay
```

ファームウェアでできること（くわしくは[firmware/README.md](firmware/README.md)）:

- 頭のタップ（加速度センサー）か、ウェイクワード「ぬぬい、きいて」（microWakeWord）で話し始める。話し終わりはサーバーが聞き分け、うるさい場所では2回目のタップで区切る
- しゃべっている途中にたたくと、止めて次の聞き取りを始める
- 生成されたコードは、`say`、`listen`、`ask`、`think`などでぬいの体（声、マイク、手のペンライトなど）を使う
- Wi-Fiが切れても、電源を入れ直さずにつなぎ直す。切れている間にたたくと、つながっていないことを言う
- ESP-NOWで、ぬいの声をリレーボード（予備の本体基板）にも送り、同時にしゃべらせる

## プロジェクトについて

PicoRubyが動くマイコンを内蔵したぬいぐるみ「IoTぬい」を作っている。導電糸で配線とタッチセンサの電極を兼ね、マグネット接点でペンライトなどのアクセサリーを着脱する。リモートのLLMが生成したRubyコードをマイコンで動かして、ぬいに自律的なふるまいをさせる。

対象のハードウェアは、[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)を載せた自作の本体基板。ハードウェアの資料は[docs/hardware/](docs/hardware/)、ファームウェアの前提と実装方針は[docs/nunui-firmware-handoff.md](docs/nunui-firmware-handoff.md)と[docs/firmware/implementation-plan.md](docs/firmware/implementation-plan.md)にまとめてある。

## PicoRubyKaigi 2026 Assembleでの展示

[PicoRubyKaigi 2026 Assemble](https://picorubykaigi.org/2026/)（2026-10-31、浅草橋ヒューリックホール＆カンファレンス）のショーケースセッション「[Soft Hardware, Softer Software with PicoRuby](https://picorubykaigi.org/2026/schedule/harukasan/)」で、ぬいを展示した。

- 来場者がぬいの頭をたたいて話しかけると、サーバーのLLMがセリフとPicoRubyのコードを返し、ぬいがその場でコードを動かして答えた。ファームウェアを書き換えなくても、ふるまいを変えられる
- 導電糸の縫い目で配線とタッチセンサの電極を兼ね、手のひらのマグネット接点にペンライトをつけ外しできる「やわらかいハードウェア」を見せた
- ぬいとサーバーの間は、WebSocket（wss）をCloudflareのクライアント証明書（mTLS）で守っている
- [ダッシュボード](#ダッシュボード)は、ブースの画面に会話とぬいが書いたコードを流すために作った

提出したプロポーザルは[docs/picorubykaigi/proposal.md](docs/picorubykaigi/proposal.md)にある。

## 構成

| パス | 内容 |
|---|---|
| `firmware/` | ぬいのファームウェア（ESP-IDF、R2P2-ESP32、PicoRuby）。[firmware/README.md](firmware/README.md)にビルドと設定をまとめてある |
| `server/` | Cloudflare WorkersのAPIサーバー（TypeScript） |
| `server/src/prompts/persona.md` | ぬいのキャラクター設定 |
| `server/src/prompts/body.md` | ぬいが知っている自分の体（部品と仕組み。`docs/hardware/`と合わせて更新する） |
| `server/src/prompts/device-api.md` | LLMに使わせてよいPicoRubyのAPI（ファームウェアと合わせて更新する） |
| `server/wasm/` | PicoRubyのmrbcをWorkers向けのwasmにビルドする設定 |
| `server/src/vendor/` | ビルド済みのmrbcとsay-strings（`PICORUBY_REVISION`にビルド元のコミットを記録） |
| `tools/` | デバイスなしで動作確認するためのスクリプト |
| `tools/kicad_to_md.rb` | KiCadの回路図から`docs/hardware/`の部品表とネット一覧を作り直す |
| `docs/hardware/` | 本番基板（本体、マイク、ペンライト）の資料 |
| `docs/firmware/` | 本番基板向けファームウェアの実装方針と、bring-upの記録 |
| `docs/nunui-firmware-handoff.md`、`docs/project-files/` | 設計スレッドからのハンドオフと設計メモ |
| `docs/picorubykaigi/` | PicoRubyKaigi 2026 Assembleのプロポーザル |

## API

| メソッドとパス | 入力 | 出力 |
|---|---|---|
| `POST /v1/talk` | `audio/wav`（16kHz/16bit/mono、`MAX_AUDIO_BYTES`まで） | `{transcript, speech, code}` |
| `GET /v1/live?rate=16000` | WebSocket。PCMをバイナリで送り、2回目のタップで`end`を送る。前の返事をタップで止めたときは、そのターンのIDを`stopped`で渡す | 話し終わり（Realtime APIのVAD）か`end`のあとに、`{transcript, speech, code}`を1回テキストで返す |
| `GET /v1/hear?rate=16000` | WebSocket。生成コードの`listen`が使う。最初に`{"choices": [...]}`をテキストで送り（選択肢がなければ`{}`）、あとは`/v1/live`と同じ | `{transcript, choice}`。`choice`は選択肢のどれかか`null`。文字列で照合し、決まらなければLLMに選ばせる。選択肢がなければ`{transcript}`だけ |
| `POST /v1/text` | `{"text": "..."}` | `{transcript, speech, code}`（STTを飛ばす） |
| `POST /v1/fix` | `{"transcript", "code", "error"}` | `{transcript, speech, code}`（エラーを直したコード） |
| `POST /v1/ask` | `{"question": "..."}`（生成コードの`ask`） | `{answer}`。ひらがなの短い答えか`null` |
| `POST /v1/said` | `{"said": [...]}`（生成コードが最後の`listen`のあとに`say`したセリフ） | 204。ダッシュボードに記録するだけ |
| `GET /healthz` | なし | `ok` |

`code`は、ぬいが話すだけのときは`null`になる。

## 返事の確認（構文チェックとセリフ）

LLMの返事は、デバイスに送る前に`server/src/llm/checked.ts`で確かめる。

- セリフ：ATMC071-1F1REはAquesTalk Ver.1の音声記号列しか読めず、読めない文字が1つでもあると何も話さない。`server/src/aquestalk/`が、カタカナ、小さい母音（ねぇ→ねー）、数字（`<NUMK>`）、記号、句切記号の並びを規則で直し、読み記号の表で確かめる。読めない文字（漢字など）が残ればLLMに書き直させ（最大2回）、それでもだめなら「ごめんね、うまく/いえなかった。」にする
- コード：`say`に渡す文字列をセリフと同じ規則で直し、PicoRubyのコンパイラ（`mrbc -c`）にかける。構文エラーか、`say`の文字列に読めない文字があれば、エラー文をLLMに渡して書き直させる（最大2回）。それでも直らなければ`code`を`null`にして、壊れたコードをデバイスに送らない

実行時に組み立てる文字列（`say("#{n}かい")`）は、デバイスの`Voice.normalize`が、改行を取り除き、数字を`<NUMK>`で囲み、文の終わりに句切記号を足す。

生成コードの`say`に渡す文字列は、同じPicoRubyのPrismで探す。`server/wasm/mrbgems/nunui-say-strings`の`say-strings`が文字列の位置をJSONで返し、サーバー（`server/src/aquestalk/code.ts`）がAquesTalkの読める形に書き換える。ほかの文字列には手を付けない（`listen`で聞いた文章と比べる文字列などを壊さないため）。

ビルド済みのmrbcとsay-stringsは`server/src/vendor/`にコミットしてある。PicoRubyのバージョンを上げるときは、デバイスと同じPicoRuby（ファームウェアのサブモジュール）から、次のようにビルドし直す。emsdkはmiseで入れる（Python 3.10以上が要るので`EMSDK_PYTHON`で指定する）。ホスト用のツールはMacのclangでビルドする。

```sh
EMSDK_PYTHON=$(mise which python3) mise install emsdk@6.0.13
EMSDK_PYTHON=$(mise which python3) CC=/usr/bin/clang LD=/usr/bin/clang AR=/usr/bin/ar \
  PICORUBY_DIR=$PWD/firmware/R2P2-ESP32/components/picoruby-esp32/picoruby \
  mise exec emsdk@6.0.13 -- server/wasm/build.sh
```

## ローカルで動かす

Nodeとpnpmのバージョンはルートの`mise.toml`で固定している。

```sh
mise install
cd server
pnpm install
pnpm test                          # OpenAIを使わないテスト
cp .dev.vars.example .dev.vars     # OPENAI_API_KEY を書く
pnpm run dev                       # http://localhost:8787
```

別のターミナルで次のように確認する。

```sh
tools/text.sh "1から3までかぞえて"                      # LLMだけ
tools/record.sh sample.wav                              # 録音（Ctrl-Cで止める）
tools/talk.sh sample.wav                                # STTとLLMを通しで
tools/live.mjs sample.wav                               # /v1/liveに実時間で流し、話し終わりで返事が来るか
tools/live.mjs sample.wav ぐー ちょき ぱー              # /v1/hearで、どの選択肢を言ったか
tools/talk.sh sample.wav | tools/run-code.sh            # 返ってきたコードをホストのPicoRubyで実行
tools/text.sh "かぞえて" | tools/run-code.sh --fix      # エラーになったら /v1/fix で直す
```

`tools/run-code.sh`は`tools/stub/device.rb`のスタブ（呼び出しを表示するだけ）と一緒にコードを実行する。PicoRubyの場所は`PICORUBY`、サーバーの場所は`NUI_SERVER`で変えられる。

モデルは`server/wrangler.jsonc`の`STT_MODEL`と`LLM_MODEL`で切り替える。`listen`の選択肢を言葉で決められないときは、軽い`CHOOSE_MODEL`に選ばせる。

## デプロイとmTLS

Workerは、`example.com`のゾーンがあるCloudflareアカウントに置き、`nunui-talk.example.com`をCustom Domainとして割り当てる（`server/wrangler.jsonc`の`routes`）。mTLSはそのゾーンの機能なので、同じアカウントで設定する。`workers.dev`とプレビューのURLは、mTLSを通らずに入れてしまうので無効にしてある。

本番では`REQUIRE_MTLS`が`true`になる。Workerは`request.cf.tlsClientAuth`を見て、検証済みのクライアント証明書がなければ403を返す。WAFでも同じ条件で弾くので、二重のチェックになる。証明書のフィンガープリントは、個体IDとしてログに出る。

### 1. クライアント証明書を作る

```sh
tools/make-client-csr.sh nunui-1   # firmware/storage/etc/client.key と client.csr を作る
```

1. ダッシュボードで`example.com`を開き、「SSL/TLS > Client Certificates」から「Create Certificate」を選ぶ
2. 「Use my private key and CSR」を選び、`client.csr`の中身を貼り付ける
3. 発行された証明書（PEM）を`firmware/storage/etc/client.crt`として保存する
4. 同じ画面の「Hosts」に`nunui-talk.example.com`を追加して、mTLSを有効にする

`client.key`、`client.csr`、`client.crt`はgitに入れない。

### 2. WAFのルールを作る

「Security > WAF > Custom rules」で、次の式に一致したら「Block」するルールを作る。

```
(http.host eq "nunui-talk.example.com" and not cf.tls_client_auth.cert_verified and http.request.uri.path ne "/healthz")
```

### 3. デプロイする

APIトークンは、ダッシュボードの「My Profile > API Tokens」で「Edit Cloudflare Workers」のテンプレートから作る。対象は、このアカウントと`example.com`のゾーンだけに絞る。

```sh
cd server
export CLOUDFLARE_API_TOKEN=...   # 上で作ったトークン
export CLOUDFLARE_ACCOUNT_ID=...  # example.com のゾーンがあるアカウント
pnpm exec wrangler secret put OPENAI_API_KEY
pnpm run deploy
curl https://nunui-talk.example.com/healthz   # ok が返る。ほかのパスは証明書がないと403
```

### 4. デバイスをつなぐ

`firmware/storage/etc/nui.production.json.example`を`nui.json`としてコピーし、`rake build flash`する（ビルドの準備は[firmware/README.md](firmware/README.md)）。ルート証明書は`firmware/storage/etc/ca.pem`に入っている（Google Trust ServicesとLet's Encrypt）。サーバー証明書を署名している中間証明書WE1も入れてあり、ルートまでの検証を省いてハンドシェイクを0.3秒縮める。CloudflareがWE1以外を使うようになっても、ルートで検証できる。

デプロイの前に、デバイスのメモリでTLSが動くかを確かめられる。デバイスの`irb`で次を実行する。

```ruby
load "/home/nui/tls_check.mrb"; tls_check("example.com", "/")
```

## ダッシュボード

展示の画面に、ぬいとの会話を流すページ。話しかけた言葉、ぬいの返事、ぬいが書いたコード、`listen`で聞いた答えが、その場で順に出る。`https://nunui-dashboard.example.com/dashboard`で開き、ローカルでは`http://localhost:8787/dashboard`で開ける。

- 会話はDurable Object（`server/src/dashboard/store.ts`）に入れて、新しい2万件を残す。来場者が話した内容も残るので、展示が終わったら管理ページで消す。
- ページはWebSocketで新しい会話を受け取り、切れたらつなぎ直す。
- 「表示をクリア」は、開いている画面を空にする。記録は残る。
- `/dashboard/admin`は管理ページ。クリアした分も含めてすべての記録を、種類や文字でしぼって見られる。種類ごとの件数と平均の待ち時間も出る。展示が終わったら、ここの「記録をすべて消す」で消す。
- デバイス用の`nunui-talk.example.com`はクライアント証明書がないと入れないので、別のホスト名にしてCloudflare Accessで守る。Workerも、Accessが付けるトークン（`Cf-Access-Jwt-Assertion`）を確かめるので、Accessを通らずには開けない。逆に、ダッシュボードのホスト名からデバイス用のAPIは使えない（証明書がないので403）。

### Cloudflare Accessを設定する

1. Zero Trustのダッシュボードで「Access > Applications > Add an application > Self-hosted」を選び、ドメインに`nunui-dashboard.example.com`を入れる
2. ポリシーで、見てよい人（自分のメールアドレスなど）を「Allow」にする。展示の画面で何度もログインしなくてよいように、セッションの長さは会期より長くする
3. 作ったアプリケーションの「Application Audience (AUD) Tag」と、チームのドメイン（`<チーム名>.cloudflareaccess.com`）を、`server/wrangler.jsonc`の`ACCESS_AUD`と`ACCESS_TEAM_DOMAIN`に書いてデプロイする

この2つが空のうちは、ダッシュボードは403を返す。

## 次にやること

- 公開できるデータだけで学習したウェイクワードのモデルを、別のライセンスで同梱する（学習に使った音声データは入れない）
