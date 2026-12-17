# nunui firmware

nunuiの本体基板（[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)のキャリア基板）で動くファームウェア。PicoRuby（R2P2-ESP32、mruby VM）を使う。

M5Stamp-S3BatのモジュールはESP32-S3-PICO-1-N8R8（8MBフラッシュ、8MBのOctal PSRAM）。RubyのヒープはPSRAMに取る。

起動すると`app/app.rb`が動き、「じゅんびできたよ」と言ってから、頭のタップかウェイクワードを待つ。

## 構成

| パス | 内容 |
|---|---|
| `R2P2-ESP32/` | submodule。`patches/*.patch`をR2P2-ESP32に、`patches/picoruby/*.patch`をその中のPicoRubyに当てて使う |
| `build_config/xtensa-esp-nunui.rb` | R2P2のbuild_configをコピーしたもの。変更点には`nunui:`と書いてある |
| `sdkconfig.defaults`、`partitions.csv` | M5Stamp-S3Bat用（8MBフラッシュ、Octal PSRAM）。PicoRubyのlittlefsがアドレス（0x210000）を固定しているので、storageはR2P2と同じ位置。アプリはTFLite Microで2MBを超えたので、storageの後ろ（0x310000、4MB）に移した |
| `main/main.c` | PicoRubyの起動前に、右手のLINE_Rを切り離し、M5PM1で5V_OUTを有効にする |
| `mrbgems/picoruby-pdm-mic/` | PDMマイクのgem（Rubyのバインディング） |
| `mrbgems/picoruby-nunui-wake-word/` | ウェイクワードのgem（`WakeWord`）。実装は`components/nunui/wake_word.cc` |
| `components/microfrontend/` | TensorFlowの音声特徴量（microfrontend）をそのまま持ってきたもの（Apache-2.0） |
| `mrbgems/picoruby-nunui-espnow/` | ESP-NOWのgem。リレーボードに声を中継する |
| `mrbgems/picoruby-nunui-wifi-power/` | Wi-Fiの省電力の切り替え（`WiFiPower.awake`）と、切れたときのつなぎ直し（`WiFiPower.keep_connected`） |
| `mrbgems/picoruby-nunui-pad/`、`mrbgems/picoruby-nunui-equip/` | 手のひらの接点（タッチと電圧）と、右手につなぐペンライト |
| `mrbgems/picoruby-nunui-wsmask/` | WebSocketのフレームのマスクをCで行う（`picoruby-net-websocket`用） |
| `components/nunui/` | gemのESP32向けの実装（I2SのPDM受信とリングバッファ、ESP-NOW、ウェイクワードなど） |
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
3. `rake build flash`する。起動すると会話を待つ

`nui.json`に`"live_path": "/v1/live"`を書くと、WebSocketで話す。サーバーが話し終わりを聞き分けて返事をする。まわりがうるさくて話し終わりが聞き分けられないときは、2回目のタップでそこまでの音を送り、返事を待つ。

## Wi-Fiが切れたとき

アクセスポイントが切れても、電源を入れ直さずにつなぎ直す（`WiFiPower.keep_connected`）。

- つなぎ直すのはESP-IDFのイベントのタスクで、Rubyは`WiFiPower.lost?`と`WiFiPower.reconnects`を見るだけ（`Nui#tend_wifi`）
- アドレスが取れないまま15秒たったときや、アドレスを失ったとき（`LOST_IP`）も、切ってつなぎ直す
- 切れている間に頭をたたくと「わいふぁいに/つながっていないよ」と言い、つながったら「わいふぁいに/つながったよ」と言う

## ウェイクワード

頭をたたく代わりに、ウェイクワードを言っても話し始められる。`nui.json`に、microWakeWordのモデルのマニフェストを書く。

```json
"wake_word": "/etc/wake_word/nunui_kiite.json",
"wake_vad": "/etc/wake_word/vad.json"
```

