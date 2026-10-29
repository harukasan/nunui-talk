# Nunui ファームウェア実装方針

> 一次資料は [nunui-firmware-handoff.md](../nunui-firmware-handoff.md) (2026-10-25) と [project-files](../project-files/) の設計メモ。この文書は、それに KiCad データ (`~/KiCad/nunui-board`、`nunui-mic`、`nunui-lightstick`) から書き出したネットリスト ([hardware/](../hardware/)) と、nunui-talk の既存の実装 (`firmware/`、`server/`) と、`firmware/R2P2-ESP32` サブモジュール (0.3.1-10-g1582232) の調査結果を重ねて、本番基板 (M5Stamp-S3Bat) 向けの実装の順番と置き場所を決めたもの。
> 印の意味はハンドオフと同じ (**[確定] [計算] [推測] [要確認]**)。

## 1. 前提と決定事項

- 展示は **2026-10-31** (PicoRubyKaigi 2026 Assemble のショーケース)。ハンドオフ §12.3 のマイルストーン順に、動くものから作る
- 基板は発注済みで変更しない。G1〜G11 に空きはない
- **本体基板は届いて実装済み** (2026-10-25 時点)。実機での確認を各段階ですぐ行える
- **ペンライトの LED は SK6812SIDE-A**。PL9823 向けの輝度制限は実装しない
- **アクセサリ ID は対象外**。ペンライトには ID 用の 4.7k がまだない。ハンドオフ §8 のうち、ID 抵抗の電圧帯、プルアップの自己較正、受動アクセサリ (おにぎり・小道具マイク)、IR リモコンの識別は実装しない
- **実装は nunui-talk の `firmware/` を本番基板向けに書き換える形で進める**。会話の仕組み (マイク → サーバーで文字起こしと LLM → 返ってきたコードを実行) は M5Capsule 向けにすでに動いているので、それを土台にする
- VM は PicoRuby (mruby)。R2P2-ESP32 は `firmware/R2P2-ESP32` のサブモジュールで、`firmware/patches/` を当てて使う
- マイクは既存の `picoruby-pdm-mic` で、押している間の音声を `StreamPost` でサーバーへ流す。新しい録音 API は作らない
- **録音のきっかけは、まず頭のタップ (MMA8451Q)**。M5Stamp-S3Bat には ESP32 から読めるボタンがない (PWR ボタンは M5PM1 につながっている)。タッチの C の gem ができたら、手を握る操作もきっかけに足す
- **返事 (`speech`) は ATMC071 で読み上げる**。サーバーの LLM には最初から AquesTalk のかな表記で `speech` を出させる
- 右手 LINE_R は「タッチ」と「ペンライト」を **自動判定** で切り替える。判定はハンドオフ §8.4 の「4.7k なし」の方式 (§5.4)
- 提出したプロポーザルは [../picorubykaigi/proposal.md](../picorubykaigi/proposal.md)。展示の内容はこれに合わせる

## 2. KiCad ネットリストとの突き合わせ

`kicad-cli sch export netlist` の結果は、ハンドオフ §3 と `project-files/review/schematic-check-2026-10-04.md` の部品ごとのピン照合に、次の点を除いて一致した。

| 項目 | ネットリスト | ハンドオフ | 扱い |
|---|---|---|---|
| G1〜G11 の割り当て | §3.1 と同じ | §3.1 | [確定] |
| J2 の 8 ピン | §3.3 と同じ | §3.3 | [確定] |
| Stamp のパッド番号 ↔ GPIO | シンボルと M5 公式回路図 (S015) の J3/J5 の並びが一致 | 未照合 | 回路図とは一致した。実機での導通確認は残す |
| PSRAM | ESP32-S3-PICO-1-**N8R8** (Flash 8MB / Octal PSRAM 8MB) | 要確認 | 有りで確定。`CONFIG_SPIRAM_MODE_OCT` を使う |
| ATMC071 の UART の向き | J1.7 = ATMC_RX (G9)、J1.8 = ATMC_TX (G8) | ESP32 の TX = G8、RX = G9 | 実機では **TX = G9、RX = G8** でないと応答しなかった (2026-10-25、[bringup.md](bringup.md))。ネット名は ATMC071 側から見た名前だった。ピンは `Board` の定数にしてある |

