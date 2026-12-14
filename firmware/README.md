# nunui firmware

nunuiの本体基板（M5Stamp-S3Batのキャリア基板）で動くファームウェア。PicoRuby（R2P2-ESP32、mruby VM）を使う。

M5Stamp-S3BatのモジュールはESP32-S3-PICO-1-N8R8（8MBフラッシュ、8MBのOctal PSRAM）。RubyのヒープはPSRAMに取る。

もとはM5Capsule向けに書いたもので、本番基板への移植中。会話（録音してサーバーに送る）は、頭のタップで録音を始められるようになるまで止めてあり、起動するとシェルになる。

## 構成

| パス | 内容 |
|---|---|
| `R2P2-ESP32/` | submodule。`patches/*.patch`をR2P2-ESP32に、`patches/picoruby/*.patch`をその中のPicoRubyに当てて使う |
| `build_config/xtensa-esp-nunui.rb` | R2P2のbuild_configをコピーしたもの。変更点には`nunui:`と書いてある |
| `sdkconfig.defaults`、`partitions.csv` | M5Stamp-S3Bat用（8MBフラッシュ、Octal PSRAM）。PicoRubyのlittlefsがアドレスを固定しているので、パーティションはR2P2と同じ配置 |
| `main/main.c` | PicoRubyの起動前に、右手のLINE_Rを切り離し、M5PM1で5V_OUTを有効にする |
| `mrbgems/picoruby-pdm-mic/` | PDMマイクのgem（Rubyのバインディング） |
| `mrbgems/picoruby-nunui-espnow/` | ESP-NOWのgem。リレーボードに声を中継する |
| `components/nunui/` | gemのESP32向けの実装（I2SのPDM受信とリングバッファ、ESP-NOWなど） |
| `app/` | デバイスで動くRubyのコード。`rake build`のときにPCで`.mrb`にコンパイルして`storage/home/`に置く |
| `storage/` | littlefsに焼き込むファイル |

## ビルドと書き込み

ESP-IDF v5.5.5を読み込んでから実行する。`release/v5.5`ブランチの先頭（v5.5.6の手前）でビルドすると、アプリが起動直後に止まった。ESP-IDFのPythonの環境は、`mise.toml`で固定したPython 3.13で作る。

```sh
git clone -b v5.5.5 --recursive https://github.com/espressif/esp-idf.git ~/works/esp/esp-idf
PATH=$(mise where python)/bin:$PATH ~/works/esp/esp-idf/install.sh esp32s3   # このリポジトリの中で実行する
```

```sh
export IDF_PYTHON_ENV_PATH=~/.espressif/python_env/idf5.5_py3.13_env
source ~/works/esp/esp-idf/export.sh

rake setup            # submodule、パッチ、ホスト用のPicoRuby
rake build flash      # build_configを変えたときは先に rake clean_picoruby
rake monitor
```

`sdkconfig.defaults`を変えると、`rake build`が古い`sdkconfig`を消して作り直す。

書き込み先のポートは`PORT`で指定する。指定しなければ、Linuxでは`/dev/ttyACM0`、macOSでは見つかった`/dev/cu.usbmodem*`を使う。macOSでは、`rake setup`がHomebrewの`openssl@3`を使ってホスト用のPicoRubyをビルドするので、`brew install openssl@3`しておく。

書き込めないときは、PWRボタンを3秒ほど長押ししてダウンロードモードにする。

WiFiの設定は`rake wifi_config SSID=... PASSWORD=... UNIQUE_ID=...`で`storage/etc/network/wifi.yml`に書き出す。`UNIQUE_ID`はデバイスの`irb`で`Machine.unique_id`を実行すると出る。パスワードは`UNIQUE_ID`で暗号化されるので、デバイスを替えたら作り直す。このファイルはgitに入れない。

## 動かし方

1. `storage/etc/nui.json.example`をコピーして`storage/etc/nui.json`を作り、サーバーのホストとポートを書く（gitには入れない）
2. PCで`cd ../server && pnpm run dev:lan`を起動する
3. `rake build flash`する。会話は移植中で、今はシェルが起動する

