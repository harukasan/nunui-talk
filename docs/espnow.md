# ぬいとESP-NOWでやり取りする機器の作り方

ぬいの生成コードは、`ESPNow`（[picoruby-nunui-espnow](../firmware/mrbgems/picoruby-nunui-espnow/README.md)）を使って、近くのESP32の機器と短いメッセージを直接やり取りできます。この文書は、相手の機器を作る人のための説明です。

ぬいの側で決めているのは、下に書く電波と暗号の条件だけです。メッセージの中身（JSONにするか、どんな命令を受け付けるか、何を返すか）は、機器の側で決めます。

## チャンネルを合わせる

ESP-NOWは、同じWi-Fiチャンネルにいる機器の間でだけ届きます。ぬいのチャンネルは、つないでいるアクセスポイントのものになります。

- 機器もぬいと同じアクセスポイントにつなぐのが簡単です。チャンネルは自動で合います。
- つながない場合は、アクセスポイントのチャンネルに固定します。スマートフォンのテザリングなどでは、チャンネルが変わることがあります。ぬいのチャンネルは`ESPNow.channel`で確認できます。
- 2.4GHz帯だけです。
- 機器がWi-Fiの省電力で眠っていると、受信を取りこぼします。電源に余裕があれば、省電力を切ります（ESP-IDFでは`esp_wifi_set_ps(WIFI_PS_NONE)`）。

## 大きさ

| 相手 | 1回に送れる大きさ |
|---|---|
| 鍵なし、ブロードキャスト | 1470バイト |
| 鍵あり | 1454バイト（末尾に16バイトのHMACが付くため） |
| ESP-NOW v1の機器（ESP-IDF 5.4より前、ESP8266など） | 250バイト（鍵ありは234バイト） |

ぬいは、相手がv1かどうかを区別できません。v1の機器には、上の大きさまでのメッセージを送るコードにします。

## 届いたかどうか

ぬいの`send`は、機器のWi-Fiが受信を確認（ACK）すると`true`になります。機器のプログラムが読んだかどうかまではわかりません。確かめたいときは、機器から返事を送ります。ブロードキャストには受信確認がありません。

ACKが失われると、同じメッセージが2回届くことがあります。2回動くと困る命令には、メッセージに通し番号を入れます。

## 鍵を使う

鍵は16バイト（16進数32桁）です。機器ごとに別の鍵にします。

```sh
ruby -rsecurerandom -e 'puts SecureRandom.hex(16)'
```

ぬいと機器の両方で、次のように設定します。

| 項目 | 値 |
|---|---|
| PMK（`esp_now_set_pmk`） | `pmk1234567890123`（ASCIIの16文字） |
| LMK（`esp_now_peer_info_t`の`lmk`、`encrypt = true`） | 鍵 |
| 相手のMACアドレス | 相手のステーション（STA）のMACアドレス |

PMKは、すべてのぬいで同じ公開の値です（ESP-IDFのサンプルの初期値と同じ）。ESP-NOWの通信の暗号に使われるのは、LMKをPMKで暗号化した値なので、LMKが秘密であれば、PMKが知られていても通信は読めません。PMKを固定にしているのは、鍵の違う相手を同時に登録できるようにするためです。PMKは機器に1つしか持てません。

### HMAC

鍵を使うときは、暗号化に加えて、データの末尾に16バイトの確認用の値を付けます。相手のMACアドレスを名乗った平文のフレームが、暗号化されたものと区別されずにESP-NOWから渡されることがあるためです。

```
送るデータ = 本文 + HMAC-SHA256(鍵, 本文) の先頭16バイト
```

- 機器が送るとき: 上の形で送ります。HMACがない、または合わないメッセージを、ぬいは捨てます（`ESPNow.rejected`で数えます）。
- 機器が受け取るとき: 末尾の16バイトを切り離し、残りから計算した値と比べます。合わなければ捨てます。

ESP-IDFでの例です。

```c
#include "mbedtls/md.h"

// Fills tag with the first 16 bytes of the HMAC-SHA256 of the text.
static void make_tag(const uint8_t key[16], const uint8_t *text, size_t len, uint8_t tag[16]) {
  uint8_t full[32];
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), key, 16, text, len, full);
  memcpy(tag, full, 16);
}

// The length of the text, or -1 if the message did not come from the nui.
static int check(const uint8_t key[16], const uint8_t *data, int len) {
  uint8_t tag[16];
  if (len < 16) return -1;
  make_tag(key, data, len - 16, tag);
  uint8_t diff = 0;
  for (int i = 0; i < 16; i++) diff |= tag[i] ^ data[len - 16 + i];
  return diff == 0 ? len - 16 : -1;
}
```

HMACは、昔のメッセージをそのまま送り直したものかどうかは見分けません。送り直されると困る命令には、通し番号や時刻を入れて、機器の側で古いものを捨てます。

## 機器の側でのお願い

- しばらく何も届かなければ、自分で元の状態にもどします。ぬいの電池が切れたり、コードが途中で止まったりしても、光りっぱなし、動きっぱなしにならないようにするためです。
- 鍵なしのメッセージは、近くの誰でも送れます。困ることが起きる命令は、鍵ありでだけ受け付けます。
- `nunui-`で始まるメッセージは送りません。ぬいとリレーボードが声の中継に使っていて、生成コードには渡りません。
