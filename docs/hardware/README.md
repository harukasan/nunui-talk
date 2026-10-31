# Nunui ハードウェア資料

Nunui の本番ハードウェアは 3 枚の基板でできている。この下の資料は KiCad の回路図から書き出したもので、部品表・ネット一覧・ピン表は `tools/kicad_to_md.rb` が生成する。

| 資料 | 基板 | KiCad プロジェクト |
|---|---|---|
| [nunui-board.md](nunui-board.md) | 本体基板 (後頭部、M5Stamp-S3Bat のキャリア) | `~/KiCad/nunui-board` |
| [nunui-mic.md](nunui-mic.md) | PDM マイク基板 (鼻の裏、Ø11mm) | `~/KiCad/nunui-mic` |
| [nunui-lightstick.md](nunui-lightstick.md) | ペンライト基板 (右手に磁石でつける) | `~/KiCad/nunui-lightstick` |

ファームウェアの前提と実装方針は [../nunui-firmware-handoff.md](../nunui-firmware-handoff.md) と [../firmware/implementation-plan.md](../firmware/implementation-plan.md) を見る。

## 基板どうしの関係

```mermaid
flowchart LR
  subgraph board["本体基板 (nunui-board)"]
    stamp["U1 M5Stamp-S3Bat<br/>ESP32-S3 + M5PM1"]
    imu["U2 MMA8451Q<br/>I2C 0x1D"]
    shifter["U3 SN74LVC4245A<br/>3.3V → 5V"]
    j1["J1 1×8 ヘッダ"]
    j2["J2 1×8 ソケット"]
  end
  atmc["ATMC071<br/>音声合成 + アンプ"]
  spk["スピーカー 8Ω"]
  mic["マイク基板<br/>MSM261DDB020"]
  stick["ペンライト基板<br/>SK6812SIDE-A"]
  lhand["左手の接点"]
  rhand["右手の接点"]

  stamp -- "G10/G11 I2C, G3 INT1" --- imu
  stamp -- "G4 DATA, G5 OE#" --> shifter
  stamp -- "G9 TX / G8 RX" --- j1
  j1 --- atmc --- spk
  shifter -- "R4 10Ω → LINE_R" --> j2
  stamp -- "G1 TOUCH_L / G2 TOUCH_R" --- j2
  stamp -- "G6 DAT / G7 CLK" --- j2
  j2 -- "J2.1-2" --- lhand
  j2 -- "J2.3-4" --- rhand
  j2 -- "J2.5-8" --- mic
  rhand -. "磁石で着脱" .- stick
```

## 電源の流れ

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

- 5V_OUT は電源投入直後オフ。M5PM1 の GPIO1 を出力 High にするまで、ATMC071 のアンプとペンライトのドライバは動かない
- ATMC071 は VA ≥ VD が条件なので、起動したらすぐ 5V_OUT を有効にする
- 電流の見積もりは [../project-files/power/power-budget-2026-10-06.md](../project-files/power/power-budget-2026-10-06.md)

## 資料の作り直しかた

KiCad 側を直したら、リポジトリのルートで次を実行する。`kicad-cli` (KiCad 9 以降) が必要。

```sh
ruby tools/kicad_to_md.rb ~/KiCad/nunui-board      docs/hardware/nunui-board.md
ruby tools/kicad_to_md.rb ~/KiCad/nunui-mic        docs/hardware/nunui-mic.md
ruby tools/kicad_to_md.rb ~/KiCad/nunui-lightstick docs/hardware/nunui-lightstick.md
```

書き換わるのは `<!-- generated: tools/kicad_to_md.rb -->` から `<!-- /generated -->` までの間だけで、その外に手で書いた補足は残る。

ぬいは自分の体の部品と仕組みを [../../server/src/prompts/body.md](../../server/src/prompts/body.md) で知っている。部品やつなぎ方、実測の値が変わったら、そちらも直す。

## 関連する設計メモ

- [../project-files/review/schematic-check-2026-10-04.md](../project-files/review/schematic-check-2026-10-04.md) — 回路図チェック、部品ごとのピン照合
- [../project-files/power/power-budget-2026-10-06.md](../project-files/power/power-budget-2026-10-06.md) — 消費電力とバッテリー持ち
- [../project-files/mic/mic-board-plan.md](../project-files/mic/mic-board-plan.md) — マイク基板の設計
- [../project-files/accessory-id/accessory-id-plan.md](../project-files/accessory-id/accessory-id-plan.md) — アクセサリ識別 (ID 抵抗は未実装)
