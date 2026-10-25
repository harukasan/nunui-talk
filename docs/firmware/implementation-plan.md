# Nunui ファームウェア実装方針

> 一次資料は [nunui-firmware-handoff.md](../nunui-firmware-handoff.md) (2026-10-25) と [project-files](../project-files/) の設計メモ。この文書は、それに KiCad データ (`~/KiCad/nunui-board`、`nunui-mic`、`nunui-lightstick`) から書き出したネットリスト ([hardware/](../hardware/)) と、ローカルの R2P2-ESP32 (0.3.0) の調査結果を重ねて、実装の順番と置き場所を決めたもの。
> 印の意味はハンドオフと同じ (**[確定] [計算] [推測] [要確認]**)。

## 1. 前提と決定事項

- 展示は **2026-10-31**。ハンドオフ §12.3 のマイルストーン順に、動くものから作る
- 基板は発注済みで変更しない。G1〜G11 に空きはない
- **本体基板は届いて実装済み** (2026-10-25 時点)。実機での確認を各段階ですぐ行える
- **ペンライトの LED は SK6812SIDE-A**。PL9823 向けの輝度制限は実装しない
- **アクセサリ ID は対象外**。ペンライトには ID 用の 4.7k がまだない。ハンドオフ §8 のうち、ID 抵抗の電圧帯、プルアップの自己較正、受動アクセサリ (おにぎり・小道具マイク)、IR リモコンの識別は実装しない
- VM は PicoRuby (mruby)。R2P2-ESP32 は `rake setup_esp32s3` 系の手順でビルドする
- **C の mrbgem とビルド設定は nunui リポジトリに置く**。ユーザーの `~/works/esp/R2P2-ESP32` は改変しない
- マイクは録音して送る用途。`mic.record(秒数)` で PCM バッファが返る薄い gem にし、長い発話はストリーミング送信にする
- 右手 LINE_R は「タッチ」と「ペンライト」を **自動判定** で切り替える。判定はハンドオフ §8.4 の「4.7k なし」の方式 (§5.3)
- `docs/picorubykaigi/proposal.md` は提出時のまま触らない

## 2. KiCad ネットリストとの突き合わせ

`kicad-cli sch export netlist` の結果は、ハンドオフ §3 と `project-files/review/schematic-check-2026-10-04.md` の部品ごとのピン照合に、次の点を除いて一致した。

| 項目 | ネットリスト | ハンドオフ | 扱い |
|---|---|---|---|
| G1〜G11 の割り当て | §3.1 と同じ | §3.1 | [確定] |
| J2 の 8 ピン | §3.3 と同じ | §3.3 | [確定] |
| Stamp のパッド番号 ↔ GPIO | シンボルと M5 公式回路図 (S015) の J3/J5 の並びが一致 | 未照合 | 回路図とは一致した。実機での導通確認は残す |
| PSRAM | ESP32-S3-PICO-1-**N8R8** (Flash 8MB / Octal PSRAM 8MB) | 要確認 | 有りで確定。`CONFIG_SPIRAM_MODE_OCT` を使う |
| ATMC071 の UART の向き | J1.7 = ATMC_RX (G9)、J1.8 = ATMC_TX (G8) | ESP32 の TX = G8、RX = G9 | J1 は ATMC071 のボードのピン順そのまま (ユーザー確認)。ハンドオフどおり **TX = G8、RX = G9** で実装する。ピンは `Nunui::Board` の定数にしておく |

## 3. R2P2-ESP32 0.3.0 で足りないもの

ローカルの `~/works/esp/R2P2-ESP32` (8842cd4、picoruby 9429e1fe、ESP-IDF v5.5.5) を読んだ結果。

| 必要なもの | 現状 | 対応 |
|---|---|---|
| GPIO / ADC / UART / I2C / PWM / RMT | あり (`GPIO`、`ADC`、`UART`、`I2C`、`PWM`、`RMT`) | そのまま使う |
| Wi-Fi / socket / MQTT | あり (picoruby-esp32、socket、net-mqtt) | そのまま使う |
| MedianFilter / IIRFilter | gem はあるが ESP32 の build_config に入っていない | build_config に追加 |
| RMT のアイドル High | 不可。`rmt.c` がレベルを固定し、`eot_level` を設定しない | C の gem (EQUIP ドライバ) |
| タッチ | なし | C の gem (`esp_driver_touch_sens`) |
| PDM 録音 | なし | C の gem (`esp_driver_i2s`) |
| deep sleep / ext1 | `Machine.sleep` はライトスリープ + タイマーのみ | C の gem |
| 外から gem や C ソースを足す仕組み | なし (build_config と CMake の SRCS / PRIV_REQUIRES が固定) | 小さなパッチを当てた作業コピーでビルド |
| フラッシュと PSRAM の設定 | sdkconfig は 4MB、SPIRAM なし、160MHz | nunui 用の sdkconfig 断片を用意 |
| `/home/app.rb` の自動起動 | あり (`main_task.rb` が `/home/app.mrb` か `/home/app.rb` を load) | アプリの入口にする |