## 3. nunui-talk の現状と、足りないもの

`firmware/R2P2-ESP32` (0.3.1-10-g1582232)、ESP-IDF v5.5 を読んだ結果。

| 必要なもの | 現状 | 対応 |
|---|---|---|
| GPIO / ADC / I2C / PWM / IRQ | build_config に入っている | そのまま使う |
| UART (ATMC071) | gem はあるが、M5Capsule のヒープ節約のため build_config から外してある | build_config に戻す |
| RMT のアイドル High | 不可。`picoruby-rmt` の `rmt.c` がレベルを固定し、`eot_level` を設定しない (gem も外してある) | C の gem (§5.1 equip) |
| タッチ | なし | C の gem (`esp_driver_touch_sens`) |
| PDM 録音 | `firmware/mrbgems/picoruby-pdm-mic` と `firmware/components/nunui/pdm_mic.c` で実装済み | `dn_sample_mode` が既定の 8S のままで、16kHz だと CLK 1.024MHz。MSM261DDB020 の下限 1.1MHz を下回るので `I2S_PDM_DSR_16S` にする |
| deep sleep / ext1 | `Machine.sleep` は deep も GPIO ウェイクも未対応 (`EUNSUPPORTED`) | C の gem |
| MedianFilter / IIRFilter | gem はあるが build_config に入っていない | タッチの平滑化で要るときに足す |
| Wi-Fi、TLS、mTLS、HTTP | 実装済み (`rake wifi_config`、`app/nui/tls.rb`、`app/nui/stream_post.rb`) | そのまま使う |
| サーバーから届いたコードの実行 | 実装済み (`app/nui/runner.rb`、Sandbox + タイムアウト) | そのまま使う |
| 外から build_config を差し替える仕組み | `patches/0001-allow-overriding-build-config.patch` (`PICORUBY_BUILD_CONFIG`) | そのまま使う |
| C の実装を足す仕組み | `components/nunui/` (WHOLE_ARCHIVE) に置けば libmruby から呼べる | 新しい gem の C もここに置く。R2P2 側の SRCS を触るパッチはいらない |
| フラッシュと PSRAM | `sdkconfig.defaults` は 8MB フラッシュ、PSRAM なし (M5Capsule 向け) | Octal PSRAM を有効にする。R2P2 は SPIRAM があると Ruby のヒープを PSRAM に取る |
| ヒープ | `Rakefile` の `HEAP_SIZE` が 220KB (DRAM の静的配列) | PSRAM に移して 1MB に増やす。外していた gem (vim、uart など) を戻せる |
| パーティション | R2P2 と同じ配置。littlefs は 0x210000 / 1MB 固定 (`picoruby-littlefs` の制約) | 変えない |
| `/home/app.mrb` の自動起動 | R2P2 の `main_task.rb` が読む。`app/**/*.rb` は `rake build` で PC 側で `.mrb` にして `storage/home/` に置く | そのまま使う |

## 4. 置き場所

### 4.1 リポジトリ構成

`(新規)` と `(変更)` が今回の作業。印のないものは既存のまま使う。

