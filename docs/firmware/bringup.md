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
| J1.3 (+5V)–GND をテスターで | 約 5V | OK (2026-10-25、USB 給電) | 5.11V。USB VBUS (PM1 の 0x26) の 5110mV とほぼ同じなので、USB があるときは VBUS がほぼそのまま 5V_OUT に出ているのだと思う。電池だけのときは昇圧 (SY7088) が出すので、電池をつないだら測り直す |
| VBAT / VIN | 電池や USB の状態に合う値 | 一部分かった | VIN (0x24) は 5V_IN ピンの電圧で、本体基板では 5V_IN を使っていないので 0mV で正しい。VBAT は 200ms ごとに読むと 4002〜4492mV で跳ぶ (`bringup/pm1.rb`)。充電 IC (LGS4056HDA-4.35) の満充電 4.35V を超えるので、電池がつながっておらず充電 IC の出力が揺れているのだと思う。VBAT の分圧は BAT_ADC_EN (PM1 の 1 番ピン) で Q1/Q2 を入れたときだけつながる。電池をつないだときにもう一度見る |
| G3 (INT1、ストラッピング) | 起動に影響しない | OK (2026-10-25) | MMA8451Q が初期状態のままで普通に起動した。INT1 を有効にしたあとの起動はタップの段階で見る |
| シェル | 「talking is not ported to this board yet」のあとにプロンプト | OK (2026-10-25) | 前に `wifi_connect failed: CIPHER - Input data contains invalid padding` が出る。wifi.yml が M5Capsule の unique_id で暗号化されているためで、想定どおり |

## 4. irb

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| `PicoRubyVM.memory_statistics` | ヒープが 1MB 前後 | OK (2026-10-25) | `{allocator: :ESTALLOC, total: 1048576, used: 180504, free: 867696, max_free: 864704, frag: 5}` |
| `Machine.unique_id` | 値を控える (wifi.yml の暗号化に使う) | OK (2026-10-25) | `E03CA6D4DB1C` |
| `I2C.new(unit: :ESP32_I2C0, sda_pin: 48, scl_pin: 47)` | 0x6E が読める | OK (2026-10-25) | main.c がバスを外したあとでも Ruby から使える。`read(0x6E, 2, 0x00)` が `[80, 32]`、0x07 (HOLD_CFG) が 0、0x06 (PWR_CFG) が 23 (0x17)。PWR_CFG の bit3 (BOOST5V_EN) がつながる PM1 の 10 番ピンは、Stamp-S3Bat では未接続なので関係ない |
| `I2C.new(unit: :ESP32_I2C1, sda_pin: 11, scl_pin: 10).scan` | 0x1D | OK (2026-10-25) | 0x1D だけが見える (R と W) |
| MMA8451Q の WHO_AM_I (`read(0x1D, 1, 0x0D)`) | 0x1A | OK (2026-10-25、パッチ後) | 最初は `[0]` が返った。R2P2 の ESP32 版 `I2C` が `nostop` を無視して、レジスタ番号を書いたあとに STOP を出していた (`picoruby-i2c/ports/esp32/i2c.c` が `i2c_master_transmit` と `i2c_master_receive` を別々に呼ぶ)。MMA8451Q は STOP でレジスタ番号が 0x00 (STATUS) に戻る。`patches/picoruby/0001-i2c-esp32-repeated-start.patch` で、STOP なしの書き込みを次の読み出しと 1 回の転送 (`i2c_master_transmit_receive`) にまとめるようにして読めた。M5PM1 もこのパッチのまま読める |
| MMA8451Q の加速度 (`load "/home/bringup/imu.mrb"`) | 静止で約 1g | OK (2026-10-25) | ±2g、100Hz。最初は x=-329mg、y=300mg、z=908mg。あとで同じスクリプトで x=-45mg、y=22mg、z=-1000mg になった。どちらも大きさは約 1g なので、基板の向きが途中で変わったのだと思う。z が -500mg 未満だと起動時にシェルに入る |
| タップ (`load "/home/bringup/tap.mrb"`) | INT1 (G3) でタップが分かる | 一部 OK (2026-10-25) | 触れないので、しきい値を 63mg にして自己テストの入り切りを揺れの代わりにした。3 回のうち 1 回をタップとして拾い、PULSE_SRC と INT1 の経路は動いている。1000mg では拾わない。本当に頭をたたいたときの値は未 |
| 指でたたく (`load "/home/bringup/tap_feedback.mrb"`) | たたくたびに拾う | OK (2026-10-25、ぬいぐるみに入れる前) | 素の基板をユーザーが指でたたき続け、拾うたびに ATMC071 のチャイムを鳴らした。しきい値 500mg、750mg、1000mg の 20 秒ずつで 13 回、15 回、16 回。チャイムと 0.3 秒の待ちで約 1.2 秒に 1 回しか拾えないので、待っている間のタップはほぼ全部拾えている。軸は X と Z が多い。Ruby で読んだ加速度の変化は 200〜2900mg。ぬいぐるみに入れたら、しきい値を決め直す |
| 話している間の誤検出 (`load "/home/bringup/tap_self.mrb"`) | 自分の声をタップと取り違えない | OK (2026-10-25、ぬいぐるみに入れる前) | 基板に触らず、音量 7 で 8 秒話し続けた。1000mg でも 2000mg でも、静かなとき、話している間、話し終わった直後の 1.5 秒のどれも 0 回。加速度の変化は静かなときで約 20mg、話している間で約 50mg。ぬいぐるみに入れたら測り直す |

