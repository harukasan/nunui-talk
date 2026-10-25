# nunui-mic (マイク基板)

鼻の裏に平らに当てる Ø11mm の円形基板。MEMSensing MSM261DDB020 (PDM、ボトムポート) を綿側の面に載せ、鼻側の面は部品なしで音穴と GND のリングだけを出す。縫い付け穴 H1/H2 で布に留める。

## 本体との接続

| マイク基板 | ネット | 本体 J2 | GPIO |
|---|---|---|---|
| TP1 | GND | J2.5 | — |
| TP2 | VDD | J2.6 (+3V3) | — |
| TP3 | DATA | J2.7 (MIC_DAT) | G6 |
| TP4 | CLK | J2.8 (MIC_CLK) | G7 |

## MSM261DDB020 のピン

| ピン | 名前 | 接続 |
|---|---|---|
| 1 | DATA | TP3 |
| 2 | L/R | GND (左スロット) |
| 3 | GND | GND |
| 4 | CLK | TP4 |
| 5 | VDD | TP2 (C1 100nF、C2 10µF) |

- VDD 1.6〜3.6V、標準モードの CLK 1.1〜4.8MHz、感度 −26dBFS、S/N 64dB
- Knowles SPH0641LU4H-1 とピン並び・外形が同じ
- ファームでは 16kHz、`I2S_PDM_DSR_16S` (CLK 2.048MHz) で使う。既定の 8S だと 1.024MHz で CLK の下限を下回る
- L/R = GND なので左スロット想定。無音なら右スロットも試す

設計の経緯は [../project-files/mic/mic-board-plan.md](../project-files/mic/mic-board-plan.md)。

## KiCad から生成した表

<!-- generated: tools/kicad_to_md.rb -->

出典: `~/KiCad/nunui-mic/nunui-mic.kicad_sch` (Eeschema 10.0.7、2026-10-25 に書き出し)

### 部品表

| 参照記号 | 値 | フットプリント | 説明 |
|---|---|---|---|
| C1 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C2 | 10u | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| H1 | SewHole | `nunui-mic:SewHoles_2x0.8mm` | Mounting Hole without connection |
| H2 | SewHole | `nunui-mic:SewHoles_2x0.8mm` | Mounting Hole without connection |
| MK1 | MSM261DDB020 | `nunui-mic:MSM261DDB020_LGA-5_3.5x2.65mm` | MEMSensing PDM MEMS microphone, bottom port, LGA-5 3.5x2.65mm (pin-compatible with Knowles SPH0641LU4H-1) |
| TP1 | GND | `nunui-mic:Pad` | test point |
| TP2 | VDD | `nunui-mic:Pad` | test point |
| TP3 | DATA | `nunui-mic:Pad` | test point |
| TP4 | CLK | `nunui-mic:Pad` | test point |

部品数: 9

### ネット一覧

| ネット | 接続 (参照記号.ピン 名前) |
|---|---|
| `CLK` | MK1.4 CLK, TP4.1 1 |
| `DATA` | MK1.1 DATA, TP3.1 1 |
| `GND` | C1.2, C2.2, MK1.2 L/R, MK1.3 GND, TP1.1 1 |
| `VDD` | C1.1, C2.1, MK1.5 VDD, TP2.1 1 |

### 未接続ピン

なし

### MK1 (MSM261DDB020) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | DATA | `DATA` |
| 2 | L/R | `GND` |
| 3 | GND | `GND` |
| 4 | CLK | `CLK` |
| 5 | VDD | `VDD` |

<!-- /generated -->
