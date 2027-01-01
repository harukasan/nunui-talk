# picoruby-nunui-wake-word

microWakeWordのストリーミングモデル（TFLite Micro）でウェイクワードを検出するmrbgemです。`WakeWord`クラスを提供します。

`PDMMic`の読み取りタスク（C実装）が16kHzの音声サンプルをそのまま供給し、10msごとに40次元のログメル特徴量を計算して推論します。ウェイクワード用のスロット（`WakeWord::WORD`）に加え、音声区間検出モデル用のスロット（`WakeWord::VAD`）を併用することで、音楽や環境音による誤検出を抑えられます。

## 使い方

```ruby
WakeWord.load("/etc/wake_word/nunui_kiite.json")
WakeWord.load("/etc/wake_word/vad.json", WakeWord::VAD) # 任意

if WakeWord.heard?
  # ウェイクワードを検出
end

WakeWord.enabled = false # 発話中などは推論を一時停止
```

モデルファイルはmicroWakeWordのマニフェスト（`.json`）と同じディレクトリに配置した`.tflite`を読み込みます。`feature_step_size`は`10`のみ対応しています。

## API

| メソッド・定数 | 内容 |
|---|---|
| `WakeWord::WORD` / `WakeWord::VAD` | モデルを読み込むスロット番号（`0` / `1`） |
| `WakeWord.load(path, slot = WORD, cutoff: nil, window: nil)` | マニフェストJSONからモデルをスロットへ読み込み、マニフェストのHashを返します。`cutoff`（0.0〜1.0）と`window`でマニフェストの設定を上書きできます |
| `WakeWord.unload(slot)` | 指定スロットのモデルを解放します |
| `WakeWord.enabled=(bool)` / `WakeWord.enabled?` | 推論の有効・無効を切り替えます。無効時はサンプルを破棄してCPU負荷を抑えます |
| `WakeWord.heard?` | 前回呼び出し以降にウェイクワードを1回以上検出していれば`true`を返します |
| `WakeWord.take_detections` | 前回呼び出し以降の検出回数を返し、カウンタをクリアします |
| `WakeWord.peak(slot = WORD)` | 前回呼び出し以降の平均確率の最大値（0.0〜1.0）を返し、クリアします。しきい値調整に使います |
| `WakeWord.audio_bytes` | 検出したときまでの1秒の音のうち、まだ取り出していないバイト数を返します。検出していなければ`0`です |
| `WakeWord.take_audio(max)` | その音（16kHz、16bit、モノラル）を古いほうから最大`max`バイト取り出します。なくなると空の文字列を返します |
| `WakeWord.reset` | 直近の推論履歴、検出したときの音、未取得の検出カウントをクリアします |
| `WakeWord.take_stats` | 前回呼び出し以降の推論統計`[実行回数, 平均時間(µs), 最大時間(µs)]`を返し、クリアします |

## 実装

- Rubyバインディング: [mrblib/wake_word.rb](mrblib/wake_word.rb)、[src/mruby/wake_word.c](src/mruby/wake_word.c)
- ESP32向け実装: [../../components/nunui/wake_word.cc](../../components/nunui/wake_word.cc)
- 音声特徴量抽出: [../../components/microfrontend/](../../components/microfrontend/)
- 利用前に`PDMMic`を開始しておく必要があります。
