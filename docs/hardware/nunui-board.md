<!--
SPDX-FileCopyrightText: 2026 Shunsuke Michii
SPDX-License-Identifier: CERN-OHL-W-2.0
-->

# nunui-board（本体基板）

後頭部に内蔵するキャリア基板です（2層、25.4×27.94mm）。裏面にM5Stamp S3Bat（U1）を搭載し、加速度センサー、レベル変換IC、ATMC071用のヘッダーJ1、手およびマイク用のソケットJ2を備えています。製造・実装済みです。

## GPIOの役割

| Stampパッド | GPIO | ネット | 役割 |
|---|---|---|---|
| 1 | G1 | TOUCH_L | 未使用（TOUCH1 / ADC1_CH0）。R6 4.7k → LINE_L（J2.1） |
| 2 | G2 | TOUCH_R | 左手（TOUCH2 / ADC1_CH1）。R5 4.7k → LINE_R |
| 3 | G3 | IMU_INT1 | MMA8451QのINT1。ストラッピングピン |
| 4 | G4 | EQUIP_DATA | U3 B1〜B8（8本束ね）→ LINE_Rへ出力するデータ |
| 5 | G5 | ~{EQUIP_OE_N} | U3のOE#。Lowで出力有効。R3 10kで+3V3にプルアップ |
| 8 | G6 | MIC_DAT | PDMデータ（J2.7） |
| 9 | G7 | MIC_CLK | PDMクロック（J2.8） |
| 12 | G11 | I2C_SDA | MMA8451Q。R1 4.7kでプルアップ |
| 13 | G10 | I2C_SCL | MMA8451Q。R2 4.7kでプルアップ |
| 14 | G9 | ATMC_RX | ATMC071とのUART。ESP32のTX（ATMC071のRXへ） |
| 15 | G8 | ATMC_TX | ATMC071とのUART。ESP32のRX（ATMC071のTXから） |
| 7 | 5V_OUT | +5V | U3 VCCA、J1.3（ATMC071 VA）。M5PM1で有効化 |
| 17 | 3V3_L2 | +3V3 | U2、U3 VCCB、J1.5（ATMC071 VD）、J2.6（マイク） |

- 内部I2C（M5PM1、`0x6E`）はG47 = SCL、G48 = SDAであり、外部I2C（G10/G11）とは独立したバスになっています。
- M5Stamp S3Batのパッド番号とGPIOの対応はM5Stack公式回路図（S015）のJ3/J5配列と一致します（実機での全ピン導通確認は未実施です）。
- UARTの向きは2026-10-25に実機で確認済みです。ESP32のTX = G9、RX = G8でATMC071が応答します。ネット名の`ATMC_RX` / `ATMC_TX`はATMC071側から見た名称であり、ESP32側のピン割り当てと逆表記になっている点に注意してください。
- ネット名の`LINE_R` / `TOUCH_R`はぬいの左手（ペンライト装着側）に対応しています。

## 回路の要点

- **手のパッドの保護**: G1/G2は4.7kΩ（R6/R5）を直列に挟み、BAT54S（D1/D2）でGNDと+3V3にクランプしています（手の接点側にTVSダイオードは設けていません）。`LINE_R`が5VのときG2へ流れ込む電流は約0.3mAで、+3V3側へ逃がされます。
- **レベル変換IC U3（SN74LVC4245A）**: DIRはGND固定でB → A方向です。A1〜A8を束ねてR4（10Ω）経由で`LINE_R`へ出力します。OE#はR3（10kΩ）で+3V3にプルアップしているため、ESP32のリセット中はHi-Zになります。いずれかの電源が100mV未満の場合もI/OはHi-Zになります。
- **ペンライト接続時の突入電流［計算値］**: 空の100µFへそのまま接続した瞬間は最大で約5V / 10Ω ≈ 0.5A（時定数約1ms）が流れ、U3の絶対最大定格（出力1ピンあたり±50mA、VCCAピン±100mA）を瞬間的に超過します。そのためファームウェア側では、給電開始時にG4を短いパルス（ソフトスタート）で駆動して緩やかに充電します。
- **ATMC071の電源**: VDはJ1.5（+3V3）、VAはJ1.3（+5V）です。VA ≥ VDの条件があるため、起動後ただちに`5V_OUT`を有効化します。5V出力がオフの間はATMC071へ送信しません。
- **MMA8451Q（U2）**: SA0 = +3V3のためI2Cアドレスは`0x1D`です。pin 3はデータシートの指定どおり未接続とし、NCピンの8/13はGND、15/16は+3V3へ接続しています。INT1は既定でプッシュプル・アクティブLowです。
- **G3（ストラッピングピン）**: JTAG選択用のeFuseを書き込まない限り起動には影響しません。INT1がHighの状態で起動して問題ないかは実機で確認します。
- **J1の1・2・6番ピンは未接続**: スピーカー（O+/O−）はATMC071モジュールから直接配線します。A5（発声中High）は使用しません。
- **部品説明の誤記**: KiCad上でD1/D2の説明欄が「SOT-323」になっていますが、BAT54SのパッケージはSOT-23です（SOT-323はBAT54SW）。フットプリント自体はSOT-23で正しく設定されています。

