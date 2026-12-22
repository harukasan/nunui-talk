# picoruby-nunui-mma8451q

加速度センサーMMA8451Qの3軸の値を、1回の呼び出しで読み取るmrbgemです。`MMA8451Q`クラスを提供します。

ESP32-S3上では、`I2C#read`で読んでRubyでmgに変換すると、1回に約2.7ms（ブロックを使わない書き方でも約1.6ms）かかります。このうちI2Cの通信は約0.2msで、残りの多くはRuby側の処理です。読み取りから変換までをCで行うと、約0.7msになります（2026-12-22に実機で測定した中央値）。

センサーの設定（測定範囲、出力レート、タップの検出など）は[app/lib/nui/imu.rb](../../app/lib/nui/imu.rb)で行います。

## 使い方

```ruby
i2c = I2C.new(unit: :ESP32_I2C1, frequency: 400_000, sda_pin: 11, scl_pin: 10)
sensor = MMA8451Q.new(i2c)
sensor.acceleration # => [x, y, z]（単位はmg）
```

## API

| メソッド | 内容 |
|---|---|
| `MMA8451Q.new(i2c)` | `i2c`につながっている、アドレス`0x1D`のセンサーを使います。センサーとの通信や設定は行いません。`I2C`以外を渡すと`TypeError`を送出します |
| `#acceleration` | 3軸の値を読み、mgに変換した配列`[x, y, z]`を返します。測定範囲は±2gを前提とします。読み取りに失敗すると`IOError`を送出します |

## 実装

- 読み取りと変換: [src/read.c](src/read.c)（テストは[test/c/mma8451q_test.c](../../test/c/mma8451q_test.c)。`rake test:c`で実行）
- Rubyバインディング: [src/mruby/mma8451q.c](src/mruby/mma8451q.c)