## 5. ATMC071

`load "/home/bringup/atmc.mrb"` で確かめる。ATMC071 は J1 に挿したまま、スピーカーもつないだまま。

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| UART の向き | 応答が返る | OK (2026-10-25) | ハンドオフどおりの TX = G8、RX = G9 では何も返らない。**TX = G9、RX = G8** で応答した。ネット名の ATMC_RX (G9) / ATMC_TX (G8) は ATMC071 側から見た名前だった。`Board::VOICE_TX` / `VOICE_RX` を直した |
| 線の待機レベル | ATMC071 の TX が High に保つ | OK (2026-10-25、GPIO のパッチ後に測り直した) | プルダウンで G8 は 1、G9 は 0 (`bringup/atmc_lines.rb`)。G8 は ATMC071 の TX で、待機中の High を出している。G9 は ATMC071 の RX (入力) なので誰も駆動していない。比べたつながっていない G12、G13 も 0。VD (3.3V) は来ている。パッチの前は `PULL_DOWN` がプルアップと両方入っていたので、G8、G9 とも 1 と記録していた |
| `#V` | バージョンと `>` | OK (2026-10-25) | `AqTk1-F1 20th Reissued Edition-Rev.A` と `>`。28ms |
| `#G5`、`#S5` | `>` | OK (2026-10-25) | 15ms ほど |
| `こんにちわ。` | 話して `>` | OK (2026-10-25) | `>` まで 847ms。音は聞いていない (リモートで確かめた) |
| `ぬいぐるみの、ぬぬいです。` | 話して `>` | OK (2026-10-25) | 1937ms |
| 知らないコマンド `#Q` | `EXXX>` | OK (2026-10-25) | `E251` と `>` |
| 待機からの起動で 1 文字目が欠けるか | 欠けない | OK (2026-10-25) | コマンドごとに待機に入り、次の 1 バイトで起きる。毎回 `#V` の `#` が欠けずに通ったので、欠けない |
| 音量と音質 (`load "/home/bringup/volume.mrb"`) | 歪まない、止まらない | OK (2026-10-25) | 5 から 8 まで順に話させて、ユーザーが聞いた。5 できれいに聞こえ、7 まで上げても問題ない。`Board::VOICE_VOLUME = 7` にして起動時に設定する |
| 大きな音のときの 5V の落ち込み (`load "/home/bringup/loud.mrb"`) | 止まらない | OK (2026-10-25、USB 給電) | 音量 7 で 15 秒話し続けて、J1.3 は最低 5.10V、ほとんど 5.11V。テスターの平均値なので短い落ち込みは見えない。ATMC071 は止まらず、エラーもなかった。電池だけのときは未 |
| `nui/voice.rb` (`load "/home/bringup/voice.mrb"`) | 話す、止める、エラーを返す | OK (2026-10-25) | `Voice.say` は `>` まで待つ (850ms)。`Voice.start` のあと 500ms で `speaking?` が true、`Voice.stop` (`$`) で止まる。漢字は `E105 unknown kana` |
| 読めない記号 (`load "/home/bringup/voice_try.mrb"`) | — | 分かった (2026-10-25) | `づ` `ぢ` は E105 (AquesTalk の読み記号にない)。`Voice` が `ず` `じ` に置き換える。`<NUM VAL=12>` と `<NUMK VAL=12 COUNTER=じ>` は読める。`<ALPHA VAL=...>` はこの ATMC071 では E106 |
| 半端な行が残ったとき (`load "/home/bringup/voice_flush.mrb"`) | 次のコマンドが通る | OK (2026-10-25、`Voice.reset` を足したあと) | 書き込みが途中で切れて ESP32 が 3 秒ごとに再起動を繰り返したあと、起動時の `#G7` が `E200 too long` になった。再起動の間に改行のないデータが ATMC071 に届いて残ったのだと思う。改行なしで 1200 バイト送ると再現し、空の改行を送ると ATMC071 は `>` か `E200` を返して捨てる。起動時に `Voice.reset` (空の改行) を送ってから音量を設定する |

