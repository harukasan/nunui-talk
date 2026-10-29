# nunui-lightstick (ペンライト基板)

右手に磁石でつけるペンライト。マイコンは持たず、LINE と GND の 2 本だけで本体とつながる。LINE はデータ線と電源を兼ねる (寄生給電)。

## 実装の状態

- LED は **SK6812SIDE-A (D2) を実装済み**
- PL9823-F5 用の穴 J1 (1 = DIN、2 = VDD、3 = GND、4 = NC) は未使用。同じ穴に IR LED を挿して赤外線リモコンにする案がある
- アクセサリ識別用の 4.7k (DIN–GND 間) は **未実装**。[../project-files/accessory-id/accessory-id-plan.md](../project-files/accessory-id/accessory-id-plan.md) の案は今回は使わない

## 寄生給電の仕組み

```
LINE (TP2) ──┬── D1 1N5819WS ──┬── VDD (C1 100µF、C2 100nF) ── D2 VDD
             │                  
             └── R1 220Ω ─────── D2 DIN
GND  (TP1) ──────────────────── D2 GND
```

- LINE が High の間に D1 経由で C1 100µF を充電し、それを LED の電源にする。データで LINE が Low になる間は 100µF が VDD を保つ
- 本体は LINE を 5V 振幅で駆動する (本体基板の U3 → R4 10Ω → LINE_R)。DIN の High は約 4.8V で、VIH (0.7 × VDD) に足りる [計算]
- VDD は LINE から D1 の分だけ低い。白フル点灯で約 3.75V まで下がる [計算]
- そのため WS281x は **アイドル High** で送る。1 フレームは Low 300µs → 24 ビット (GRB) → Low 300µs → High に戻る。実装した SK6812SIDE-A は Low 80µs では色を確定しなかった (2026-10-30 実機)。300µs の間に 100µF が下がるのは数 mV
- 輝度の上限はおよそ 30%。更新は 30Hz 程度
- D2 の DOUT は未接続 (1 灯のみ)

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