`nui.json`に`"live_path": "/v1/live"`を書くと、WebSocketで話す。サーバーが話し終わりを聞き分けて返事をする。まわりがうるさくて話し終わりが聞き分けられないときは、2回目のタップでそこまでの音を送り、返事を待つ。

## 生成コードから使えるもの

サーバーが返したコードは、`app/nui/runner.rb`がSandboxで会話と並べて動かす。使えるAPIは`app/nui/device.rb`にあり、LLMへの説明（`server/src/prompts/device-api.md`）とホスト用のスタブ（`tools/stub/device.rb`）をそろえておく。

- `say(kana)`、`listen(choices = nil, seconds: 8)`、`Chime.ring`は、コードのタスクが`DeviceRequest`で頼み、会話のループ（`Nui#serve_request`）が行う。音声チップのUART、マイク、サーバーへの接続はループが持っているため
- `listen`は開始のチャイムを鳴らし、`/v1/hear`に音を送る。選択肢があればそのどれかか`nil`、なければ聞き取った文章を返す
- `listen`の間に頭をたたくと、そこまでの音を聞き取って返す
- ループが頼みごとをしていた時間は、コードの制限時間（`seconds`の1.5倍と10秒）に数えない

マイクの音を確かめたいときは、`nui.json`の`talk_path`を`/mic`にし、送り先を`tools/pcm-sink.rb`にする。

## リレーボード（声の中継）

展示では、ぬいがしゃべったことを、別の基板（リレーボード）のATMC071でも同時にしゃべらせられる。リレーボードには大きなスピーカーやライン出力をつなぐ。

ぬいは`Voice`がATMC071に送る行（かな、`#J`、`#S`、`#F`）と停止の`$`を、そのままESP-NOWでリレーボードにも送る（`app/nui/voice_relay.rb`）。リレーボードは受け取った行を自分のATMC071に書く（`app/nui/relay_board.rb`）。音量（`#G`）は送らず、リレーボードは自分の`volume`を使う。サーバーは通らないので、遅れは数ミリ秒で、リレーボードにはmTLSの証明書も要らない。

- ESP-NOWはWi-Fiと同じチャンネルで動く。リレーボードもぬいと同じアクセスポイント（iPhoneのテザリングなど）につなぐ。リレーボードのWi-Fiの設定（`rake wifi_config`）は、リレーボードの`UNIQUE_ID`で作る
- リレーボードのファームウェアはぬいと同じ。`/etc/nui.json`に`"role": "relay"`と書くとリレーボードになる。マイク、加速度センサー、手は使わない
- リレーボードは起動すると、自分のMACアドレスとWi-Fiのチャンネルをログに出し、「りれーぼーど、じゅんびできたよ」と言う。ぬいも起動時に、送り先と自分のMACアドレスとチャンネルをログに出す
- 途中で起動したリレーボードは、それより前の`#S`や`#F`を知らない

ぬいの`/etc/nui.json`に足すもの:

| キー | 内容 |
|---|---|
| `relay_to` | リレーボードのMACアドレス（`"aa:bb:cc:dd:ee:ff"`）か`"broadcast"`。なければ送らない。MACを書くと受信確認と再送があり、broadcastにはない |
| `relay_key` | 暗号化の鍵（16進32桁）。リレーボードと同じものを書く。broadcastは暗号化できないので、`relay_to`にMACが要る。ESP-NOWの暗号化（CCMP）に加えて、各メッセージにこの鍵でHMAC-SHA256（16バイト）を付ける |

リレーボードの`/etc/nui.json`（例は`storage/etc/nui.relay.json.example`）:

| キー | 内容 |
|---|---|
| `role` | `"relay"` |
| `relay_from` | ぬいのMACアドレス（`aa:bb:cc:dd:ee:ff`、`AA-BB-…`、`aabbcc…`のどれでもよい）。書くと、そのぬいの声だけを聞く。なければどのぬいの声も聞く |
| `relay_key` | ぬいと同じ鍵。`relay_from`が要る。書くと、HMACが合うメッセージだけを聞く（ESP-NOWが、ぬいのMACを名乗る平文のフレームを渡してきても聞かない）。合わなかった数はログに出る |
| `volume` | 0〜9。なければ9 |
| `voice_tx`、`voice_rx` | ESP32からATMC071へのピン。なければ本体基板と同じG9、G8 |

