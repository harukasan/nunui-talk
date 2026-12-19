# picoruby-nunui-pad

手のひらの接点（G1・G2）の静電容量タッチと電圧を読み取るmrbgemです。`Pad`モジュールを提供します。

同じピンでタッチ検出とペンライト装着判定用の電圧読み取りを兼用しているため、電圧計測時はタッチ走査を一時停止して読み取ります。

## 使い方

```ruby
Pad.touch_start(1, 2)
Pad.touch(2)            # => 平滑化されたタッチ値（触ると大きくなる）
Pad.read_mv(2)          # => 内部プルアップ時の電圧（mV）
Pad.read_mv(2, :down)   # => 内部プルダウン時の電圧（mV）
Pad.touch_stop
```

## API

| メソッド | 内容 |
|---|---|
| `Pad.touch_start(*pins)` | 指定したGPIOピンでタッチ走査を開始します |
| `Pad.touch_stop` | タッチ走査を停止します |
| `Pad.touch(pin)` | 指定ピンの平滑化されたタッチ値を返します。走査中でない場合は`nil`を返します |
| `Pad.read_mv(pin, pull = :up)` | 指定ピンの電圧（mV、8回平均）を返します。`pull`には`:none`、`:up`、`:down`を指定できます |

## 実装と注意点

- Rubyバインディング: [mrblib/pad.rb](mrblib/pad.rb)、[src/mruby/pad.c](src/mruby/pad.c)
- ESP32向け実装: [../../components/nunui/pad.c](../../components/nunui/pad.c)
- このgemがADC1ユニットを占有するため、同じ起動中に`picoruby-adc`の`ADC`クラスは併用できません。
- C APIには`Equip`からG2のタッチ走査を一時除外するための`Pad_block_touch`があります。