## KiCad から生成した表

<!-- generated: tools/kicad_to_md.rb -->

出典: `~/KiCad/nunui-board/nunui-board.kicad_sch` (Eeschema 10.0.7、2026-10-25 に書き出し)

### 部品表

| 参照記号 | 値 | フットプリント | 説明 |
|---|---|---|---|
| C1 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C2 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C3 | 4.7u | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C4 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C5 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C6 | 100n | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| C7 | 10u | `Capacitor_SMD:C_0603_1608Metric` | Unpolarized capacitor |
| D1 | BAT54S | `Package_TO_SOT_SMD:SOT-23` | Vr 30V, If 200mA, Dual schottky barrier diode, in series, SOT-323 |
| D2 | BAT54S | `Package_TO_SOT_SMD:SOT-23` | Vr 30V, If 200mA, Dual schottky barrier diode, in series, SOT-323 |
| J1 | Conn_01x08_Pin | `Connector_PinHeader_2.54mm:PinHeader_1x08_P2.54mm_Vertical` | Generic connector, single row, 01x08, script generated |
| J2 | Conn_01x08_Socket | `Connector_PinSocket_2.54mm:PinSocket_1x08_P2.54mm_Vertical` | Generic connector, single row, 01x08, script generated |
| R1 | 4.7k | `Resistor_SMD:R_0603_1608Metric` | Resistor |
| R2 | 4.7k | `Resistor_SMD:R_0603_1608Metric` | Resistor |
| R3 | 10k | `Resistor_SMD:R_0603_1608Metric` | Resistor |
| R4 | 10 | `Resistor_SMD:R_1206_3216Metric` | Resistor |
| R5 | 4.7k | `Resistor_SMD:R_0603_1608Metric` | Resistor |
| R6 | 4.7k | `Resistor_SMD:R_0603_1608Metric` | Resistor |
| U1 | M5StampS3_BAT | `M5Stack:Stamp-S3Bat` | M5Stack Stamp-S3Bat (S015) ESP32-S3-PICO-1-N8R8 module with M5PM1 power management, 23-pad castellated |
| U2 | MMA8451Q | `MMA8451Q:QFN-16_3x3mm_P0.5mm_NXP_2077-02` | NXP MMA8451Q 3-axis 14-bit accelerometer, I2C, +-2/4/8g, 32-sample FIFO, tap/freefall/motion/transient/orientation. BYP: 100nF to GND. Pin 3 MUST be left unconnected. SA0=0: 0x1C, SA0=1: 0x1D. VDD/VDDIO: 100nF + 4.7uF. |
| U3 | SN74LVC4245APWR | `Package_SO:TSSOP-24_4.4x7.8mm_P0.65mm` | Octal bus transceiver, 3.3V(B) to 5V(A) level shifter, 3-state. VCCA=5V port A, VCCB=3.3V port B. OE#=L & DIR=L: B->A, DIR=H: A->B, OE#=H: Hi-Z |

部品数: 20

### ネット一覧

| ネット | 接続 (参照記号.ピン 名前) |
|---|---|
| `+3V3` | C1.1, C2.1, C3.1, C5.1, D1.2 K, D2.2 K, J1.5 Pin_5, J2.6 Pin_6, R1.1, R2.1, R3.1, U1.17 3V3_L2, U2.1 VDDIO, U2.7 SA0, U2.14 VDD, U2.15 NC, U2.16 NC, U3.23 VCCB, U3.24 VCCB |
| `+5V` | C6.1, C7.1, J1.3 Pin_3, U1.7 5V_OUT, U3.1 VCCA |
| `ATMC_RX` | J1.7 Pin_7, U1.14 G9 |
| `ATMC_TX` | J1.8 Pin_8, U1.15 G8 |
| `EQUIP_DATA` | U1.4 G4, U3.14 B8, U3.15 B7, U3.16 B6, U3.17 B5, U3.18 B4, U3.19 B3, U3.20 B2, U3.21 B1 |
| `I2C_SCL` | R2.2, U1.13 G10, U2.4 SCL |
| `I2C_SDA` | R1.2, U1.12 G11, U2.6 SDA |
| `IMU_INT1` | U1.3 G3, U2.11 INT1 |
| `LINE_L` | J2.1 Pin_1, R6.1 |
| `LINE_R` | J2.3 Pin_3, R4.2, R5.1 |
| `MIC_CLK` | J2.8 Pin_8, U1.9 G7 |
| `MIC_DAT` | J2.7 Pin_7, U1.8 G6 |
| `TOUCH_L` | D1.3 COM, R6.2, U1.1 G1 |
| `TOUCH_R` | D2.3 COM, R5.2, U1.2 G2 |
| `~{EQUIP_OE_N}` | R3.2, U1.5 G5, U3.22 ~{OE} |
| `GND` | C1.2, C2.2, C3.2, C4.2, C5.2, C6.2, C7.2, D1.1 A, D2.1 A, J1.4 Pin_4, J2.2 Pin_2, J2.4 Pin_4, J2.5 Pin_5, U1.6 GND, U1.10 GND, U2.5 GND, U2.8 NC, U2.10 GND, U2.12 GND, U2.13 NC, U3.2 DIR, U3.11 GND, U3.12 GND, U3.13 GND |
| `Net-(U2-BYP)` | C4.1, U2.2 BYP |
| `Net-(U3-A1)` | R4.1, U3.3 A1, U3.4 A2, U3.5 A3, U3.6 A4, U3.7 A5, U3.8 A6, U3.9 A7, U3.10 A8 |

