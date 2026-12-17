# nunui-talk server

ぬいの声を聞き取って返事とコードを返す、Cloudflare WorkersのAPIサーバー。ローカルでの動かし方は[../README.md](../README.md)にある。

コマンドは`server/`で実行する。ファイルの場所はリポジトリのルートから書いている。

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

## デプロイ

Workerは、`example.com`のゾーンがあるCloudflareアカウントに置き、`nunui-talk.example.com`をCustom Domainとして割り当てる（`wrangler.jsonc`の`routes`）。mTLSはそのゾーンの機能なので、同じアカウントで設定する。`workers.dev`とプレビューのURLは、mTLSを通らずに入れてしまうので無効にしてある。

本番では`REQUIRE_MTLS`が`true`になる。Workerは`request.cf.tlsClientAuth`を見て、検証済みのクライアント証明書がなければ403を返す。WAFでも同じ条件で弾くので、二重のチェックになる。証明書のフィンガープリントは、個体IDとしてログに出る。

### 1. クライアント証明書を作る

```sh
../tools/make-client-csr.sh nunui-1   # firmware/storage/etc/client.key と client.csr を作る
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
export CLOUDFLARE_API_TOKEN=...   # 上で作ったトークン
export CLOUDFLARE_ACCOUNT_ID=...  # example.com のゾーンがあるアカウント
pnpm exec wrangler secret put OPENAI_API_KEY
pnpm run deploy
curl https://nunui-talk.example.com/healthz   # ok が返る。ほかのパスは証明書がないと403
```

### 4. デバイスをつなぐ

`firmware/storage/etc/nui.production.json.example`を`nui.json`としてコピーし、`rake build flash`する（ビルドの準備は[../firmware/README.md](../firmware/README.md)）。ルート証明書は`firmware/storage/etc/ca.pem`に入っている（Google Trust ServicesとLet's Encrypt）。サーバー証明書を署名している中間証明書WE1も入れてあり、ルートまでの検証を省いてハンドシェイクを0.3秒縮める。CloudflareがWE1以外を使うようになっても、ルートで検証できる。

デプロイの前に、デバイスのメモリでTLSが動くかを確かめられる。デバイスの`irb`で次を実行する。

```ruby
load "/home/nui/tls_check.mrb"; tls_check("example.com", "/")
```

## ダッシュボードの認証

ダッシュボード（`nunui-dashboard.example.com`）は、Cloudflare Accessで守る。

### Cloudflare Accessを設定する

1. Zero Trustのダッシュボードで「Access > Applications > Add an application > Self-hosted」を選び、ドメインに`nunui-dashboard.example.com`を入れる
2. ポリシーで、見てよい人（自分のメールアドレスなど）を「Allow」にする。展示の画面で何度もログインしなくてよいように、セッションの長さは会期より長くする
3. 作ったアプリケーションの「Application Audience (AUD) Tag」と、チームのドメイン（`<チーム名>.cloudflareaccess.com`）を、`wrangler.jsonc`の`ACCESS_AUD`と`ACCESS_TEAM_DOMAIN`に書いてデプロイする

この2つが空のうちは、ダッシュボードは403を返す。
