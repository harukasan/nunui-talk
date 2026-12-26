# picoruby-nunui-ds-key

mTLSのクライアント証明書の秘密鍵を、ESP32-S3のDS（Digital Signature）ペリフェラルに置くためのmrbgemです。`DSKey`モジュールを提供します。

DSペリフェラルは、eFuseに書き込んだ鍵で暗号化されたRSA秘密鍵を内部で復号し、署名だけを行います。秘密鍵はファームウェアからもファイルからも読み出せません。鍵の作り方と使い方は[firmware/README.md](../../README.md#mtlsの秘密鍵をdsペリフェラルで保護する)を参照してください。

## 使い方

```ruby
require "socket"

ctx = SSLContext.new
ctx.cert_file = "/etc/client.crt"
data = File.open("/etc/client.ds", "r") { |f| f.read }
DSKey.set(ctx, data, 0)  # eFuseのBLOCK_KEY0にあるHMAC鍵で復号する

DSKey.sign_ms            # => 1回の署名にかかった時間（ミリ秒）
```

## API

| メソッド | 内容 |
|---|---|
| `DSKey.set(ssl_context, data, key_block)` | `ssl_context`のクライアント鍵を、DSペリフェラル内の鍵にします。`data`は`tools/make-ds-key.py`が作る`client.ds`の内容、`key_block`はHMAC鍵を書き込んだeFuseの鍵ブロック（0〜5）です。データの大きさや鍵長が正しくない場合は`RuntimeError`になります。ファームウェアが持てる鍵は1つで、あとから呼び出した鍵がすべての`SSLContext`で使われます |
| `DSKey.sign_ms` | 設定した鍵で1回署名し、かかった時間をミリ秒で返します。鍵が未設定の場合や、データとeFuseの鍵が合わずペリフェラルが署名できなかった場合は`RuntimeError`になります |

## 実装

- Rubyバインディング: [src/mruby/ds_key.c](src/mruby/ds_key.c)
- ESP32向け実装: [../../components/nunui/ds_key.c](../../components/nunui/ds_key.c)。ESP-IDFの`esp_ds_rsa_sign`を、mbedTLSの外部RSA鍵（`mbedtls_pk_setup_rsa_alt`）として`SSLContext`に設定します
- `SSLContext`の鍵を外から設定するための関数は、PicoRubyへのパッチ（[../../../vendor/patches/picoruby/](../../../vendor/patches/picoruby/)）で追加しています
