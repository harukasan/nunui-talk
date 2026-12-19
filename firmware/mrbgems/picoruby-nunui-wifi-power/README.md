# picoruby-nunui-wifi-power

Wi-Fiの省電力モードの切り替えと、アクセスポイント切断時の自動再接続を行うmrbgemです。`WiFiPower`モジュールを提供します。

既定の省電力モードではアクセスポイントのビーコン（102.4ms間隔）までパケットが待たされ、TLSハンドシェイクが約1秒遅くなります。通信中だけ省電力を切ることで応答を速くしています。

## 使い方

```ruby
WiFiPower.keep_connected

WiFiPower.awake do
  # このブロック内はWi-Fi省電力を無効化（ネスト可能）
end

WiFiPower.lost?       # => 切断中なら true
WiFiPower.reconnects  # => 再接続できた回数
```

## API

| メソッド | 内容 |
|---|---|
| `WiFiPower.awake { ... }` | ブロックの実行中のみWi-Fi省電力モードを無効化します。ネストでき、一番外側のブロック終了時に省電力へ戻します |
| `WiFiPower.keep_connected` | アクセスポイントとの切断を監視し、直前の接続情報で自動再接続（即時、1秒、2秒、4秒、8秒、以降10秒間隔）を有効にします。初回接続の完了後に呼び出します |
| `WiFiPower.lost?` | 切断してからIPアドレスを再取得するまでの間`true`を返します |
| `WiFiPower.reconnects` | 切断後に再接続してIPアドレスを取得した回数を返します |

## 実装

- Rubyバインディング: [mrblib/wifi_power.rb](mrblib/wifi_power.rb)、[src/mruby/wifi_power.c](src/mruby/wifi_power.c)
- ESP32向け実装: [../../components/nunui/wifi_power.c](../../components/nunui/wifi_power.c)