### 未接続ピン

| 参照記号.ピン | 名前 |
|---|---|
| J1.1 | Pin_1 |
| J1.2 | Pin_2 |
| J1.6 | Pin_6 |
| U1.11 | PY_G4_WAKE |
| U1.16 | VBAT |
| U1.18 | 5V_IN |
| U2.3 | NC |
| U2.9 | INT2 |

### J1 (Conn_01x08_Pin) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | Pin_1 | (未接続) |
| 2 | Pin_2 | (未接続) |
| 3 | Pin_3 | `+5V` |
| 4 | Pin_4 | `GND` |
| 5 | Pin_5 | `+3V3` |
| 6 | Pin_6 | (未接続) |
| 7 | Pin_7 | `ATMC_RX` |
| 8 | Pin_8 | `ATMC_TX` |

### J2 (Conn_01x08_Socket) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | Pin_1 | `LINE_L` |
| 2 | Pin_2 | `GND` |
| 3 | Pin_3 | `LINE_R` |
| 4 | Pin_4 | `GND` |
| 5 | Pin_5 | `GND` |
| 6 | Pin_6 | `+3V3` |
| 7 | Pin_7 | `MIC_DAT` |
| 8 | Pin_8 | `MIC_CLK` |

### U1 (M5StampS3_BAT) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | G1 | `TOUCH_L` |
| 2 | G2 | `TOUCH_R` |
| 3 | G3 | `IMU_INT1` |
| 4 | G4 | `EQUIP_DATA` |
| 5 | G5 | `~{EQUIP_OE_N}` |
| 6 | GND | `GND` |
| 7 | 5V_OUT | `+5V` |
| 8 | G6 | `MIC_DAT` |
| 9 | G7 | `MIC_CLK` |
| 10 | GND | `GND` |
| 11 | PY_G4_WAKE | (未接続) |
| 12 | G11 | `I2C_SDA` |
| 13 | G10 | `I2C_SCL` |
| 14 | G9 | `ATMC_RX` |
| 15 | G8 | `ATMC_TX` |
| 16 | VBAT | (未接続) |
| 17 | 3V3_L2 | `+3V3` |
| 18 | 5V_IN | (未接続) |

### U2 (MMA8451Q) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | VDDIO | `+3V3` |
| 2 | BYP | `Net-(U2-BYP)` |
| 3 | NC | (未接続) |
| 4 | SCL | `I2C_SCL` |
| 5 | GND | `GND` |
| 6 | SDA | `I2C_SDA` |
| 7 | SA0 | `+3V3` |
| 8 | NC | `GND` |
| 9 | INT2 | (未接続) |
| 10 | GND | `GND` |
| 11 | INT1 | `IMU_INT1` |
| 12 | GND | `GND` |
| 13 | NC | `GND` |
| 14 | VDD | `+3V3` |
| 15 | NC | `+3V3` |
| 16 | NC | `+3V3` |

### U3 (SN74LVC4245APWR) のピン

| ピン | 名前 | ネット |
|---|---|---|
| 1 | VCCA | `+5V` |
| 2 | DIR | `GND` |
| 3 | A1 | `Net-(U3-A1)` |
| 4 | A2 | `Net-(U3-A1)` |
| 5 | A3 | `Net-(U3-A1)` |
| 6 | A4 | `Net-(U3-A1)` |
| 7 | A5 | `Net-(U3-A1)` |
| 8 | A6 | `Net-(U3-A1)` |
| 9 | A7 | `Net-(U3-A1)` |
| 10 | A8 | `Net-(U3-A1)` |
| 11 | GND | `GND` |
| 12 | GND | `GND` |
| 13 | GND | `GND` |
| 14 | B8 | `EQUIP_DATA` |
| 15 | B7 | `EQUIP_DATA` |
| 16 | B6 | `EQUIP_DATA` |
| 17 | B5 | `EQUIP_DATA` |
| 18 | B4 | `EQUIP_DATA` |
| 19 | B3 | `EQUIP_DATA` |
| 20 | B2 | `EQUIP_DATA` |
| 21 | B1 | `EQUIP_DATA` |
| 22 | ~{OE} | `~{EQUIP_OE_N}` |
| 23 | VCCB | `+3V3` |
| 24 | VCCB | `+3V3` |

<!-- /generated -->