```
nunui-talk/
├── server/                         # Cloudflare Workers (文字起こし、LLM、構文チェック)
│   └── src/prompts/
│       ├── persona.md              # (変更) M5Stamp-S3Bat、speech をかな表記で
│       └── device-api.md           # (変更) Buzzer を外し、声・ペンライトなどの API を載せる
├── tools/
│   ├── stub/device.rb              # (変更) device-api.md と合わせる
│   └── kicad_to_md.rb              # KiCad → docs/hardware/*.md
├── firmware/
│   ├── R2P2-ESP32/                 # サブモジュール。patches/ を当てる
│   ├── patches/0001-allow-overriding-build-config.patch
│   ├── Rakefile                    # (変更) HEAP_SIZE を PSRAM 前提に
│   ├── sdkconfig.defaults          # (変更) Octal PSRAM、Wi-Fi と mbedTLS に PSRAM を使わせる
│   ├── partitions.csv
│   ├── build_config/xtensa-esp-nunui.rb  # (変更) uart、vim、新しい gem
│   ├── main/main.c                 # (変更) G46 の電源保持をやめ、LINE_R の切り離しと 5V_OUT の有効化
│   ├── components/nunui/           # gem の ESP32 向けの C 実装
│   │   ├── pdm_mic.c               # (変更) DSR_16S
│   │   ├── equip.c                 # (新規) LINE_R ドライバ
│   │   ├── pad.c                   # (新規) 手のパッド
│   │   └── sleep.c                 # (新規、余裕があれば) deep sleep
│   ├── mrbgems/
│   │   ├── picoruby-pdm-mic/
│   │   ├── picoruby-nunui-equip/   # (新規) Ruby のバインディング
│   │   ├── picoruby-nunui-pad/     # (新規)
│   │   └── picoruby-nunui-sleep/   # (新規、余裕があれば)
│   ├── app/
│   │   ├── app.rb                  # (変更) ボタンをタップに、返事を ATMC071 で読み上げる
│   │   ├── nui/                    # /home/nui/*.mrb
│   │   │   ├── board.rb  pm1.rb  voice.rb  imu.rb        # (新規)
│   │   │   ├── hand.rb  lightstick.rb  link.rb           # (新規、gem ができてから)
│   │   │   ├── device.rb           # (変更) サーバーのコードから使う API
│   │   │   ├── runner.rb  stream_post.rb  tls.rb  tls_check.rb
│   │   │   └── buttons.rb          # (削除) M5Capsule 専用
│   │   └── bringup/                # (新規) 実機確認用。irb から load する
│   └── storage/etc/                # nui.json、ca.pem、wifi.yml など
└── docs/
    ├── nunui-firmware-handoff.md  project-files/  hardware/  picorubykaigi/
    └── firmware/
        ├── implementation-plan.md  # この文書
        └── bringup.md              # (新規) 実機確認の手順と結果
```

### 4.2 M5Capsule からの置き換え

| 場所 | M5Capsule | M5Stamp-S3Bat |
|---|---|---|
| `main/main.c` | G46 を High にして電源を保持 | 不要。代わりに LINE_R を切り離し、M5PM1 で 5V_OUT を有効にする (§5.3) |
| `sdkconfig.defaults` | PSRAM なし、IRAM を空けて DRAM を確保 | Octal PSRAM。`CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP`、`CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC` も有効にする |
| `Rakefile` | `HEAP_SIZE` 220KB | 1MB (PSRAM) |
| マイク | CLK G40、DATA G41 | CLK G7、DATA G6、`DSR_16S` |
| 録音のきっかけ | ボタン G42 を押している間 | 頭のタップで始め、次のタップか最大秒数で止める。あとで手のタッチも足す |
| 起動時にシェルへ入る方法 | ボタンを押したまま起動 | 逆さに置いて起動 (IMU の Z が −0.5g 未満) か、`/etc/nui.json` がない |
| 音 | ブザー G2 (PWM) | ATMC071 (UART1、TX G9 / RX G8)。G2 は右手のパッドなので PWM を出さない |
| 返事 | `speech` をログに出すだけ | `speech` を ATMC071 で読み上げてから `code` を実行する |

## 5. 層の分け方 (ハンドオフ §12.1 を具体化)

### 5.1 C の gem (安全と時間に厳しいもの)

gem は既存の `picoruby-pdm-mic` と同じ形にする。`mrbgems/<gem>/` に `mrbgem.rake`、`mrblib/`、`include/<name>.h` (HAL のインタフェース)、`src/mruby/<name>.c` (バインディング) を置き、ESP-IDF を呼ぶ実装は `components/nunui/<name>.c` に置く。ESP-IDF のドライバは `components/nunui/CMakeLists.txt` の `PRIV_REQUIRES` に足す。

