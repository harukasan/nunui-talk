<!--
SPDX-FileCopyrightText: 2026 Shunsuke Michii
SPDX-License-Identifier: CERN-OHL-W-2.0
-->

# nunui-lightstick（ペンライト基板）

左手に磁石で装着するペンライト基板です。マイコンは搭載せず、LINEとGNDの2線のみで本体と接続します。LINEはデータ線と電源線を兼ねます（寄生給電）。

## 実装状況

- LEDには**SK6812SIDE-A（D2）を実装済み**です。
- PL9823-F5用のスルーホールJ1（1 = DIN、2 = VDD、3 = GND、4 = NC）は未使用です。同じ穴に赤外線LEDを実装してリモコン化する案もあります。
- アクセサリー識別用の4.7kΩ抵抗（DIN–GND間）は**未実装**です。

## 寄生給電の仕組み

```
LINE (TP2) ──┬── D1 1N5819WS ──┬── VDD (C1 100µF、C2 100nF) ── D2 VDD
             │                  
             └── R1 220Ω ─────── D2 DIN
GND  (TP1) ──────────────────── D2 GND
```

- LINEがHighの間にD1経由でC1（100µF）を充電し、LEDの電源とします。データ送信でLINEがLowになる間はC1がVDDを保持します。
- 本体はLINEを5V振幅で駆動します（本体基板のU3 → R4 10Ω → `LINE_R`）。DINのHighレベルは約4.8Vとなり、VIH（0.7 × VDD）を満たします［計算値］。
- VDDはLINE電圧からD1の順方向降下分だけ低くなり、白色フル点灯時は約3.75Vまで低下します［計算値］。
- このためWS281x信号は**アイドルHigh**で送信します。1フレームはLow 300µs → 24ビット（GRB） → Low 300µs → Highへ復帰の構成です。実装したSK6812SIDE-AではLow 80µsだと色が確定しませんでした（2026-10-30実機確認）。300µs間のC1の電圧降下は数mVにとどまります。
- 輝度の上限はおよそ30%、更新頻度は30Hz程度です。
- D2のDOUTは未接続です（1灯構成）。

## KiCad から生成した表

<!-- generated: tools/kicad_to_md.rb -->

出典: `~/KiCad/nunui-lightstick/nunui-lightstick.kicad_sch` (Eeschema 10.0.7、2026-10-25 に書き出し)

### 部品表

| 参照記号 | 値 | フットプリント | 説明 |
|---|---|---|---|
| C1 | 100u | `Capacitor_SMD:C_1206_3216Metric` | Unpolarized capacitor |
| C2 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| D1 | 1N5819WS | `Diode_SMD:D_SOD-323` | 40V 600mV@1A 1A SOD-323 Schottky Barrier Diodes, SOD-323 |
| D2 | SK6812SIDE-A | `nunui-lightstick:SK6812SIDE-A` | Side-view RGB LED with integrated controller (SK6812SIDE-A) |
| J1 | PL9823-F5 | `nunui-lightstick:LED_D5.0mm-4_RGB` | Generic connector, single row, 01x04, script generated |
| R1 | 220 | `Resistor_SMD:R_0603_1608Metric` | Resistor |
| TP1 | GND | `TestPoint:TestPoint_Pad_D2.5mm` | test point |
| TP2 | LINE | `TestPoint:TestPoint_Pad_D2.5mm` | test point |

部品数: 8

### ネット一覧

| ネット | 接続 (参照記号.ピン 名前) |
|---|---|
| `DIN` | D2.1 DIN, J1.1 Pin_1, R1.1 |
| `LINE` | D1.2 A, R1.2, TP2.1 1 |
| `GND` | C1.2, C2.2, D2.4 VSS, J1.3 Pin_3, TP1.1 1 |
| `VDD` | C1.1, C2.1, D1.1 K, D2.2 VDD, J1.2 Pin_2 |

### 未接続ピン

| 参照記号.ピン | 名前 |
|---|---|
| D2.3 | DOUT |
| J1.4 | Pin_4 |

### J1 (PL9823-F5) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | Pin_1 | `DIN` |
| 2 | Pin_2 | `VDD` |
| 3 | Pin_3 | `GND` |
| 4 | Pin_4 | (未接続) |

<!-- /generated -->
