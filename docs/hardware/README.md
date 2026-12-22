<!--
SPDX-FileCopyrightText: 2026 Shunsuke Michii
SPDX-License-Identifier: CERN-OHL-W-2.0
-->

# nunui ハードウェア資料

nunuiの本番ハードウェアは3枚の基板で構成されています。各基板の資料はKiCadの回路図をもとに作成しており、部品表・ネット一覧・ピン表は`tools/kicad_to_md.rb`で自動生成しています。

| 資料 | 基板 | KiCadプロジェクト |
|---|---|---|
| [nunui-board.md](nunui-board.md) | 本体基板（後頭部、M5Stamp S3Batのキャリア基板） | `~/KiCad/nunui-board` |
| [nunui-mic.md](nunui-mic.md) | PDMマイク基板（顔の中央、Ø11mm） | `~/KiCad/nunui-mic` |
| [nunui-lightstick.md](nunui-lightstick.md) | ペンライト基板（左手に磁石で装着） | `~/KiCad/nunui-lightstick` |

各部（電源、音声、左手のペンライト、加速度センサー、マイク、タッチ）の仕組みは[how-it-works.md](how-it-works.md)にまとめています。ファームウェアについては[../../firmware/README.md](../../firmware/README.md)を参照してください。

## 基板間の接続

```mermaid
flowchart LR
  subgraph board["本体基板 (nunui-board)"]
    stamp["U1 M5Stamp S3Bat<br/>ESP32-S3 + M5PM1"]
    imu["U2 MMA8451Q<br/>I2C 0x1D"]
    shifter["U3 SN74LVC4245A<br/>3.3V → 5V"]
    j1["J1 1×8 ヘッダー"]
    j2["J2 1×8 ソケット"]
  end
  atmc["ATMC071<br/>音声合成 + アンプ"]
  spk["スピーカー 8Ω"]
  mic["マイク基板<br/>MSM261DDB020"]
  stick["ペンライト基板<br/>SK6812SIDE-A"]
  lhand["左手の接点"]

  stamp -- "G10/G11 I2C, G3 INT1" --- imu
  stamp -- "G4 DATA, G5 OE#" --> shifter
  stamp -- "G9 TX / G8 RX" --- j1
  j1 --- atmc --- spk
  shifter -- "R4 10Ω → LINE_R" --> j2
  stamp -- "G2 TOUCH_R" --- j2
  stamp -- "G6 DAT / G7 CLK" --- j2
  j2 -- "J2.3-4" --- lhand
  j2 -- "J2.5-8" --- mic
  lhand -. "磁石で着脱" .- stick
```

## 電源構成

```mermaid
flowchart LR
  bat["LiPo<br/>(SH1.0 2P)"]
  usb["USB-C"]
  pm1["M5PM1<br/>I2C 0x6E (G47/G48)"]
  l2["JW5712 降圧<br/>3V3_L2"]
  boost["SY7088 昇圧<br/>5V_OUT (0.6A)"]
  esp["ESP32-S3"]
  v33["+3V3: MMA8451Q, マイク,<br/>ATMC071 VD, U3 VCCB"]
  v5["+5V: ATMC071 VA,<br/>U3 VCCA → LINE_R"]

  usb --> bat
  bat --> l2 --> esp
  l2 --> v33
  bat --> boost --> v5
  pm1 -. "DCDC3V3_EN" .-> l2
  pm1 -. "GPIO1 = 5VOUT_EN<br/>(起動直後はオフ)" .-> boost
```

- `5V_OUT`は電源投入直後はオフになっています。M5PM1のGPIO1を出力Highに設定するまで、ATMC071のアンプとペンライトのドライバーは動作しません。
- ATMC071はVA ≥ VDの電源条件を満たす必要があるため、起動後ただちに`5V_OUT`を有効化します。

## 資料の再生成

KiCad側の回路図を変更した際は、リポジトリルートで以下のコマンドを実行して資料を更新します。実行には`kicad-cli`（KiCad 9以降）が必要です。

```sh
ruby tools/kicad_to_md.rb ~/KiCad/nunui-board      docs/hardware/nunui-board.md
ruby tools/kicad_to_md.rb ~/KiCad/nunui-mic        docs/hardware/nunui-mic.md
ruby tools/kicad_to_md.rb ~/KiCad/nunui-lightstick docs/hardware/nunui-lightstick.md
```

書き換わるのは`<!-- generated: tools/kicad_to_md.rb -->`から`<!-- /generated -->`までの範囲のみで、その外側に手書きした補足は保持されます。

ぬいは自分の体の部品や仕組みを[../../server/src/prompts/body.md](../../server/src/prompts/body.md)で知っています。部品・配線・実測値を変更した際は、こちらもあわせて更新してください。

## ライセンス

Copyright (c) 2026 Shunsuke Michii

`docs/hardware/`の資料は、リポジトリの他の部分（[MIT License](../../LICENSE)）とは別に、[CERN Open Hardware Licence Version 2 - Weakly Reciprocal](LICENSE)（CERN-OHL-W-2.0）で公開しています。再配布や変更、資料をもとにした基板の製造と頒布は、このライセンスの条件に従って行えます。資料は現状のまま提供され、商品性、品質、特定目的への適合性を含め、明示・黙示を問わず一切保証しません。

Source Location: https://github.com/harukasan/nunui-talk/tree/main/docs/hardware