## 4. リポジトリ構成 (予定)

```
nunui/
├── Rakefile                       # firmware:* / app:* / docs:* タスク
├── firmware/
│   ├── build_config/xtensa-esp-picoruby-nunui.rb  # 元の設定を読み込んで nunui の gem を足す
│   ├── sdkconfig.nunui            # Flash 8MB、Octal PSRAM、USB Serial/JTAG コンソール、240MHz、タスクWDT 有効
│   ├── partitions.csv             # app 3M、storage を拡大
│   ├── patches/r2p2-esp32.patch   # CMake に環境変数フックを足すだけのパッチ
│   └── mrbgems/
│       ├── picoruby-nunui-equip/  # LINE_R ドライバ: WS281x (アイドル High)、OE# 制御、短絡検出、5V プローブ、WDT
│       ├── picoruby-nunui-pad/    # 手のパッド: タッチ / ADC + 内蔵プルアップ / オープンドレインの切り替え
│       ├── picoruby-nunui-mic/    # PDM 録音 (I2S0、16kHz、DSR_16S)、PSRAM バッファ
│       └── picoruby-nunui-sleep/  # deep sleep と ext1 (G3) ウェイクアップ、起床要因
├── lib/nunui/                     # 純 Ruby (デバイスの /home/lib にコピー)
│   ├── board.rb  pm1.rb  voice.rb  imu.rb  hand.rb
│   ├── lightstick.rb  link.rb  mic.rb  net.rb  talk.rb  body.rb
├── tools/kicad_to_md.rb           # KiCad → docs/hardware/*.md
├── app/app.rb
└── docs/
    ├── nunui-firmware-handoff.md  # 一次資料
    ├── project-files/             # 一次資料 (設計メモ)
    ├── hardware/                  # KiCad から作った資料
    └── firmware/  implementation-plan.md (この文書) / 以降の解説
```

ビルドの流れ:

1. `rake firmware:setup` で `R2P2_SRC` (既定は `~/works/esp/R2P2-ESP32`) を `firmware/.r2p2/` に rsync する。build/ と sdkconfig は除外し、`.r2p2/` は gitignore する。そのあとパッチを当てる
2. パッチは `components/picoruby-esp32/CMakeLists.txt` に 3 つのフックを足す
   - `NUNUI_MRUBY_CONFIG` で `MRUBY_CONFIG_STRING` を差し替える
   - `NUNUI_EXTRA_SRCS` を SRCS に追加する (nunui の gem の `ports/esp32/*.c`)
   - `NUNUI_EXTRA_REQUIRES` を PRIV_REQUIRES に追加する (`esp_driver_touch_sens`、`esp_driver_i2s`)
3. `rake firmware:build / flash / monitor` は `SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfigs/usb_console;<nunui>/firmware/sdkconfig.nunui"` で `idf.py set-target esp32s3` し、picoruby モードでビルドする。`flash_storage` のオフセットは新しいパーティション表に合わせる
4. C の gem は picoruby-rmt と同じ形 (`mrbgem.rake`、`mrblib/`、`src/`、`include/`、`ports/esp32/`) にする

## 5. 層の分け方 (ハンドオフ §12.1 を具体化)

### 5.1 C の gem (安全と時間に厳しいもの)

- **picoruby-nunui-equip** (LINE_R、ハンドオフ §6)
  - RMT で G4 に WS281x を出す。反転なし、アイドル High (`eot_level = 1`)
  - 1 フレームは Low 80〜100µs → 24 ビット (GRB) → Low 80〜100µs → High に戻る
  - OE# (G5) は必ず「G4 = Low → OE# 切り替え」の順で操作する。止めるときは G4 = Low → OE# = High
  - 短絡検出: OE# = Low の間、アイドル High の区間だけ G2 を読み、3V を下回ったら数 ms 以内に OE# = High にする。そのあと一定時間は再プローブしない。esp_timer のコールバックで回し、Ruby の処理が詰まっても止まらないようにする
  - 5V プローブ: OE# = Low、G4 = High で 10〜20ms 給電し、G4 = Low → OE# = High に戻してから 100µs 後に G2 を読む
  - 突入電流 (空の 100µF で最大約 0.5A、時定数約 1ms) を抑える任意のソフトスタート (G4 の PWM)
  - 輝度の上限 (既定 30%) を C 側でかける
  - Ruby API の案: `Equip.new(data: 4, oe: 5, sense: 2)`、`#ws281x(rgb_bytes)`、`#probe_5v` → `:lightstick / :short`、`#pause(ms)`、`#stop`、`#status`
  - 38kHz の IR 送信 (ハンドオフ §6.4) は将来用に API の名前だけ空けておき、今回は実装しない