- モデルはマイクの読み取りタスク（C、コア1）の中で、30msごとに動く。Rubyは`WakeWord.heard?`で聞き取ったかを見るだけ（`app/nui/wake.rb`）
- nunuiが話している間とサーバーと話している間は止める。自分の声や返事の中の言葉で、次の会話が始まらないようにするため
- `wake_vad`（音声検出のモデル）があると、声が聞こえたときだけ聞き取る。音楽や物音での誤検出が減る
- `wake_word`がなければ、これまでどおりタップだけで動く。モデルを読み込めないときもタップだけになる
- リポジトリにはまだモデルを入れていない。使うモデルを`storage/etc/wake_word/`に置いてから書き込む
- ぬいで使っているのは「ぬぬい、きいて」（`nunui_kiite.tflite`と`nunui_kiite.json`）。公開できるデータだけで学習したものを、別のPRで同梱する（学習に使った録音などの音声データはリポジトリに入れない）
- 音声検出のモデルは、ESPHomeが公開している[esphome/micro-wake-word-models](https://github.com/esphome/micro-wake-word-models)の`models/v2/vad.json`と`vad.tflite`（Apache-2.0）を使う。英語の「Okay Nabu」（`okay_nabu.*`）も同じ場所にあり、試しに動かすのに使える
- 2026-12-17の実機の確認（しきい値0.97、VADあり）では、ふだんの距離で20回中20回聞き取り、「ねえねえ、きいて」10回で1回、「ねえ、きいて」10回で0回誤って反応した
- 実機での確認は`load "/home/bringup/wake.mrb"`。1秒ごとに確率の最大値、推論の回数と時間を出し、聞き取るとチャイムを鳴らす。試すモデルは`app/bringup/wake.rb`の先頭で変える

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
- リレーボードは、受け取った行（`relay board: heard 12 こんにちわ。`）と、捨てたメッセージとその理由（送り主が違う、暗号化されていない、HMACが合わない、中継しないコマンドなど）をログに出す。`rake monitor`で見られる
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

リレーボードは、予備の本体基板（Stamp-S3Bat）をそのまま使う。ATMC071は本体基板と同じピンにつなぐ。

## 起動時の電源

M5PM1（I2C 0x6E、G48 = SDA、G47 = SCL）のGPIO1が5V_OUTの昇圧を有効にする。電源を入れた直後は切れていて、ATMC071のアンプとLINE_Rのレベル変換が動かない。ATMC071はVA（5V）≥ VD（3.3V）が条件なので、`main/main.c`がPicoRubyより先に有効にし、USBとVBATの電圧をログに出す。M5PM1のADCは5V_OUTを測れないので（USB VBUSと5V_INピンを測る）、5V_OUTが出ているかはテスターで確かめる。

M5PM1のレジスタ（m5stack/M5PM1ライブラリのソースとデータシートから）:

| 操作 | レジスタ | 内容 |
|---|---|---|
| 転送の形 | — | 読み出しは「レジスタ番号を書いて STOP なし → 読む」。16bit 値はリトルエンディアン。各転送の間に 0.5〜1ms 空ける |
| 起こす | — | アドレスだけの転送 (NACK でよい) のあと 10ms 待つ。SLP_TO が 0 ならスリープしない |
| ID | 0x00 / 0x01 | 0x50 / 0x20 |
| I2C 設定 | 0x09 | 既定 0x00 (100kHz、スリープなし)。触らない |
| GPIO1 を GPIO 機能に | 0x16 | bit3:2 = 00 |
| プルなし | 0x14 | bit3:2 = 00 |
| 出力 High | 0x11 | bit1 = 1 |
| プッシュプル | 0x13 | bit1 = 0 (既定は全ピンがオープンドレイン) |
| 出力にする | 0x10 | bit1 = 1 |
| 電源保持 | 0x07 | bit1 = 0 を確かめる |
| 電圧 (mV) | 0x22 / 0x24 / 0x26 | VBAT / VIN / 5VINOUT。Stamp-S3Bat では VIN は 5V_IN ピン (本体基板では未接続)、5VINOUT は USB VBUS。5V_OUT (昇圧の出力) を測る ADC はない |
| シャットダウン | 0x0C | 120ms 待ってから 0xA1 を書く (0xA2 で再起動) |

- 0x06 (PWR_CFG) の bit3 (BOOST5V_EN) は PM1 の 10 番ピンを動かすが、Stamp-S3Bat では未接続。5V_OUT の昇圧 (SY7088) の EN は GPIO1 (5VOUT_EN) だけ
- リセットやダウンロードモードで 0x10、0x11、0x16 は 0x00 に、0x13 は 0x1F に戻るので、起動のたびに設定する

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
