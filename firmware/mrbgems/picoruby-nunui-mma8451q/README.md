# picoruby-nunui-mma8451q

3軸加速度センサーMMA8451Q（I2Cのアドレス`0x1D`）のmrbgemです。`MMA8451Q`クラスを提供します。測定範囲は±2g、出力レートは400Hzで使います。

## 使い方

```ruby
i2c = I2C.new(unit: :ESP32_I2C1, frequency: 400_000, sda_pin: 11, scl_pin: 10)
sensor = MMA8451Q.new(i2c, int1: GPIO.new(3, GPIO::IN))
sensor.start
sensor.acceleration      # => [x, y, z]（単位はmg）
sensor.detect_taps(1000) # 1000mgをこえるタップを検出する
sensor.tapped?           # => タップ1回につき1度だけtrue
sensor.detect_falls(threshold_mg: 315, ms: 120)
sensor.fell?             # => 前回の呼び出しからあとに落下していればtrue
```

## API

| メソッド | 内容 |
|---|---|
| `MMA8451Q.new(i2c, int1: nil)` | センサーがつながっている`I2C`と、INT1につながっている入力の`GPIO`を渡します。通信は行いません |
| `#start` | 測定範囲と出力レートを設定し、測定を始めます |
| `#who_am_i` | WHO_AM_Iレジスタの値です。正しく通信できていれば`MMA8451Q::WHO_AM_I`（`0x1A`）です |
| `#acceleration` | 3軸の値を読み、mgに変換した配列`[x, y, z]`を返します。読み取りに失敗すると`IOError`を送出します |
| `#detect_taps(threshold_mg)` | いずれかの軸で、しきい値をこえて50ms以内に戻る動きをタップとして検出し、INT1に出します。検出のあと200msと、落下のあと1秒（着地と、そのあところがり落ちた衝撃）は、タップを検出しません |
| `#tap_threshold_mg`、`#tap_threshold_mg=` | タップのしきい値です。変えても測定は止まりません。それまでのタップの記録は消えます |
| `#tapped?` | タップを検出していれば`true`を返し、記録を消します |
| `#pulse_source` | 最後に`tapped?`が返したタップの`PULSE_SRC`レジスタの値です（ビット4〜6が軸、ビット0〜2が向き） |
| `#clear_taps` | タップの記録を消します |
| `#detect_falls(threshold_mg:, ms:)` | 3軸すべての値がしきい値以下の状態が`ms`（3〜637）続いたら、落下として検出し、INT1に出します。回転しながらの落下は検出できないことがあります |
| `#fell?` | 落下を検出していれば`true`を返し、記録を消します。落下が続いている間は、`ms`ごとにまた`true`になります |
| `#self_test=` | センサーの自己診断機能を切り替えます。オンにすると値が少し動きます |

`int1`を渡すと、`tapped?`と`fell?`は、INT1がLowのときだけセンサーを読みます。タップと落下は同じINT1を使うので、どちらを呼んでも両方の記録を読み、もう一方は次にそのメソッドを呼ぶまで覚えておきます。

しきい値は63mg単位で、63〜8001mgに丸めます。

## `acceleration`をCで書いている理由

ESP32-S3上では、`I2C#read`で読んでRubyでmgに変換すると、1回に約2.7ms（ブロックを使わない書き方でも約1.6ms）かかります。このうちI2Cの通信は約0.2msで、残りの多くはRuby側の処理です。読み取りから変換までをCで行うと、約0.7msになります（2026-12-22に実機で測定した中央値）。

## 実装

- レジスタの設定、タップ、落下: [mrblib/mma8451q.rb](mrblib/mma8451q.rb)（テストは[test/mma8451q_test.rb](../../test/mma8451q_test.rb)）
- 加速度の読み取りと変換: [src/read.c](src/read.c)（テストは[test/c/mma8451q_test.c](../../test/c/mma8451q_test.c)。`rake test:c`で実行）と、そのRubyバインディング[src/mruby/mma8451q.c](src/mruby/mma8451q.c)

## 参考資料

- NXP（Freescale）AN4070: 落下の検出
- NXP（Freescale）AN4072: タップの検出
- NXP（Freescale）AN4076: 動作モードとデータ形式
