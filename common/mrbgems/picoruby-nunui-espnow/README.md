# picoruby-nunui-espnow

ESP32同士でアクセスポイントを経由せず短いメッセージをやり取りするESP-NOWのmrbgemです。`ESPNow`モジュールを提供します。Wi-Fiステーションと同じチャンネルで動作するため、Wi-Fi接続後に使用し、送受信の双方が同じチャンネル（同じアクセスポイントなど）にいる必要があります。

nunuiでは、次の2つが同時に使用します。互いのメッセージとピアは見えません。ゲートウェイだけは、両方が同時にピアにできます。

- 生成コード: 近くのぬいやESP32の機器とのやり取り。相手の機器を作る方法は[docs/espnow.md](../../../docs/espnow.md)を参照してください。
- ファームウェア自身: ぬいの発話コマンドのリレーボードやゲートウェイへの中継（`VoiceRelay`、`RelayBoard`）。

## 使い方

```ruby
stick = ESPNow.add_peer("aa:bb:cc:dd:ee:ff", key: "0123456789abcdef0123456789abcdef")
stick.send("hello")           # 届けば true
stick.recv(seconds: 2)        # この相手から届いたデータ。なければ nil

ESPNow.send(ESPNow::BROADCAST, "hello")
mac, data, secure, rssi = ESPNow.recv(seconds: 2)
```

## API（生成コード用）

最初に呼んだときにESP-NOWを開始し、受信をためはじめます。`ESPNow.close`で終了します。

| メソッド・定数 | 内容 |
|---|---|
| `ESPNow::BROADCAST` | ブロードキャスト用のMACアドレス（`"ff:ff:ff:ff:ff:ff"`） |
| `ESPNow::MAX_BYTES` | 1回の送信の最大バイト数（1470。鍵付きピア宛てはHMACの16バイト分少なくなります） |
| `ESPNow.active?` | ESP-NOWが動き、Wi-Fiにつながっていれば`true` |
| `ESPNow.add_peer(mac, key:)` | 相手を登録し、`ESPNow::Peer`を返します（再登録時は上書き）。`key:`に16進32桁の鍵を指定すると、暗号化（CCMP）とHMAC-SHA256による検証を有効にします。省略すると鍵なしです。`nil`を渡すと`ArgumentError`になります（鍵が見つからないまま、暗号なしで送ることを防ぐため）。鍵付きは6台、全部で19台までです |
| `ESPNow.gateway` | ゲートウェイ（[gateway/](../../../gateway/README.md)）のアクセスポイントにつながっていれば、それを鍵付きで登録して`ESPNow::Peer`を返します。つながっていなければ`nil` |
| `ESPNow.del_peer(mac)` | 登録を消します。登録があれば`true` |
| `ESPNow.send(mac, data)` | 空でない文字列を送り、結果を最長100ms待ちます。相手が受信を確認すれば`true`。ブロードキャストは送信できれば`true`。登録していない相手には`ESPNow::Error`、長すぎれば`ArgumentError`を送出します |
| `ESPNow.recv(seconds: 0)` | 届いたメッセージを1件、`[mac, data, secure, rssi]`で返します。なければ指定した秒数（0〜60）まで待ち、`nil`を返します。登録していない相手のものも含みます。`secure`は、鍵付きピアから届きHMAC検証を通過したメッセージでのみ`true`になります |
| `ESPNow.any?` | 読んでいないメッセージがあれば`true` |
| `ESPNow.peers_table` | 最近届いた相手（20台まで）の`{ mac => [rssi, ms] }`。`ms`は`Machine.board_millis`の時刻です |
| `Peer#send(data)`、`#recv(seconds: 0)` | その相手への送信と、その相手からのデータだけの受信。ほかの相手のメッセージは残ります |
| `Peer#mac`、`#rssi`、`#secure?`、`#remove` | MACアドレス、最後に受信したときの強さ（dBm）、鍵付きか、登録を消す |
| `ESPNow.close` | 上のメソッドで登録した相手と、読んでいないメッセージを消します。ファームウェア自身が使っていなければESP-NOWも終了します。`Runner`がコードの終了時に呼びます |

読んでいないメッセージは32件まで残し、超えると古いものから捨てます。

## API（ファームウェア用）

| メソッド | 内容 |
|---|---|
| `ESPNow.find_gateway(key)` | Wi-Fiにつなぐ前に、チャンネルを順に変えながらゲートウェイのお知らせを聞きます。同じ鍵（16進64桁）を持ち、いま中継しているものがあれば、アクセスポイントの`[ssid, password]`を返します。最長で約3秒かかり、なければ`nil`です |
| `ESPNow.on_gateway?` | `find_gateway`で見つけたゲートウェイのアクセスポイントにつながっていれば`true`。ESP-NOWは開始しません |
| `ESPNow.start` | ESP-NOWを開始します（`close`では終了しなくなります）。失敗すると`ESPNow::Error`を送出します |
| `ESPNow.add_own_peer(mac, key: nil)` | ファームウェアの相手を登録します。生成コードは変更も削除もできません |
| `ESPNow.gateway_takes_voice?` | `on_gateway?`が`true`で、そのパソコンがぬいの声を鳴らせれば`true`。`find_gateway`のときのお知らせで決まります |
| `ESPNow.add_own_gateway` | つながっているゲートウェイをファームウェアの相手として登録し、MACアドレスを返します。つながっていなければ`nil`。生成コードも`ESPNow.gateway`で使えますが、削除はできません |
| `ESPNow.post(mac, data)` | 結果を待たずに送り、結果を調べるための番号を返します。送れなければ`nil`。同じ宛先への前の送信の結果がまだのときは、それを待ってから送ります（ふつうは数ms、最長で約1秒） |
| `ESPNow.delivery(ticket)` | その送信の結果。`:delivered`、`:lost`、まだわからなければ`:pending`。直近の16件だけを覚えており、それより古いものは`:lost`になります |
| `ESPNow.recv_own` | ファームウェア宛てのメッセージ（`add_own_peer`の相手からのもの（ゲートウェイを除く）と、`nunui-`で始まるもの）を1件、`recv`と同じ形で返します |

次のメソッドは共通です。

| メソッド | 内容 |
|---|---|
| `ESPNow.dropped` | 読み取りが追いつかず破棄された受信メッセージ数を返します |
| `ESPNow.rejected` | 鍵付きピアからのメッセージのうち、HMAC検証に失敗して破棄された件数を返します |
| `ESPNow.mac` | 自身のMACアドレス（`"aa:bb:cc:dd:ee:ff"`形式）を返します |
| `ESPNow.channel` | 現在のWi-Fiチャンネル番号を返します（不明時は`0`） |

MACアドレスの入力は`aa:bb:cc:dd:ee:ff`、`AA-BB-…`、`aabbcc…`のいずれの形式にも対応しています。

## 実装

- Rubyバインディング: [mrblib/espnow.rb](mrblib/espnow.rb)、[src/mruby/espnow.c](src/mruby/espnow.c)
- ESP32向け実装: [../../components/nunui-espnow/espnow.c](../../components/nunui-espnow/espnow.c)
- 受信箱と送信結果の管理: [../../components/nunui-espnow/espnow_core.c](../../components/nunui-espnow/espnow_core.c)

C側（`common/components/nunui-espnow/`）は、ESP-IDFの代わりのスタブ（`common/test/stub/espnow/`）とともに、ホストで`rake test:c`により確かめます。
