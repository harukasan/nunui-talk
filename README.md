# nunui-talk

M5Capsuleで作る「はなせるぬい」。

M5Capsuleで録音した音声をサーバーに送ると、サーバーが次の処理をして結果を返す。

1. OpenAIの`gpt-transcribe`で文字起こしをする
2. LLMでぬいのセリフと、デバイスで実行するPicoRubyのコードを生成する

M5Capsule（R2P2-ESP32上のPicoRuby）は返ってきたコードを実行する。

```
M5Capsule ──WAV──▶ Cloudflare Workers ──▶ gpt-transcribe ──▶ LLM (Structured Outputs)
    ▲                                                              │
    └────────────── {transcript, speech, code} ◀───────────────────┘
```

## 構成

| パス | 内容 |
|---|---|
| `server/` | Cloudflare WorkersのAPIサーバー（TypeScript） |
| `server/src/prompts/persona.md` | ぬいのキャラクター設定 |
| `server/src/prompts/device-api.md` | LLMに使わせてよいPicoRubyのAPI（ファームウェアと合わせて更新する） |
| `server/wasm/` | PicoRubyのmrbcをWorkers向けのwasmにビルドする設定 |
| `server/src/vendor/` | ビルド済みのmrbc（`PICORUBY_REVISION`にビルド元のコミットを記録） |
| `tools/` | M5Capsuleなしで動作確認するためのスクリプト |

## API

| メソッドとパス | 入力 | 出力 |
|---|---|---|
| `POST /v1/talk` | `audio/wav`（16kHz/16bit/mono、`MAX_AUDIO_BYTES`まで） | `{transcript, speech, code}` |
| `POST /v1/text` | `{"text": "..."}` | `{transcript, speech, code}`（STTを飛ばす） |
| `POST /v1/fix` | `{"transcript", "code", "error"}` | `{transcript, speech, code}`（エラーを直したコード） |
| `GET /healthz` | なし | `ok` |

`code`は、ぬいが話すだけのときは`null`になる。

## 構文チェック

LLMが生成したコードは、Workerの中でPicoRubyのコンパイラ（`mrbc -c`）にかける。構文エラーならエラー文をLLMに渡して書き直させる（最大2回）。それでも直らなければ`code`を`null`にして、壊れたコードをデバイスに送らない。

ビルド済みのmrbcは`server/src/vendor/`にコミットしてある。PicoRubyのバージョンを上げるときは、emsdkを有効にして次のようにビルドし直す。デバイスのR2P2-ESP32と同じコミットにそろえるとよい。

```sh
PICORUBY_DIR=~/works/src/github.com/picoruby/picoruby server/wasm/build.sh
```

## ローカルで動かす

```sh
cd server
pnpm install
pnpm test                          # OpenAIを使わないテスト
cp .dev.vars.example .dev.vars     # OPENAI_API_KEY を書く
pnpm run dev                       # http://localhost:8787
```

別のターミナルで次のように確認する。

```sh
tools/text.sh "ブザーで3回ピッて鳴らして"               # LLMだけ
tools/record.sh sample.wav                              # 録音（Ctrl-Cで止める）
tools/talk.sh sample.wav                                # STTとLLMを通しで
tools/talk.sh sample.wav | tools/run-code.sh            # 返ってきたコードをホストのPicoRubyで実行
tools/text.sh "ピッて鳴らして" | tools/run-code.sh --fix  # エラーになったら /v1/fix で直す
```

`tools/run-code.sh`は`tools/stub/device.rb`のスタブ（呼び出しを表示するだけ）と一緒にコードを実行する。PicoRubyの場所は`PICORUBY`、サーバーの場所は`NUI_SERVER`で変えられる。

モデルは`server/wrangler.jsonc`の`STT_MODEL`と`LLM_MODEL`で切り替える。

## デプロイとmTLS

M5Capsuleにはクライアント証明書を持たせ、Cloudflareのエッジで検証する。mTLSは独自ドメインでしか使えない（`workers.dev`では使えない）。

1. Cloudflareのダッシュボードの「SSL/TLS > クライアント証明書」で証明書を発行する。発行した証明書と秘密鍵はM5Capsuleに書き込む
2. 同じ画面で、Workerを割り当てるホスト名（例: `nui.example.com`）のmTLSを有効にする
3. WAFのカスタムルールで、証明書のないリクエストをブロックする

   ```
   (http.host eq "nui.example.com" and not cf.tls_client_auth.cert_verified and http.request.uri.path ne "/healthz")
   ```

4. シークレットを登録し、`REQUIRE_MTLS`を有効にしてデプロイする

   ```sh
   cd server
   pnpm exec wrangler secret put OPENAI_API_KEY
   pnpm exec wrangler deploy --var REQUIRE_MTLS:true
   ```

`REQUIRE_MTLS`が`true`のとき、Workerも`request.cf.tlsClientAuth`を確認して403を返す。WAFの設定漏れに備えた二重のチェックになる。証明書のフィンガープリントは、個体IDとしてログに出る。

## 次にやること

- ストリーミング（WebSocketと`gpt-live-transcribe`）
- 会話履歴、TTS
- M5Capsuleのファームウェア（`firmware/`）