## 6. Wi-Fi と TLS

`storage/etc/network/wifi.yml` は M5Capsule の `unique_id` で暗号化されているので作り直す。

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| `rake wifi_config SSID=... PASSWORD=... UNIQUE_ID=...` のあと `rake build flash` | 起動時に自動接続 | OK (2026-10-25) | ユーザーが `UNIQUE_ID=E03CA6D4DB1C` で作り直した。起動から約 9 秒で接続し、IP の取得と NTP まで通った |
| `load "/home/nui/tls_check.mrb"; tls_check("example.com", "/")` | ハンドシェイクが通り、応答の 1 行目が出る | OK (2026-10-25) | ハンドシェイク 3026ms、TLSv1.2、`HTTP/1.1 200 OK`。Ruby のヒープは前 241KB、通信中 256KB、後 224KB (1MB のうち) |
| 会話 (表向きに置いて起動、タップ → 話す → タップ) | 文字起こしと返事が返り、読み上げる | 一部 OK (2026-10-25) | `nui.json` をこのマシン (192.168.0.10) に向け、`pnpm dev:lan` で試した。文字起こしは正確で、人の声の大きさは足りている。2 回目のタップから返事まで 4.0〜5.2 秒 (文字起こし約 0.6 秒、LLM 3.2〜4.3 秒)。返事の「こんにちは」の「は」を ATMC071 は「ha」と読み、漢字 (「会えて」) が入ると E105 で黙った。`persona.md` でかな表記にさせる |

## 7. マイク

マイク基板は J2 につないだまま。音を出せないので、ATMC071 に話させてその音を拾えるかで確かめた。

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| DATA (G6) の待機 | クロックを止めると浮く | OK (2026-10-25、GPIO のパッチ後) | プルダウンで 0、プルアップで 1 (`bringup/mic.rb`) |
| `PDMMic.new(clk: 7, data: 6).start` | 始まる | OK (2026-10-25) | `pdm_mic: started: clk=7 data=6 rate=16000 buffer=16384`。DSR_16S (CLK 2.048MHz) |
| 静かなときの値 (`load "/home/bringup/mic.mrb"`) | 値が揺れる (DATA が張り付いていない) | OK (2026-10-25) | 100ms ごとの平均からのずれは 4〜15。平均 (直流分) は 1374 から 1238 へゆっくり下がった。ほかの雑音は小さい (RMS 約 7、-73dBFS) |
| ATMC071 が話している間 | 値が大きくなる | OK (2026-10-25) | 平均からのずれが 1700 前後に増え、最小 -2998、最大 5484。このスクリプトは Ruby での計算が録音より遅く、`overflowed=true` になる (計算の都合で、録音の問題ではない) |
| 録音を WAV にする (`load "/home/bringup/mic_dump.mrb"`) | 話した言葉の区切りが見える | OK (2026-10-25) | 4 秒 (128000 バイト) を 16 進でシリアルに出し、ホストで WAV にした。出し終わるまで 2 分ほどかかる。`overflowed=false`、クリップなし、ピーク 6118 (-14dBFS)。100ms ごとの RMS で「こんにちわ」「ぬいぐるみの」「ぬぬいです」の 3 つの句と、その間の無音 (RMS 約 7) が分かれた。音質は未 (聞いて確かめる) |
| 人の声の大きさ | 文字起こしに足りる | 対策した、実機での確認は未 (2026-10-25) | 「81かける9は」を `tools/pcm-sink.rb` で録ると、声の部分の RMS は 100〜300 (約 -40dBFS)、ピーク -17dBFS、直流分約 1200。同じ音で比べると、録りながらの文字起こし (`gpt-live-transcribe`) は等倍で 3 回とも聞き違え (「一しかけで九は」など)、4 倍にして delay を medium 以上にすると正しくなった。ファイルの文字起こし (`gpt-transcribe`) は等倍でも 4 倍でも正しい。実時間で流したときの送り終わりからの時間は live 約 600ms、file 約 680ms。直流分を取って 4 倍にする処理を `pdm_mic.c` に入れ (`Board::MIC_GAIN = 4`)、サーバーは `PCM_STT = "file"` にした。4 倍の実機で live のまま試すと「懐かしで9は」「आठ掛けで九は」で、file に切り替えたあとの実機での確認はまだ |