- **picoruby-nunui-pad** (手のパッド、ハンドオフ §7・§11)
  - 同じピンをタッチ (TOUCH1/2)、ADC + 内蔵プルアップ、オープンドレイン入出力の 3 つに素早く切り替える
  - 電圧読み: そのパッドだけタッチを止める → プルアップ有効 → 約 100µs 待つ → ADC 8 回平均 → プルアップを切ってタッチに戻す (1 回 1ms 未満が目標)。ペンライトの装着検出と短絡の判定に使う (電圧帯での ID 識別はしない)
  - ぬい同士の通信用に、オープンドレイン + プルアップでの送受信と立ち下がり割り込み
  - Ruby API の案: `Pad.new(1)`、`#touch_raw`、`#read_mv`、`#link_send(bytes)`、`#link_recv`
- **picoruby-nunui-mic** (ハンドオフ §10、`project-files/mic/mic-board-plan.md`)
  - I2S0 の PDM RX。CLK = G7、DATA = G6、16kHz、`I2S_PDM_DSR_16S` (CLK 2.048MHz)、左スロット。無音なら右スロットを試す設定を持たせる
  - `Mic#record(sec)` で PSRAM 上のバッファを String として返す。`Mic#start / #read_chunk / #stop` でストリーミング用の分割読み出しもできる
  - 任意のゲイン (2〜4 倍、クリップ処理) とハイパスを C 側で
- **picoruby-nunui-sleep** (ハンドオフ §9)
  - G3 で ext1 ウェイクアップを設定して `esp_deep_sleep_start()`。起床要因を返す
  - 寝る前に equip の OE# = High を保証してから寝る

### 5.2 Ruby (lib/nunui)

| ファイル | 中身 | 出典 |
|---|---|---|
| `board.rb` | ピン定数 (ATMC071 は TX = G8、RX = G9)、しきい値の定数をまとめる | ハンドオフ §3 |
| `pm1.rb` | M5PM1 (I2C0、SDA G48 / SCL G47、0x6E)。GPIO1 = 5VOUT_EN を出力 High、5V の読み返し、電池電圧、シャットダウン。レジスタは m5stack/M5PM1 のソースから移植。**GPIO1 に電源保持は設定しない**。充電は 200mA のまま | ハンドオフ §4 |
| `voice.rb` | ATMC071。19200bps 8N1。かな + LF を送り `>` を待つ。`EXXX>` は例外、`*` はビジー。`$` で中止。`#S #G #F #J`。音量は最大から 1 段以上絞った値を上限にする。5V が無効のときは送信しない。起動直後の 1 文字目欠けに備えて先頭にダミーを送るオプション | ハンドオフ §5 |
| `imu.rb` | MMA8451Q (I2C1、SDA G11 / SCL G10、0x1D、WHO_AM_I 0x1A)。±2g/±4g、シングル/ダブルタップ、動き出し・自由落下、向き、INT1 (G3)。話している間はタップのしきい値を上げる。軸の向きとオフセットは定数で後から決める | ハンドオフ §9 |
| `hand.rb` | 両手の状態機械 (§5.3)。右手は「タッチ / ペンライト / ぬい通信」、左手は「タッチ / ぬい通信」 | ハンドオフ §7・§11・§12.2 |
| `lightstick.rb` | 色・輝度・演出 (SK6812SIDE-A、GRB)。30Hz 程度で更新。ATMC071 が大音量で話している間は給電開始を遅らせる | ハンドオフ §6 |
| `link.rb` | ぬい同士の通信 (20ms の Low パルス → 合言葉 → ID)。相手がぬいの間は OE# を Low にしない。自分の ID なら拍手と判定 | ハンドオフ §7.2 |
| `mic.rb` | 録音の窓口。話している間は録音しない (`>` を受け取ってから録音) | ハンドオフ §10 |
| `net.rb` | Wi-Fi、HTTP、MQTT。Wi-Fi 送信と大音量の発話を重ねない | ハンドオフ §1・§4.3、`power-budget-2026-10-06.md` |
| `talk.rb` | 会話: きっかけ (手を握る、頭のタップ) → 録音 → 音声認識 → LLM (かなで答えさせる) → ATMC071。待ち時間はペンライトの点滅やフィラー音声で見せる。発話中の割り込みはタップかタッチで `$` | ハンドオフ §1・§10 |
| `body.rb` | `Nunui.body` DSL (part / feel / react) を新しい部位に合わせる | — |
| `app/app.rb` | 起動処理: OE# = High・G4 = Low を確認 → PM1 で 5V 有効 → 各モジュール → body。タスクウォッチドッグを有効にする | ハンドオフ §12.2 |

