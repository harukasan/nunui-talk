# 本体基板の bring-up 記録

M5Stamp-S3Bat の本体基板で、ファームウェアの移植と各周辺の動作を確かめた記録。手順の背景は [implementation-plan.md](implementation-plan.md) の §6 と §5.3。

結果の欄は「OK / NG / 未」と、測った値やログ、気づいたことを書く。

## 1. 電源を入れる前

テスターで確かめる。ペンライトとマイク基板はつながない。ATMC071 は J1 に挿す。

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| +3V3–GND | ショートしていない | 未 | |
| +5V–GND | ショートしていない | 未 | |
| LINE_R (J2.3)–GND | ショートしていない | 未 | |
| 電池の極性 (つなぐ場合) | コネクタの + が電池の + | 未 | |

## 2. ビルドと書き込み

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| `rake setup && rake clean_picoruby build` | 通る | OK (2026-10-25) | `nunui.bin` 1.87MB (2MB のパーティションの 11% が空き)。`CONFIG_SPIRAM=y`、`CONFIG_SPIRAM_MODE_OCT=y`、`HEAP_SIZE=1048576` が入った |
| サブモジュールの差分 | `patches/0001` だけ | OK (2026-10-25) | `components/picoruby-esp32/CMakeLists.txt` の 4 行 |
| `cd server && pnpm test` | 通る | OK (2026-10-25) | 25 件 |
| `rake flash` | 書き込める | OK (2026-10-25) | USB-C でつなぐと `/dev/ttyACM0` (USB JTAG/serial、MAC XX:XX:XX:XX:XX:XX) が出て、そのまま書き込めた。ダウンロードモードの操作はいらなかった |

## 3. 起動

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| PSRAM | ブートログで 8MB を認識 | OK (2026-10-25) | `octal_psram: vendor id 0x0d (AP)`、`density 0x03 (64 Mbit)`、`Found 8MB PSRAM device`、`Speed: 40MHz`、`SPI SRAM memory test OK`。メモリテストで起動に約 0.7 秒かかる |
| M5PM1 の ID (`nunui: pm1: id=...`) | 0x50 / 0x20 | OK (2026-10-25) | `pm1: id=0x50 model=0x20` |
| 5V_OUT (`nunui: pm1: 5v=...`) | 約 5000mV | 取り消し | 5110mV、5100mV と出たが、これは 5V_OUT ではなく USB VBUS だった。Stamp-S3Bat の回路図 (S015) では、PM1 の 5VOUT_ADC_IN (0x26) は USB_VIN の分圧 (VUSB_ADC) につながっていて、昇圧 (SY7088、EN = 5VOUT_EN = PM1 GPIO1) の出力を測る ADC はない。main.c のログは `usb=` に直し、4500mV 未満の警告は外した。5V_OUT はテスターで J1.3 を測って確かめる |
| J1.3 (+5V)–GND をテスターで | 約 5V | 未 | ユーザーが測る |
| VBAT / VIN | 電池や USB の状態に合う値 | 一部分かった | VIN (0x24) は 5V_IN ピンの電圧で、本体基板では 5V_IN を使っていないので 0mV で正しい。VBAT は 4178mV、3784mV と起動ごとにばらついた。VBAT の分圧は BAT_ADC_EN (PM1 の 1 番ピン) で Q1/Q2 を入れたときだけつながる。電池をつないでいるか、PM1 が測るときに自分で入れるのかを確かめる |
| G3 (INT1、ストラッピング) | 起動に影響しない | OK (2026-10-25) | MMA8451Q が初期状態のままで普通に起動した。INT1 を有効にしたあとの起動はタップの段階で見る |
| シェル | 「talking is not ported to this board yet」のあとにプロンプト | OK (2026-10-25) | 前に `wifi_connect failed: CIPHER - Input data contains invalid padding` が出る。wifi.yml が M5Capsule の unique_id で暗号化されているためで、想定どおり |

## 4. irb

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| `PicoRubyVM.memory_statistics` | ヒープが 1MB 前後 | OK (2026-10-25) | `{allocator: :ESTALLOC, total: 1048576, used: 180504, free: 867696, max_free: 864704, frag: 5}` |
| `Machine.unique_id` | 値を控える (wifi.yml の暗号化に使う) | OK (2026-10-25) | `E03CA6D4DB1C` |
| `I2C.new(unit: :ESP32_I2C0, sda_pin: 48, scl_pin: 47)` | 0x6E が読める | OK (2026-10-25) | main.c がバスを外したあとでも Ruby から使える。`read(0x6E, 2, 0x00)` が `[80, 32]`、0x07 (HOLD_CFG) が 0、0x06 (PWR_CFG) が 23 (0x17)。PWR_CFG の bit3 (BOOST5V_EN) がつながる PM1 の 10 番ピンは、Stamp-S3Bat では未接続なので関係ない |
| `I2C.new(unit: :ESP32_I2C1, sda_pin: 11, scl_pin: 10).scan` | 0x1D | OK (2026-10-25) | 0x1D だけが見える (R と W) |
| MMA8451Q の WHO_AM_I (`read(0x1D, 1, 0x0D)`) | 0x1A | NG (2026-10-25) | `[0]` が返る。R2P2 の ESP32 版 `I2C` は `nostop` を無視して、レジスタ番号を書いたあとに STOP を出す (`picoruby-i2c/ports/esp32/i2c.c` が `i2c_master_transmit` と `i2c_master_receive` を別々に呼ぶ)。MMA8451Q はリピーテッドスタートでないとレジスタ番号が 0x00 (STATUS) に戻るので 0 になる。M5PM1 は STOP があっても読めた。IMU は `i2c_master_transmit_receive` を使う C の関数か、`picoruby-i2c` へのパッチで読む |

## 5. Wi-Fi と TLS

`storage/etc/network/wifi.yml` は M5Capsule の `unique_id` で暗号化されているので作り直す。

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| `rake wifi_config SSID=... PASSWORD=... UNIQUE_ID=...` のあと `rake build flash` | 起動時に自動接続 | 未 | |
| `load "/home/nui/tls_check.mrb"; tls_check("example.com", "/")` | ハンドシェイクが通り、応答の 1 行目が出る | 未 | PSRAM を使ったときのメモリも見る |

## メモ

- シリアルを開くと基板がリセットされる (USB JTAG/serial)。irb を自動で使うときは起動を 10 秒ほど待ってから送る
