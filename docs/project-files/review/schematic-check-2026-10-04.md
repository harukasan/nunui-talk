# 回路図チェック（nunui-board / nunui-lightstick）2026-10-04

対象: スレッドに添付された nunui-board.kicad_sch と nunui-lightstick.kicad_sch。
方法: 両方の回路図からネットリストを自前スクリプトで抽出し（kicad-cli は使えない環境）、配線の取りこぼし・浮きワイヤ・電源短絡を確認したうえで、各部品のピン番号をデータシートと照合した。

## 結論

致命的な接続ミス（電源短絡、ピンの取り違え、必須ピンの未接続）は見つからなかった。
浮いたワイヤ端は両回路図ともゼロ。GND・+3V3・+5V・VDD はそれぞれ独立したネットになっている。

## 要対応ではないが確認してほしい点

1. **5V_OUT は起動直後オフ（ファーム側の対応が必要）**
   M5 の M5PM1 ドキュメントに「EXT_5V_OUT is not enabled」とあり、PM1 の G1（5VOUT_EN）を `pm1.gpioSetOutput(M5PM1_GPIO_NUM_1, true)` で立てるまで +5V は出ない。
   - 4245 は TI データシート上どちらの電源から立ち上げても可（片側が 100mV 未満なら I/O はハイインピーダンス）なので問題なし。
   - ATMC071 は VA ≥ VD が条件。VD を J1.5（+3V3）、VA を J1.3（+5V）に配線する場合、5V を有効にするまで VA=0V・VD=3.3V になる。起動直後に 5V を有効にするか、それまで ATMC に話しかけない運用にしてほしい（VA<VD の状態で壊れるかどうかはデータシートに記載がないので推測）。
   - 5V 昇圧の定格は 0.6A（M5 回路図 S015 の記載）。
2. **ペンライト接続時の突入電流（推測）**
   LINE_R は 4245 の A1〜A8 を並列にして R4 10Ω 経由で出している。ペンライト側は 1N5819 経由で 100µF なので、LINE が High になった瞬間のピークは最大で約 5V/10Ω ≈ 0.5A、時定数は約 1ms。TI の絶対最大定格は出力 1 本あたり ±50mA（8 本で 400mA）、VCCA ピン（1 本だけ）が ±100mA なので、瞬間的には定格を超える。定常時の LED 電流（最大 60mA 程度）は範囲内。気になる場合は R4 を 22〜33Ω に上げる（VDD がさらに下がるので輝度上限とのトレードオフ）か、ファームで OE を有効にした直後は LINE を短いパルスで少しずつ充電する。
3. **LINE_L（左手）はタッチ専用**
   LINE_L は J2.1 と R6（4.7k → TOUCH_L / G1）だけにつながっていて、4245 では駆動していない。左手にはペンライトを付けない前提なら OK。
4. **PL9823-F5 のピン順**
   J1 は 1=DIN, 2=VDD, 3=GND, 4=NC。PL9823 系の一般的な並び（DIN, VDD, GND, DOUT）と一致するが、販売店によって「1=VDD, 2=DIN」と書いているもの、P9823 では「1:GND 2:DO 3:VDD 4:DIN」としているものもある。VDD と GND が入れ替わると LED が VDD-GND 間の短絡になり、4245 の出力も巻き込むので、はんだ付け前に実物で一番長い足（VDD）と並びをテスターで確認してほしい。
5. **ESP32-S3 の G3 はストラップピン**
   IMU_INT1 を G3 に入れている。JTAG 選択の eFuse を焼いていなければ起動に影響しない。MMA8451Q の INT1 は既定でプッシュプル・アクティブ Low なので、リセット中は High か Hi-Z。

## 部品ごとのピン照合