- **picoruby-nunui-equip** (LINE_R、ハンドオフ §6)。2026-10-25 に作った (ビルドだけ、実機は未)。API は `Equip.init(data:, oe:, sense:)`、`Equip.start` (`:on` / `:short`)、`Equip.show(r, g, b)`、`Equip.stop`、`Equip.state`、`Equip.max_brightness=`、`Equip.sense_mv`。G4 はずっと RMT が持ち、ソフトスタートの PWM も RMT のシンボルで出す。短絡の監視は 2ms ごとの esp_timer で、2.5V 未満が 2 回続いたら OE# を High にする (ADC は 3.1V あたりで頭打ちなので 3V ではなく 2.5V)
  - RMT で G4 に WS281x を出す。反転なし、アイドル High (`eot_level = 1`)
  - 1 フレームは Low 300µs → 24 ビット (GRB) → Low 300µs → High に戻る (80µs では SK6812SIDE-A が色を確定しなかった)
  - OE# (G5) は必ず「G4 = Low → OE# 切り替え」の順で操作する。止めるときは G4 = Low → OE# = High
  - 短絡検出: OE# = Low の間、アイドル High の区間だけ G2 を読み、3V を下回ったら数 ms 以内に OE# = High にする。そのあと一定時間は再プローブしない。esp_timer のコールバックで回し、Ruby の処理が詰まっても止まらないようにする
  - 5V プローブ: OE# = Low、G4 = High で 10〜20ms 給電し、G4 = Low → OE# = High に戻してから 100µs 後に G2 を読む
  - 突入電流 (空の 100µF で最大約 0.5A、時定数約 1ms) を抑える任意のソフトスタート (G4 の PWM)
  - 輝度の上限 (既定 30%) を C 側でかける
  - Ruby API の案: `Equip.new(data: 4, oe: 5, sense: 2)`、`#ws281x(rgb_bytes)`、`#probe_5v` → `:lightstick / :short`、`#pause(ms)`、`#stop`、`#status`
  - 38kHz の IR 送信 (ハンドオフ §6.4) は将来用に API の名前だけ空けておき、今回は実装しない
  - `PRIV_REQUIRES` に `esp_driver_rmt`、`esp_adc`、`esp_timer`
- **picoruby-nunui-pad** (手のパッド、ハンドオフ §7・§11)。2026-10-25 にタッチと電圧読みを作った (ビルドだけ、実機は未)。API は `Pad.touch_start(1, 2)`、`Pad.touch(pin)`、`Pad.touch_stop`、`Pad.read_mv(pin, :up / :down / :none)`。ADC1 は Pad が持つので、同じ起動で `ADC` クラスは使えない。ぬい同士の通信はまだ
  - 同じピンをタッチ (TOUCH1/2)、ADC + 内蔵プルアップ、オープンドレイン入出力の 3 つに素早く切り替える
  - 電圧読み: そのパッドだけタッチを止める → プルアップ有効 → 約 100µs 待つ → ADC 8 回平均 → プルアップを切ってタッチに戻す (1 回 1ms 未満が目標)。ペンライトの装着検出と短絡の判定に使う (電圧帯での ID 識別はしない)
  - ぬい同士の通信用に、オープンドレイン + プルアップでの送受信と立ち下がり割り込み
  - Ruby API の案: `Pad.new(1)`、`#touch_raw`、`#read_mv`、`#link_send(bytes)`、`#link_recv`
  - `PRIV_REQUIRES` に `esp_driver_touch_sens`、`esp_adc`、`esp_driver_gpio`
- **picoruby-pdm-mic** (既存、ハンドオフ §10、`project-files/mic/mic-board-plan.md`)
  - I2S0 の PDM RX。CLK = G7、DATA = G6、16kHz、**`I2S_PDM_DSR_16S` (CLK 2.048MHz)** に変える
  - L/R = GND なので左スロット想定。無音なら右スロットを試す
  - 任意のゲイン (2〜4 倍、クリップ処理) とハイパスは、音量が足りなければ C 側に足す
- **picoruby-nunui-sleep** (余裕があれば、ハンドオフ §9)
  - G3 で ext1 ウェイクアップを設定して `esp_deep_sleep_start()`。起床要因を返す
  - 寝る前に equip の OE# = High を保証してから寝る

### 5.2 Ruby (`firmware/app/`)

`app/nui/*.rb` は `rake build` で `/home/nui/*.mrb` になり、`app/app.rb` から `load` する。

