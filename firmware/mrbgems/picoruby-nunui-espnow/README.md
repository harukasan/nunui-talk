# picoruby-nunui-espnow

ESP32同士でアクセスポイントを経由せず短いメッセージをやり取りするESP-NOWのmrbgemです。`ESPNow`モジュールを提供します。

nunuiでは、ぬいの発話コマンドをリレーボードへ中継するために使用します。Wi-Fiステーションと同じチャンネルで動作するため、Wi-Fi接続後に開始し、送受信の双方が同じチャンネル（同じアクセスポイント）にいる必要があります。

## 使い方

```ruby
ESPNow.start
ESPNow.add_peer("aa:bb:cc:dd:ee:ff", key: "0123456789abcdef0123456789abcdef")
ESPNow.write("こんにちわ。", to: "aa:bb:cc:dd:ee:ff")
ESPNow.write("こんにちわ。") # ブロードキャスト

from, data, secure = ESPNow.read # 受信がなければ nil
```

## API

| メソッド・定数 | 内容 |
|---|---|
| `ESPNow::BROADCAST` | ブロードキャスト用のMACアドレス（`"ff:ff:ff:ff:ff:ff"`） |
| `ESPNow::MAX_BYTES` | 1回の送信の最大バイト数（1470。鍵付きピア宛てはHMACの16バイト分少なくなります） |
| `ESPNow.start` | ESP-NOWを開始します。失敗すると`ESPNow::Error`を送出します |
| `ESPNow.add_peer(mac, key: nil)` | 送信・受信先のピアを登録します（再登録時は上書き）。`key`に16進32桁の鍵を指定すると暗号化（CCMP）とHMAC-SHA256による検証を有効にします。ブロードキャストは暗号化できません |
| `ESPNow.write(data, to: ESPNow::BROADCAST)` | データを送信キューに入れます。キューに入れられた場合`true`を返します（到達保証ではありません）。ユニキャストのみ受信確認と再送が行われます |
| `ESPNow.read` | 受信済みメッセージを1件取り出し、`[mac, data, secure]`を返します。キューが空なら`nil`を返します。`secure`は鍵付きピアから届きHMAC検証を通過したメッセージでのみ`true`になります |
| `ESPNow.dropped` | 読み取りが追いつかず破棄された受信メッセージ数を返します |
| `ESPNow.rejected` | 鍵付きピアからのメッセージのうち、HMAC検証に失敗して破棄された件数を返します |
| `ESPNow.mac` | 自身のMACアドレス（`"aa:bb:cc:dd:ee:ff"`形式）を返します |
| `ESPNow.channel` | 現在のWi-Fiチャンネル番号を返します（不明時は`0`） |

MACアドレスの入力は`aa:bb:cc:dd:ee:ff`、`AA-BB-…`、`aabbcc…`のいずれの形式にも対応しています。

## 実装

- Rubyバインディング: [mrblib/espnow.rb](mrblib/espnow.rb)、[src/mruby/espnow.c](src/mruby/espnow.c)
- ESP32向け実装: [../../components/nunui/espnow.c](../../components/nunui/espnow.c)
