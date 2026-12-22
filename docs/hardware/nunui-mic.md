<!--
SPDX-FileCopyrightText: 2026 Shunsuke Michii
SPDX-License-Identifier: CERN-OHL-W-2.0
-->

# nunui-mic（マイク基板）

顔の中央（前髪の裏）に平らに配置するØ11mmの円形基板です。MEMSensing MSM261DDB020（PDM、ボトムポート）を綿側の面に実装し、表側の面には部品を置かず音孔とGNDリングのみを設けています。縫い付け穴H1/H2を使って布に固定します。

## 本体との接続

| マイク基板 | ネット | 本体J2 | GPIO |
|---|---|---|---|
| TP1 | GND | J2.5 | — |
| TP2 | VDD | J2.6（+3V3） | — |
| TP3 | DATA | J2.7（MIC_DAT） | G6 |
| TP4 | CLK | J2.8（MIC_CLK） | G7 |

## MSM261DDB020のピン配置

| ピン | 名前 | 接続 |
|---|---|---|
| 1 | DATA | TP3 |
| 2 | L/R | GND（左スロット） |
| 3 | GND | GND |
| 4 | CLK | TP4 |
| 5 | VDD | TP2（C1 100nF、C2 10µF） |

- VDD 1.6〜3.6V、標準モードのCLK 1.1〜4.8MHz、感度−26dBFS、S/N 64dBです。
- Knowles SPH0641LU4H-1とピン配列・外形が互換です。
- ファームウェアでは16kHz、`I2S_PDM_DSR_16S`（CLK 2.048MHz）で使用します。既定の8Sでは1.024MHzとなり、CLKの動作下限を下回ってしまうためです。
- L/R = GNDとしているため左スロット想定です。無音の場合は右スロットも確認します。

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
