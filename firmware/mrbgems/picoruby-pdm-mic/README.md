# picoruby-pdm-mic

PDMマイクから16-bitリトルエンディアンのモノラルPCMを録音するmrbgemです。`PDMMic`クラスを提供します。

I2S0のPDM受信で取得したサンプルからDCオフセットを除去し、指定したゲインで増幅（16-bitにクリップ）してリングバッファへ蓄積します。ウェイクワード検出（`picoruby-nunui-wake-word`）が有効な場合は、読み取りタスクからそのままサンプルを供給します。`ToneListener`（`PDMMic.tone_start`など）が7kHzより高い音を聞く間は、マイクを48kHzで読み、録音とウェイクワードには間引いた16kHzのサンプルを渡します。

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
| `mic.stop` | 録音を停止します |

## 実装

- Rubyバインディング: [mrblib/pdm_mic.rb](mrblib/pdm_mic.rb)、[src/mruby/pdm_mic.c](src/mruby/pdm_mic.c)
- ESP32向け実装: [../../components/nunui/pdm_mic.c](../../components/nunui/pdm_mic.c)、48kHzから16kHzへの間引きは[../../components/nunui/mic_decimator.c](../../components/nunui/mic_decimator.c)