## 8. LINE_R と手のパッド

`load "/home/bringup/line_r.mrb"` で確かめる。ペンライトはつながず、手には触れない。電圧は ADC (12dB 減衰) の生の値を 3300mV 満点で換算したもので、3.1V あたりから上は 3300mV に張り付く。

| 項目 | 期待値 | 結果 | メモ |
|---|---|---|---|
| G1 (左手)、G2 (右手) を内蔵プルアップで | 約 3.3V (何もつながっていない) | OK (2026-10-25) | どちらも 3300mV |
| G1、G2 を内蔵プルダウンで | 約 0V | OK (2026-10-25、GPIO のパッチ後) | どちらも 0mV。パッチの前は約 1300mV で、プルアップとプルダウンが両方入っていた (下のメモ) |
| OE# = L、G4 = L で G2 をプルアップ | 0V 近く (U3 が LINE_R を Low に引く) | OK (2026-10-25) | 290mV。R5 4.7k と内蔵プルアップの分圧で、プルアップは約 49k になる |
| OE# = L、G4 = H で G2 をプルダウン | 約 3.3V (LINE_R が 5V、BAT54S でクランプ) | OK (2026-10-25) | 3300mV。5ms だけ駆動した |
| OE# = H に戻して G2 をプルダウン | 0V (U3 が Hi-Z) | OK (2026-10-25) | 0mV |
| 5V_OUT | U3 の 5V 側 (VCCA) に来ている | 間接的に OK (2026-10-25) | U3 が LINE_R を G4 のとおりに駆動したので、VCCA に電源が来ている。電圧はテスターで J1.3 を測って確かめる |
| タッチ (TOUCH1/2) の値 (`load "/home/bringup/pads.mrb"`) | 触れると変わる | 未 | `picoruby-nunui-pad` を作った (2026-10-25、ビルドだけ)。10 秒の間、両手のタッチ値とプルアップ・プルダウンでの電圧を 0.5 秒ごとに出す。触れる、握る、両手を合わせる、で値を比べてしきい値を決める |
| LINE_R の給電 (`load "/home/bringup/lightstick.mrb"`) | ソフトスタートのあと G2 が 3V 近く、短絡なし | 未 | `picoruby-nunui-equip` を作った (2026-10-25、ビルドだけ)。ペンライトなしでも、`Equip.start` が `:on` になり G2 が約 3.1V (ADC の上限) になるかは見られる |
| ペンライト | 光る、外したことが分かる | 未 | ペンライトをつないで `bringup/lightstick.mrb` を流す。赤、緑、青、白、橙が 1 秒ずつ出るか、止めたあと G2 のプルアップでの電圧がどう下がるか (外したことの判定に使う) を見る |
| ペンライトの自動検出 (`nui/lightstick.rb`) | つけると光り、外すと止まる | 未 | 会話モードでタップを待つ間に `Lightstick#poll` が回る。G2 のプルアップが 0.2V 未満 3 回で給電、10 秒ごとに 0.5 秒止めて 2V 未満ならついている。しきい値は回路からの見積もりで、実測で直す |

## メモ

- シリアルを開くと基板がリセットされる (USB JTAG/serial)。irb を自動で使うときは起動を 10 秒ほど待ってから送る
- R2P2 の ESP32 版 `GPIO` は、`gpio_reset_pin` がプルアップを入れたままにし、`pull_down_at` もプルアップを切らなかった。`GPIO.new(pin, GPIO::IN)` は黙ってプルアップになり、`GPIO::PULL_DOWN` は両方入って中間の電圧になる。`patches/picoruby/0002-gpio-esp32-exclusive-pulls.patch` で、初期化ではプルなし、`pull_up_at` / `pull_down_at` は片方だけにした
- 書き込み (`rake flash`) が途中で切れると、フラッシュが消えたままになり、`invalid header: 0xffffffff` を出して約 3 秒ごとに再起動を繰り返す。USB も毎回つながり直すので、`rake flash` の準備の間にポートが消えて失敗し続ける。ポートが読み書きできるようになった瞬間に esptool を直接呼ぶと書き込めた (`build/` で `esptool.py --chip esp32s3 -p /dev/ttyACM0 -b 460800 --before default_reset --after no_reset write_flash @flash_args`)
