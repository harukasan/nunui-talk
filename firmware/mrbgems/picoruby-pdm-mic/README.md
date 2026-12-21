# picoruby-pdm-mic

PDMマイクから16-bitリトルエンディアンのモノラルPCMを録音するmrbgemです。`PDMMic`クラスを提供します。

I2S0のPDM受信で取得したサンプルからDCオフセットを除去し、指定したゲインで増幅（16-bitにクリップ）してリングバッファへ蓄積します。ウェイクワード検出（`picoruby-nunui-wake-word`）が有効な場合は、読み取りタスクからそのままサンプルを供給します。

## 使い方

```ruby
mic = PDMMic.new(clk: 7, data: 6, gain: 4)
mic.start
pcm = mic.read(3200) # 16kHzで最大100ms分、未到達なら ""
mic.stop
```

## API

| メソッド | 内容 |
|---|---|
| `PDMMic.new(clk:, data:, rate: 16000, buffer_bytes: 16384, gain: 1)` | ピン番号・サンプリング周波数・リングバッファサイズ（バイト）・ゲインを指定してインスタンスを作ります |
| `mic.rate` | 設定されたサンプリング周波数を返します |
| `mic.start` | 録音を開始し、`self`を返します |
| `mic.read(max)` | リングバッファから最大`max`バイトをノンブロッキングで読み取り、文字列で返します |
| `mic.clear` | リングバッファ内の未読データを破棄し、破棄したバイト数を返します |
| `mic.overflowed?` | リングバッファが溢れてサンプルを取りこぼしたかを返し、フラグをクリアします |
| `mic.probe(freqs)` | 最大12個の周波数（Hz、サンプリング周波数の半分未満）の強さを100msごとに測り始めます（Goertzel）。空の配列で止めます |
| `mic.probe_levels` | 直前の100msの各周波数の強さを0.1dB単位の整数の配列で返します。前回から新しい100msが終わっていなければ`nil` |
| `mic.stop` | 録音を停止します |

16kHzより高いサンプリング周波数（`rate: 48000`など）では、PDMクロックを128倍ではなく64倍のオーバーサンプリングにします（48kHzで3.072MHz）。このときウェイクワードには供給しません（モデルは16kHz専用です）。

## 実装

- Rubyバインディング: [mrblib/pdm_mic.rb](mrblib/pdm_mic.rb)、[src/mruby/pdm_mic.c](src/mruby/pdm_mic.c)
- ESP32向け実装: [../../components/nunui/pdm_mic.c](../../components/nunui/pdm_mic.c)
