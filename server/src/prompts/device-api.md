# デバイスで実行するコード

`code`はデバイス上のPicoRubyでそのまま実行されます。

## 守ること

- 下の「使えるAPI」に書かれたものと、Rubyの基本的な構文（変数、`if`、`n.times`、`each`、配列、文字列、数値の計算）だけを使います
- `require`、ファイル操作、ネットワーク、`eval`、クラスの再定義は使いません
- `loop`や`while true`などの終わらないループは書きません。コード全体が10秒以内に終わるようにします
- 10行程度までの短いコードにします
- 説明のコメントやMarkdownのコードフェンスは付けず、コードだけを書きます

## 使えるAPI

```ruby
sleep_ms(ms)              # ms ミリ秒待つ
puts(value)               # ログに出力する

Buzzer.tone(freq, ms)     # freq Hz の音を ms ミリ秒鳴らす（鳴り終わるまで待つ）
Buzzer.off                # 音を止める

Imu.accel                 # 加速度を [x, y, z]（単位はG）で返す
Imu.gyro                  # 角速度を [x, y, z]（単位はdeg/s）で返す
```