鍵は`ruby -rsecurerandom -e 'puts SecureRandom.hex(16)'`などで作る。`nui.json`はgitに入れない。

リレーボードは、予備の本体基板（Stamp-S3Bat）ならそのまま動く。Stamp-S3AをATMC071に直接つなぐ場合は、`BOARD=stamp-s3a rake build flash`でビルドする（PSRAMとM5PM1がない構成。`build-stamp-s3a/`と`sdkconfig.stamp-s3a`を使う）。ATMC071のVAにUSBの5V、VDに3V3をつなぎ、UARTのピンを`voice_tx`と`voice_rx`に書く。PSRAMがないので、Rubyのヒープは内蔵SRAMに160KB取り、WiFiとタスクに残るのは約66KBになる。メモリが足りなければ`HEAP_SIZE`で加減する。Stamp-S3Aの構成は実機で試していない。

## 起動時の電源

M5PM1（I2C 0x6E、G48 = SDA、G47 = SCL）のGPIO1が5V_OUTの昇圧を有効にする。電源を入れた直後は切れていて、ATMC071のアンプとLINE_Rのレベル変換が動かない。ATMC071はVA（5V）≥ VD（3.3V）が条件なので、`main/main.c`がPicoRubyより先に有効にし、USBとVBATの電圧をログに出す。M5PM1のADCは5V_OUTを測れないので（USB VBUSと5V_INピンを測る）、5V_OUTが出ているかはテスターで確かめる。レジスタは[../docs/firmware/implementation-plan.md](../docs/firmware/implementation-plan.md)の§5.3にまとめてある。

## 接続の速さ

タップしてからサーバーにつながるまでの間も録音は続くが、短い発話ではこの時間がそのまま返事の遅れになる。本番（Cloudflare、mTLS）へのTLS接続は、次の3つで2.9〜3.3秒から約1.1秒になり、WebSocketの接続まで含めて約1.4秒になった。ただし、Cloudflare側の都合か、しばらくぶりの1回目は1秒ほど長くかかることがある。

- WiFiの省電力を、話している間だけ切る（`WiFiPower.awake`）。省電力のままだと、サーバーからのパケットはアクセスポイントのビーコン（102.4ms間隔）まで待たされる
- CPUを240MHzにし、mbedTLSの`CONFIG_MBEDTLS_ECP_FIXED_POINT_OPTIM`を有効にする。ESP32-S3には楕円曲線のアクセラレータがない
- `ca.pem`に中間証明書WE1を入れ、P-384の署名の検証を省く

## メモリについて

- Rubyのヒープは1MB（`HEAP_SIZE`）で、PSRAMに取る。WiFiとmbedTLSもPSRAMを使える
- 自分たちのコードはPCでコンパイルする。デバイス上でコンパイルするのは、サーバーから届く短いコードだけにする
- PicoRubyのタスクのスタックは16KB（`PICORB_TASK_STACK_SIZE`）。R2P2の既定の8KBだと、Sandboxでコードをコンパイルしたときにあふれてヒープを壊す

## ピン

全体は[../docs/hardware/nunui-board.md](../docs/hardware/nunui-board.md)にある。Rubyからは`app/nui/board.rb`の`Board`の定数で使う。

| 用途 | ピン |
|---|---|
| PDMマイク | CLK G7、DATA G6 |
| ATMC071（UART、19200bps） | TX G9、RX G8（実機で確認。ネット名はATMC071側から見た名前） |
| MMA8451Q（I2C 0x1D） | SDA G11、SCL G10、INT1 G3 |
| M5PM1（I2C 0x6E、モジュール内部） | SDA G48、SCL G47 |
| LINE_R（右手、SN74LVC4245A経由） | DATA G4、OE# G5（Lowで出力） |
| 手のひらの接点 | 左 G1、右 G2 |
