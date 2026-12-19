# picoruby-nunui-wsmask

WebSocketクライアントフレームのマスク処理（RFC 6455）をC言語で行うmrbgemです。`WebSocketMask`モジュールを提供します。

ESP32-S3上で16kHz音声の100ms分をRubyでマスクすると約1.7秒かかるため、`picoruby-net-websocket`向けの高速化としてC実装にしています。

## 使い方

```ruby
masked = WebSocketMask.apply(payload, mask_key) # mask_key は4バイトの文字列
```

## API

| メソッド | 内容 |
|---|---|
| `WebSocketMask.apply(data, key)` | `data`の各バイトを4バイトの`key`でXORした新しい文字列を返します。`key`が4バイトでない場合は`ArgumentError`を送出します |

## 実装

- C実装・Rubyバインディング: [src/mruby/wsmask.c](src/mruby/wsmask.c)
