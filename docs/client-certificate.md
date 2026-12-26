# クライアント証明書の作り方

ぬいは、サーバー（Cloudflare）にmTLSでつなぎます。ここでは、ぬい1台ぶんの秘密鍵とクライアント証明書を作り、ぬいに入れて、つながることを確かめるまでの手順をまとめます。

サーバー側のmTLSの設定（HostsとWAFルール）は、最初の1回だけ行います。手順は[server/README.md](../server/README.md#デプロイ)にあります。2台目からは、ここの手順だけで足ります。

## 先に決めること

### 証明書の名前

証明書の名前（CN）が、サーバーでのぬいのIDになります。ログ、ダッシュボード、会話の記録、わざは、この名前で分かれます。

- 別のぬいには、別の名前をつけます（`nunui-1`、`nunui-2`など）。
- 同じぬいの証明書を作り直すときは、同じ名前をつけます。名前が同じなら、会話の記録やわざをそのまま引き継ぎます。

### 秘密鍵の置き方

| | 鍵ファイル | DSペリフェラル |
| --- | --- | --- |
| 秘密鍵 | P-256。`/etc/client.key`にファイルで置く | RSA（既定は2048ビット）。eFuseのHMAC鍵で暗号化した`/etc/client.ds`としてのみ存在する |
| 持ち出し | USB経由のシェルやフラッシュの読み出しで読める | ファイルを読み出しても、その個体でしか使えない |
| 接続にかかる時間 | 基準 | 新しく接続するたびに、RSA 2048で約0.2秒、RSA 3072で約0.7〜0.9秒長い（M5Stamp S3Batでの実測） |
| 鍵の作り直し | 何度でもできる | 作るたびにeFuseの鍵ブロックを1つ使う。ブロックは6つで、書き込みは元に戻せない |
| 作るスクリプト | `tools/make-client-csr.sh` | `tools/make-ds-key.py` |

DSペリフェラルの仕組みと、スクリプトが行うことの詳細は、[firmware/README.md](../firmware/README.md#mtlsの秘密鍵をdsペリフェラルで保護する)にあります。

## 1. 鍵とCSRを作る

どちらの方法でも、`firmware/storage/etc/`にCSR（`client.csr`）ができます。そこに`client.key`、`client.ds`、`client.csr`のどれかがすでにある場合は、上書きせずに止まります。

### 鍵ファイルの場合

```sh
tools/make-client-csr.sh nunui-1   # firmware/storage/etc/client.key と client.csr
```

### DSペリフェラルの場合

ESP-IDFの環境を読み込み、ぬいをUSBで接続して実行します。eFuseへの書き込みは元に戻せないので、先に相手と空きを確かめます。

```sh
esptool.py --port <ポート> read_mac                       # MACアドレスで、書き込む相手を確かめる
espefuse.py --chip esp32s3 --port <ポート> summary        # KEY_PURPOSE_0〜5がUSERなら未使用
```

ESP32をほかにもつないでいる場合は、相手を取り違えないよう、Linuxでは`<ポート>`に`/dev/serial/by-id/`のパスを使います。`/dev/ttyACM0`は、別の機器を指していることがあります。

```sh
tools/make-ds-key.py --port <ポート> --name nunui-1       # 既定はRSA 2048、BLOCK_KEY0
```

- `espefuse`が書き込みの前に確認を求めるので、`BURN`と入力します。
- 終わると、`client.ds`（1604バイト）と`client.csr`ができ、`espefuse.py summary`の`KEY_PURPOSE_0`が`HMAC_DOWN_DIGITAL_SIGNATURE`になります。
- 鍵長は`--bits`、鍵ブロックは`--key-block`で変えられます。
- **`client.ds`と`client.csr`は、すぐにリポジトリの外へバックアップします。** 秘密鍵はどこにも残らないため、`client.ds`をなくすと同じ鍵は作れず、使った鍵ブロックも戻りません。どちらもGitの管理対象ではないので、作業ツリーを消すと一緒に消えます。

## 2. CSRを確かめる

```sh
openssl req -in firmware/storage/etc/client.csr -noout -verify -subject
```

`verify OK`を含む行が出ることと、`subject`の`CN`が決めた名前になっていることを確かめます。

## 3. Cloudflareで証明書を発行する

1. Cloudflareダッシュボードでゾーンを開き、「SSL/TLS > Client Certificates」から「Create Certificate」を選びます。
2. 「Use my private key and CSR」を選び、`client.csr`の内容を貼り付けます。
3. 有効期間を選んで発行します。
4. 発行された証明書（PEM形式）を、`firmware/storage/etc/client.crt`として保存します。

Cloudflareに鍵を作らせる選択肢（「Generate private key and CSR with Cloudflare」）は使いません。秘密鍵がCloudflareとPCを通るためです。この選択肢で選べる鍵は、2026年12月の時点ではRSA 2048とP-256でした。CSRを貼り付ける方法では、RSA 3072のCSRからも証明書を発行できます。

## 4. 証明書を確かめる

```sh
openssl x509 -in firmware/storage/etc/client.crt -noout -subject -issuer -enddate
openssl x509 -in firmware/storage/etc/client.crt -noout -pubkey | openssl sha256
openssl req  -in firmware/storage/etc/client.csr -noout -pubkey | openssl sha256
```

- `subject`が決めた名前で、`notAfter`が選んだ期限になっていること。
- 2行目と3行目の出力が同じこと。同じなら、この証明書は手元の鍵のものです。

## 5. ぬいに入れる

`firmware/storage/etc/nui.json`で、証明書と鍵を指定します。

| 方法 | 設定 | 設定例 |
| --- | --- | --- |
| 鍵ファイル | `"cert_file": "/etc/client.crt", "key_file": "/etc/client.key"` | `nui.production.json.example` |
| DSペリフェラル | `"cert_file": "/etc/client.crt", "ds_key_file": "/etc/client.ds", "ds_key_block": 0` | `nui.production.ds.json.example` |

`ds_key_block`は、鍵を書き込んだ鍵ブロックの番号です。設定したら、`cd firmware && rake build flash`で書き込みます。

## 6. つながることを確かめる

シリアルコンソールのシェルで`irb`を開き、証明書が必要なパスを指定して`tls_check`を実行します。

```ruby
require "nui/tls_check"; tls_check("nunui-talk.example.com", "/v1/live")
```

| 結果 | 意味 |
| --- | --- |
| `426` | 証明書が受理された |
| `403` | 証明書が受理されなかった（名前や鍵の取り違え、失効、WAFルールを確かめる） |

既定の`/healthz`は、証明書がなくても`200`を返すので、証明書の確認には使えません。接続そのものに失敗したときは、証明書がなくても起きることがあるので、もう一度実行します。

## 証明書を作り直すとき

| 場面 | すること |
| --- | --- |
| 期限が切れる | 同じ名前で発行し直す。保存しておいた`client.csr`をそのまま使い、3から進める（DSペリフェラルでも鍵ブロックは使わない） |
| 鍵を変える（鍵長の変更、`client.ds`や`client.csr`の紛失、基板の交換） | 下の「鍵を作り直す手順」で、同じ名前の鍵を1から作る |
| 鍵ファイルからDSペリフェラルに替える | 下の「鍵を作り直す手順」で、同じ名前のDSの鍵を作る |

### 鍵を作り直す手順

鍵を作るスクリプトは、`firmware/storage/etc/`に前の鍵のファイルがあると止まります。前のファイルは消さずに、別の場所へ移してから作り直します。

1. いまの`client.key`（鍵ファイルの場合）または`client.ds`（DSペリフェラルの場合）と、`client.csr`、`client.crt`を、リポジトリの外へ移します。新しい証明書でつながることを確かめるまで残しておけば、うまくいかなかったときに元の設定へ戻せます。
2. 「1. 鍵とCSRを作る」から順に進めます。DSペリフェラルでは、空いている鍵ブロックを`--key-block`で指定し、`nui.json`の`ds_key_block`を同じ番号にします。前の鍵ブロックは、前の`client.ds`と組で引き続き使えます。
3. 新しい証明書でつながることを確かめてから、古い証明書を「SSL/TLS > Client Certificates」で失効（Revoke）させます。

期限が切れて発行し直した場合も、新しい証明書でつながることを確かめてから、古い証明書を失効させます。

## なくしたとき、盗まれたとき

その証明書をCloudflareで失効させます。失効した証明書での接続は、WAFルールとWorkerの両方で拒否します（[server/README.md](../server/README.md#2-wafルールを作成する)）。DSペリフェラルが防ぐのは鍵の持ち出しと複製で、ぬいが相手の手元にある間は、そのぬいからは接続できます。

## Gitに入れないもの

`client.key`、`client.ds`、`client.csr`、`client.crt`、`nui.json`は、Gitの管理対象に含めません（`firmware/.gitignore`で除いています）。