### 5.3 右手の状態機械 (ハンドオフ §12.2 からアクセサリ ID を除いたもの)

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

左手 (G1) は「タッチ / ぬい通信」の 2 モード。しきい値 (0.2V、3V、放電の判定) は `board.rb` に 1 か所でまとめ、実測で調整する。

## 6. 実装の順番 (ハンドオフ §12.3 に対応)

1. **起動**: firmware のセットアップとビルド。Stamp-S3Bat で R2P2 が起動し、irb から Wi-Fi 接続と HTTP GET が通る
2. **5V**: `pm1.rb` で 5V_OUT を有効にし、読み返す
3. **声**: `voice.rb` で話す、`>` を受ける、`$` で止める (TX = G8、RX = G9)
4. **IMU**: WHO_AM_I = 0x1A を読み、タップを INT1 (G3) で受ける
5. **ペンライト**: equip gem で固定色を光らせる。短絡検出とウォッチドッグ込み。続けて §5.3 の装着検出
6. **タッチのログ**: pad gem で両手の値を記録し、しきい値を決める。ログを出す仕組みを最初から入れる
7. **会話**: mic gem で録音 → 音声認識 → LLM (かな) → ATMC071 を一通り通す
8. **余裕があれば**: ぬい同士の通信、deep sleep と起床演出 (あくびの間に Wi-Fi 接続)、自動ライトスリープで待機電流を下げる

## 7. 電源の運用 (`project-files/power/power-budget-2026-10-06.md`)

- 展示 1 コマ (1〜2 時間、ペンライトと会話あり) は 200mAh でも足りる見込み [計算]。半日なら休憩中の USB 充電か待機のライトスリープ化が要る
- Wi-Fi 送信 (〜0.35A) とスピーカーのピークが重なると 0.7A 前後になり、小さな LiPo でブラウンアウトの恐れがある。`net.rb` と `voice.rb` で送信と大音量の発話を重ねない
- ペンライトは 1/3 輝度を上限にする (5V 側の電流は電池で約 1.6 倍に見える)
- 5V を切って省電力にする場合も、その間は ATMC071 に送信しない (VA ≥ VD)

## 8. 検証

- ホスト: 純 Ruby のライブラリは CRuby で UART / I2C をスタブにして確かめる (Voice の応答解析、IMU の 14bit 変換、右手の状態機械の遷移)
- ビルド: `rake firmware:setup build` が通り、`~/works/esp/R2P2-ESP32` の `git status` がクリーンのままであること
- 実機: §6 の各段階を irb で 1 つずつ確認する。ペンライトは短絡を模擬して (LINE_R を抵抗で GND へ) OE# が数 ms で High に戻ることをロジックアナライザで見る

## 9. 未確認事項 (ハンドオフ §13 に、今回分かったことを追記)

| 項目 | 状態 |
|---|---|
| Stamp パッド番号 ↔ GPIO | M5 公式回路図とは一致。実機の導通確認は残る |
| J1 と ATMC071 のピン並び | J1 は ATMC071 のボードの順番そのまま (ユーザー確認)。TX = G8、RX = G9 |
| Stamp-S3Bat の PSRAM | **8MB あり (N8R8)** で解決 |
| R2P2-ESP32 の deep sleep / PDM / RMT アイドル High / タッチ | **どれもない**ことを確認。C の gem で作る |
| M5PM1 のレジスタ | M5PM1 ライブラリのソースとデータシートを読む |
| ATMC071 の 1 文字目欠け、SK6812 のアイドル High 耐性、リセット期間と 100µF | 実機で確認 |
| タッチ・ADC + プルアップ・オープンドレインの高速切り替え | 実機で最初に確認 |
| ペンライトを外したことの検出 (給電を止めて放電を見る方法) | 実機でしきい値を決める |
| アクセサリ ID、ペンライトの 4.7k | **今回は対象外** (抵抗が未実装) |
| G3 (ストラッピング) と INT1 の起動時レベル | 実機で確認 |
| PicoRuby の Wi-Fi の S3 での実績 | 最初に確認 |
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
- ハンドオフ §14 の KiCad ファイル (`/mnt/project-files/boards/...`) は、発注版の `~/KiCad/nunui-*` で代える
