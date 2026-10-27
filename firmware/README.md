# nunui firmware

M5Capsule（ESP32-S3FN8）で動くファームウェア。PicoRuby（R2P2-ESP32、mruby VM）を使う。

M5CapsuleにはPSRAMがない。Rubyのヒープ（220KB）とWiFiやTLSが、内部のSRAMを分け合っている。

## 構成

| パス | 内容 |
|---|---|
| `R2P2-ESP32/` | submodule。`patches/`を当てて使う |
| `build_config/xtensa-esp-nunui.rb` | R2P2のbuild_configをコピーしたもの。変更点には`nunui:`と書いてある |
| `sdkconfig.defaults`、`partitions.csv` | M5Capsule用（8MBフラッシュ、IRAMのコードをフラッシュに移す）。PicoRubyのlittlefsがアドレスを固定しているので、パーティションはR2P2と同じ配置 |
| `main/main.c` | 電源保持のG46をHIGHにしてからPicoRubyを起動する |
| `mrbgems/picoruby-pdm-mic/` | PDMマイクのgem（Rubyのバインディング） |
| `components/nunui/` | gemのESP32向けの実装（I2SのPDM受信とリングバッファ） |
| `app/` | デバイスで動くRubyのコード。`rake build`のときにPCで`.mrb`にコンパイルして`storage/home/`に置く |
| `storage/` | littlefsに焼き込むファイル |

## ビルドと書き込み

ESP-IDF v5.5を読み込んでから実行する。ESP-IDFのPythonの環境は、`mise.toml`で固定したPython 3.13で作る。

```sh
git clone -b release/v5.5 --recursive https://github.com/espressif/esp-idf.git ~/works/esp/esp-idf
PATH=$(mise where python)/bin:$PATH ~/works/esp/esp-idf/install.sh esp32s3   # このリポジトリの中で実行する
```

```sh
export IDF_PYTHON_ENV_PATH=~/.espressif/python_env/idf5.5_py3.13_env
source ~/works/esp/esp-idf/export.sh

rake setup            # submodule、パッチ、ホスト用のPicoRuby
rake build flash      # build_configを変えたときは先に rake clean_picoruby
rake monitor
```

書き込み先のポートは`PORT`で指定する。指定しなければ、Linuxでは`/dev/ttyACM0`、macOSでは見つかった`/dev/cu.usbmodem*`を使う。macOSでは、`rake setup`がHomebrewの`openssl@3`を使ってホスト用のPicoRubyをビルドするので、`brew install openssl@3`しておく。

WiFiの設定は`rake wifi_config SSID=... PASSWORD=... UNIQUE_ID=...`で`storage/etc/network/wifi.yml`に書き出す。`UNIQUE_ID`はデバイスの`irb`で`Machine.unique_id`を実行すると出る。このファイルはgitに入れない。

## 動かし方

1. `storage/etc/nui.json.example`をコピーして`storage/etc/nui.json`を作り、サーバーのホストとポートを書く（gitには入れない）
2. PCで`cd ../server && pnpm run dev:lan`を起動する
3. `rake build flash`して、ボタン（G42）を押しながら話し、離す

起動時にボタンを押したままにすると、`app.rb`を動かさずにシェルが起動する。マイクの音を確かめたいときは、`nui.json`の`talk_path`を`/mic`にし、送り先を`tools/pcm-sink.rb`にする。

## メモリについて

- Rubyのヒープは220KB（`HEAP_SIZE`）。使わないgemを外して、シェルの待機中に80KBほど空くようにしている
- 自分たちのコードはPCでコンパイルする。デバイス上でコンパイルするのは、サーバーから届く短いコードだけにする
- PicoRubyのタスクのスタックは16KB（`PICORB_TASK_STACK_SIZE`）。R2P2の既定の8KBだと、Sandboxでコードをコンパイルしたときにあふれてヒープを壊す

## M5Capsuleのピン

| 用途 | ピン |
|---|---|
| PDMマイク | CLK G40、DATA G41 |
| ブザー | G2（PWM） |
| ボタン | G42（アクティブロー） |
| 電源保持 | G46 |