| ファイル | 中身 | 出典 |
|---|---|---|
| `nui/board.rb` | ピン定数 (マイク CLK 7 / DATA 6、ATMC071 TX 8 / RX 9、IMU SDA 11 / SCL 10 / INT1 3、PM1 SDA 48 / SCL 47、LINE_R の DATA 4 / OE# 5、パッド G1 左 / G2 右) と、しきい値の定数をまとめる | ハンドオフ §3 |
| `nui/pm1.rb` | M5PM1 の読み出し (ID、VBAT、USB の電圧、HOLD_CFG)、シャットダウン。5V の有効化は `main.c` で済ませる (§5.3) | ハンドオフ §4 |
| `nui/voice.rb` | ATMC071。19200bps 8N1。かな + LF を送り `>` を待つ。`EXXX>` は例外、`*` はビジー。`$` で中止。`#S #G #F #J`。音量は最大から 1 段以上絞った値を上限にする。起動直後の 1 文字目欠けに備えて先頭にダミーを送るオプション | ハンドオフ §5 |
| `nui/imu.rb` | MMA8451Q (I2C1、0x1D、WHO_AM_I 0x1A)。±2g/±4g、シングル/ダブルタップ、動き出し・自由落下、向き、INT1 (G3)。話している間はタップのしきい値を上げる。軸の向きとオフセットは定数で後から決める | ハンドオフ §9 |
| `nui/hand.rb` | 両手の状態機械 (§5.4)。右手は「タッチ / ペンライト / ぬい通信」、左手は「タッチ / ぬい通信」 | ハンドオフ §7・§11・§12.2 |
| `nui/lightstick.rb` | 色・輝度・演出 (SK6812SIDE-A、GRB)。30Hz 程度で更新。ATMC071 が大音量で話している間は給電開始を遅らせる。サーバーの返事を待つ間は「考えている」点滅を出す | ハンドオフ §1・§6 |
| `nui/link.rb` | ぬい同士の通信 (20ms の Low パルス → 合言葉 → ID)。相手がぬいの間は OE# を Low にしない。自分の ID なら拍手と判定 (余裕があれば) | ハンドオフ §7.2 |
| `nui/device.rb` | サーバーが生成したコードから使う API。ブザーを外し、声 (`Voice`)、ペンライト (`Lightstick`)、IMU などを載せる。`server/src/prompts/device-api.md` と `tools/stub/device.rb` を同時に直す | ハンドオフ §1 |
| `app.rb` | 起動: IMU で逆さ起動を見てシェルに入るか決める → 各モジュール → `Nui#run`。`Nui` はタップで録音を始め、次のタップか最大秒数で止めて送る。返事は `speech` を `Voice` で読み上げてから `code` を `Runner` で実行する。話している間は録音しない (`>` を受け取ってから録音できるようにする)。Wi-Fi 送信と大音量の発話を重ねない | ハンドオフ §1・§10・§12.2 |
| `bringup/*.rb` | 実機確認用 (pm1、imu、atmc、line_r、pads、mic)。結果は [bringup.md](bringup.md) に残す | — |

### 5.3 起動時の C の処理 (`main/main.c`)

PicoRuby を起動する前に、次を順に行う。失敗してもログを出して起動は続ける。

1. G5 (OE#) を出力 High、G4 を出力 Low にする (LINE_R を切り離す。R3 のプルアップと同じ状態を確実にする)
2. `i2c_master` で I2C0 (SDA G48、SCL G47、100kHz) を開き、M5PM1 (0x6E) を起こして ID を読む
3. GPIO1 = 5VOUT_EN を出力 High にする (下の表の順。どれも読み出してから該当ビットだけ変えて書き戻す)
4. HOLD_CFG の bit1 が立っていたら落とす (電源保持をしない)
5. USB と VBAT の電圧をログに出す (5V_OUT を測る ADC はない)
6. バスを削除して、Ruby の `I2C` が I2C0 を使えるようにする

M5PM1 の操作 (m5stack/M5PM1 ライブラリのソースとデータシートから。実機で確認する):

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

### 5.4 右手の状態機械 (ハンドオフ §12.2 からアクセサリ ID を除いたもの)

```
起動      : OE# = High (R3 の既定)、G4 = Low → 5V 有効 → タッチモード
タッチ    : タッチ計測 + 50〜100ms ごとに電圧読み
            ・3V 以上 → 何もない / 人の手 / 別のぬい (タッチ変化があればぬい同士のハンドシェイクを試す)
            ・0.2V 未満が 3 回続く → 5V プローブ (10〜20ms)
                - 読み直して電圧が上がった → ペンライト。給電を続ける
                - まだ 0.2V 未満 → 短絡。給電をやめ、しばらく再プローブしない
ペンライト: WS281x 送信 (アイドル High) + アイドル区間で短絡監視
            外したことは電圧ではわからないので、演出の切れ目で 0.5 秒ほど給電を止め (G4 = Low → OE# = High)、
            100µF の放電の様子を読んでいなければタッチへ戻る
ぬい通信  : OE# = High 固定。G2 をオープンドレインで通信
スリープ前: G4 = Low → OE# = High → (IMU をウェイク設定) → deep sleep
```

左手 (G1) は「タッチ / ぬい通信」の 2 モード。しきい値 (0.2V、3V、放電の判定) は `nui/board.rb` に 1 か所でまとめ、実測で調整する。

### 5.5 サーバー (`server/`)

- `src/prompts/persona.md`: 「M5Capsule」を本番の構成に直す。`speech` は ATMC071 (AquesTalk) がそのまま読めるかな表記 (漢字なし、記号は句読点と `?` 程度) で出させる
- `src/prompts/device-api.md`: ブザーを外し、`nui/device.rb` で公開する API (声の高さや速さ、ペンライトの色と点滅、IMU の向きなど) を載せる。`tools/stub/device.rb` も同時に直す
- LLM の待ち時間に「考えている」演出をするので、レスポンスの形 (`{transcript, speech, code}`) は変えない

## 6. 実装の順番 (ハンドオフ §12.3 に対応)

1. **移植と起動**: §4.2 の置き換え (`main.c`、`sdkconfig.defaults`、`Rakefile`、`build_config`、マイクのピンと DSR_16S)。`rake setup && rake clean_picoruby build flash` で Stamp-S3Bat が起動し、PSRAM と 5V_OUT がログで確認できる
2. **bring-up**: `app/bringup/` のスクリプトで、PM1、IMU、ATMC071、LINE_R の 5V、パッドの電圧、マイクの音量を実機で確かめ、[bringup.md](bringup.md) に記録する。Wi-Fi と TLS は既存の `rake wifi_config` と `tls_check` で確かめる
3. **声**: `nui/voice.rb` で話す、`>` を受ける、`$` で止める
4. **タップで会話**: `nui/imu.rb` のタップで録音を始めて止める。サーバー (`pnpm run dev:lan`) から返った `speech` を読み上げ、`code` を実行する。`persona.md` を直して `speech` をかなにする
5. **ペンライト**: equip gem で固定色を光らせる。短絡検出とウォッチドッグ込み。続けて §5.4 の装着検出と、返事待ちの点滅
6. **タッチのログ**: pad gem で両手の値を記録し、しきい値を決める。ログを出す仕組みを最初から入れる。手を握る操作を録音のきっかけに足す
7. **device-api の更新**: 声とペンライトをサーバーのコードから使えるようにする
8. **余裕があれば**: ぬい同士の通信、deep sleep と起床演出 (あくびの間に Wi-Fi 接続)、自動ライトスリープで待機電流を下げる

## 7. 電源の運用 (`project-files/power/power-budget-2026-10-06.md`)

- 展示 1 コマ (1〜2 時間、ペンライトと会話あり) は 200mAh でも足りる見込み [計算]。プロポーザルの Demo details のとおり、基本は USB-C で給電しながら展示する
- Wi-Fi 送信 (〜0.35A) とスピーカーのピークが重なると 0.7A 前後になり、小さな LiPo でブラウンアウトの恐れがある。録音の送信と大音量の発話を重ねない
- ペンライトは 1/3 輝度を上限にする (5V 側の電流は電池で約 1.6 倍に見える)
- 5V を切って省電力にする場合も、その間は ATMC071 に送信しない (VA ≥ VD)

## 8. 検証

- サーバー: `cd server && pnpm test`。device-api を変えたら `tools/text.sh "..." | tools/run-code.sh` でスタブ付きでコードを実行する
- ホスト: 純 Ruby のライブラリは、UART / I2C をスタブにして CRuby で確かめる (Voice の応答解析、IMU の 14bit 変換、右手の状態機械の遷移)
- ビルド: `cd firmware && rake setup && rake clean_picoruby build` が通る。サブモジュールの差分は `patches/` のものだけ
- 実機: §6 の各段階を irb と `bringup/` のスクリプトで 1 つずつ確認する。ペンライトは短絡を模擬して (LINE_R を抵抗で GND へ) OE# が数 ms で High に戻ることをロジックアナライザで見る

## 9. 未確認事項 (ハンドオフ §13 に、今回分かったことを追記)

| 項目 | 状態 |
|---|---|
| Stamp パッド番号 ↔ GPIO | M5 公式回路図とは一致。実機の導通確認は残る |
| J1 と ATMC071 のピン並び | **実機で確認**。ESP32 の TX = G9、RX = G8。ハンドオフの向きとは逆 |
| Stamp-S3Bat の PSRAM | **8MB あり (N8R8)** で解決 |
| R2P2-ESP32 (0.3.1-10) の deep sleep / RMT アイドル High / タッチ | **どれもない**ことを確認。C の gem で作る。PDM は nunui-talk で実装済み (DSR_16S への変更が必要) |
| M5PM1 のレジスタ | ID の読み出しと GPIO1 の設定は実機で通った。5V_OUT は ADC で測れないのでテスターで確かめる。VBAT の読みがばらつく理由は残る ([bringup.md](bringup.md)) |
| PSRAM を有効にしたときの Wi-Fi・TLS・Sandbox の動き | Wi-Fi と TLS は**動いた** (ハンドシェイク 3.0 秒、ヒープは最大約 256KB)。Sandbox (`Runner`) は返事にコードが入ったときに確かめる |
| ATMC071 の 1 文字目欠け | **欠けない** (待機からの起動でも `#V` が毎回通る) |
| SK6812 のアイドル High 耐性、リセット期間と 100µF | 実機で確認 |
| タッチ・ADC + プルアップ・オープンドレインの高速切り替え | 実機で最初に確認 |
| ペンライトを外したことの検出 (給電を止めて放電を見る方法) | 実機でしきい値を決める |
| タップの誤検出 (スピーカーの振動) | ぬいぐるみに入れる前の基板では、音量 7 で話しても揺れは約 50mg で誤検出 0 回。ぬいぐるみに入れたら測り直す |
| R2P2 の ESP32 版 `I2C` のリピーテッドスタート | `nostop` を無視して STOP を出すので、MMA8451Q のレジスタが読めなかった。`patches/picoruby/0001` で直し、Ruby の `I2C#read(addr, n, reg)` で読めるようになった |
| アクセサリ ID、ペンライトの 4.7k | **今回は対象外** (抵抗が未実装) |
| G3 (ストラッピング) と INT1 の起動時レベル | 起動に影響しない。INT1 を有効にしたあとのリセットも何十回もしたが、毎回ふつうに起動した |
| PicoRuby の Wi-Fi の S3 での実績 | Stamp-S3Bat でも**動いた** (自動接続、DHCP、NTP) |
| R2P2 の ESP32 版 `GPIO` のプル | `PULL_DOWN` でプルアップも残り、`IN` だけでもプルアップになっていた。`patches/picoruby/0002` で直した |
| 本体基板の入手と実装 | **届いて実装済み**で解決 |
| ペンライトの LED の種類 | **SK6812SIDE-A** で解決。PL9823 のピン順の問題はペンライトでは関係なくなった |
| 5V と電池電圧の重なり時の落ち込み、電池の容量と極性、TVS なし、スピーカーの位置 | ハード側・実測 |

## 10. 参照

- [nunui-firmware-handoff.md](../nunui-firmware-handoff.md)
- [project-files/review/schematic-check-2026-10-04.md](../project-files/review/schematic-check-2026-10-04.md) — 回路図チェック、部品ごとのピン照合
- [project-files/power/power-budget-2026-10-06.md](../project-files/power/power-budget-2026-10-06.md) — 消費電力とバッテリー持ち
- [project-files/mic/mic-board-plan.md](../project-files/mic/mic-board-plan.md) — マイク基板の設計
- [project-files/accessory-id/accessory-id-plan.md](../project-files/accessory-id/accessory-id-plan.md) — アクセサリ識別 (今回は対象外)
- [hardware/](../hardware/) — KiCad から作ったネットリストと部品表
- [../../firmware/README.md](../../firmware/README.md) — 既存のファームウェアのビルドと書き込み
- [picorubykaigi/proposal.md](../picorubykaigi/proposal.md) — 提出したプロポーザル
- ハンドオフ §14 の KiCad ファイル (`/mnt/project-files/boards/...`) は、発注版の `~/KiCad/nunui-*` で代える
