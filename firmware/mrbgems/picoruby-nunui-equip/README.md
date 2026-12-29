# picoruby-nunui-equip

左手のペンライト（`LINE_R`）への寄生給電とLED制御を行うmrbgemです。`Equip`モジュールを提供します。

SN74LVC4245A経由で`LINE_R`をアイドルHigh（5V）に保ち、ペンライト側の100µFコンデンサを充電しながら、短いLowパルスでWS281x（SK6812）のフレームを送信します。給電中はセンスピン（G2）の電圧をCのタイマーで監視し、短絡を検出したら数ミリ秒以内に`LINE_R`を遮断します。

## 使い方

```ruby
Equip.init(data: 4, oe: 5, sense: 2)
Equip.start             # => :on または :short
Equip.show(255, 0, 64)  # SK6812 1灯を点灯（max_brightnessで制限）
Equip.stop
```

## API

| メソッド | 内容 |
|---|---|
| `Equip.init(data:, oe:, sense:)` | データピン（RMT）、OE#ピン、短絡監視用のセンスピンを初期化します。初期状態はオフです |
| `Equip.start` | ソフトスタートで`LINE_R`の給電を開始し、短絡をチェックします。状態（`:on`または`:short`）を返します |
| `Equip.show(r, g, b)` / `Equip.show([r, g, b], ...)` | RGB値を指定してLEDへフレームを送信します。複数LEDは配列で渡せます。現在の状態（`:off` / `:on` / `:short`）を返します |
| `Equip.stop(touch: true)` | データピンをLowにしたあとOE#をHighにして`LINE_R`を止めます。`touch: false`にすると、給電していなかったときも含めてパッドのタッチ走査を止めたままにします。ペンライトをつけたまま遮断して電圧を読む用途に使います |
| `Equip.state` | 現在の状態（`:off` / `:on` / `:short`）を返します |
| `Equip.max_brightness=(level)` | 輝度の上限を設定します（0〜255、既定値は約30%） |
| `Equip.sense_mv` | 起動チェックまたは短絡監視で最後に計測したセンスピンの電圧（mV）を返します |

## 実装

- Rubyバインディング: [mrblib/equip.rb](mrblib/equip.rb)、[src/mruby/equip.c](src/mruby/equip.c)
- ESP32向け実装: [../../components/nunui/equip.c](../../components/nunui/equip.c)

短絡検出後は一定時間`Equip.start`による再起動を拒否します。また、給電中と`Equip.stop(touch: false)`のあとは同じピン（G2）のタッチ走査を`Pad`側で自動的に停止します。