| 部品 | 回路図のピン | データシート | 判定 |
|---|---|---|---|
| U3 SN74LVC4245APWR | 1 VCCA(+5V), 2 DIR(GND), 3-10 A1-A8, 11-13 GND, 14-21 B8-B1, 22 OE#, 23/24 VCCB(+3V3) | TI SCAS375 の PW パッケージ表と一致。DIR=L・OE#=L で B→A | OK。OE# は R3 10k で +3V3 にプルアップ、G5 で制御なので起動時は切り離し |
| U2 MMA8451Q | 1 VDDIO, 2 BYP(C4 100n), 3 NC(未接続), 4 SCL, 5 GND, 6 SDA, 7 SA0(+3V3), 8 NC→GND, 9 INT2(NC), 10 GND, 11 INT1→G3, 12 GND, 13 NC→GND, 14 VDD, 15/16 NC→+3V3 | NXP データシート Table: pin 3 は「Leave open. Do not connect」、8/13/15/16 は「can be GND or VDD」。BYP 0.1µF、VDD 側 100nF+4.7µF | OK。I2C アドレスは SA0=1 なので 0x1D。SDA/SCL は 4.7k で +3V3 にプルアップ |
| U2 フットプリント | 1-5 左、6-8 下、9-13 右、14-16 上（上面視で反時計回り） | QFN-16 3×3（5/3/5/3 配置） | OK（nunui-board-5v.kicad_pcb で確認） |
| D1/D2 BAT54S | 1 A→GND, 2 K→+3V3, 3 COM→TOUCH_x | BAT54S（SOT-23）: 1=D1 アノード, 2=D2 カソード, 3=共通 | OK。部品説明欄に「SOT-323」とあるが BAT54S は SOT-23（SOT-323 は BAT54SW）。フットプリントは SOT-23 で正しい |
| U1 Stamp-S3Bat | 1-5 G1-G5, 6 GND, 7 5V_OUT, 8 G6, 9 G7, 10 GND, 11 PY_G4_WAKE, 12 G11, 13 G10, 14 G9, 15 G8, 16 VBAT, 17 3V3_L2, 18 5V_IN | M5 公式のピン図は画像のみで、この環境からは取得できなかった | **未照合（推測で OK）**。シンボル・フットプリントとも M5 公式ライブラリ由来。基板発注前にモジュール裏のシルク表記と 1 度見比べてほしい。内部 I2C は G47/G48（M5PM1 0x6E）なので G10/G11 の 0x1D とは衝突しない |
| ATMC071（J1 経由） | J1.3 +5V, J1.4 GND, J1.5 +3V3, J1.7 ATMC_RX(G9), J1.8 ATMC_TX(G8) | VD 2.0〜3.6V、VA 2.5〜5.5V、RX は 5V トレラント・内部プルアップあり、TX は VD レベル | OK。VD は必ず J1.5（3.3V）側につなぐ。J1.3 の 5V を VD に入れると定格超過 |
| D2 SK6812SIDE-A | 1 DIN, 2 VDD, 3 DOUT(NC), 4 GND | Normand データシート: 1 DIN, 2 VDD, 3 DOUT, 4 GND | OK。フットプリント（v3）の pad 1-4 も同じネット |
| D1 1N5819WS | 1 K→VDD, 2 A→LINE | SOD-323、pad 1 がカソード（帯側） | OK |
| J1 PL9823-F5 | 1 DIN, 2 VDD, 3 GND, 4 NC | 上記 4 のとおり資料で食い違いあり | **実物で要確認** |

## 基板間インターフェース

| 本体側（J2） | ペンライト側 | 確認 |
|---|---|---|
| J2.3 LINE_R（4245 A出力 → R4 10Ω、5V 振幅） | TP2 LINE → 1N5819WS → VDD、R1 220Ω → DIN | 電圧レベルは一致。DIN の VIH は 0.7×VDD で、5V 振幅なら足りる |
| J2.2 / J2.4 / J2.5 GND | TP1 GND | 一致 |
| J2.1 LINE_L | （接続なし） | 左手はタッチ専用（上記 3） |

R5/R6 4.7k と BAT54S のクランプにより、LINE が 5V のとき TOUCH 側へ流れ込む電流は約 0.3mA で、+3V3 に逃げる。問題なし。

## 参考資料

- TI SN74LVC4245A データシート: https://www.ti.com/lit/ds/symlink/sn74lvc4245a.pdf
- NXP/Freescale MMA8451Q データシート: https://cdn-shop.adafruit.com/datasheets/Freescale_MMA8451QR1.pdf
- M5 Stamp-S3Bat: https://docs.m5stack.com/en/core/Stamp-S3Bat 、M5PM1: https://docs.m5stack.com/en/arduino/m5stamp_s3bat/m5pm1 、回路図 S015: https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1222/S015-SCH_Stamp-S3BAT.pdf
- ATMC071: https://www.a-quest.com/products/aquestalk_atmc071.html 、マニュアル https://www.a-quest.com/archive/manual/atmc071_man.pdf
- SK6812SIDE-A: https://www.normandled.com/upload/201810/SK6812%20SIDE-A%20LED%20Datasheet.pdf
- PL9823 / P9823: https://ifuturetech.org/product/5mm-pl9823-addressable-neopixel-rgb-led/ 、http://shop.boxtec.ch/pub/diverse/P9823.pdf
