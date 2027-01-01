# ゲートウェイ

パソコンのUSBにつないだ[AtomS3U](https://docs.m5stack.com/ja/core/AtomS3U)で、ぬいの通信を中継します。スマートフォンのテザリングの代わりに使います。

パソコン側では`nunui-gateway`というプログラムが動きます。AtomS3Uから届いたEthernetのフレームを[passt](https://passt.top/)に渡し、passtがふつうのユーザーのソケットとしてパソコンのネットワークへ流します。root権限やネットワークの設定は要りません。

AtomS3Uのファームウェアは、ぬいと同じくESP-IDF、R2P2-ESP32、PicoRubyで動きます。Wi-Fiのアクセスポイントになり、つないだ機器の通信をUSBに流します。

## 構成

| パス | 内容 |
| --- | --- |
| `mrbgems/nunui-gateway/` | パソコン側のプログラム。PicoRubyのmrbgemで、1つの実行ファイルになる |
| `build_config/nunui-gateway.rb` | パソコン側のプログラムのビルドの設定 |
| `CMakeLists.txt`、`main/`、`sdkconfig.defaults`、`partitions.csv` | AtomS3UのファームウェアのESP-IDFプロジェクト |
| `components/nunui-gateway/` | AtomS3UのCのコード（USBなど） |
| `mrbgems/picoruby-nunui-gateway/` | それをRubyから使うmrbgem（`Gateway`モジュール）と、AtomS3UのアプリのRubyのクラス |
| `build_config/xtensa-esp-atoms3u.rb` | AtomS3U用のPicoRubyのビルドの設定 |
| `tray/` | システムトレイで、ぬいの声を鳴らすかを切り替えるプログラム（Python） |
| `systemd/` | パソコン側のプログラムを自動で起動するsystemdの定義 |
| `app/` | AtomS3Uが起動のときに動かす`/home/app.mrb`のもと |
| `test/` | テスト |

## パソコン側のプログラムのビルド

Linuxで動きます。実行にはpasstが必要です（多くの配布で、パッケージの名前も`passt`です）。

```bash
rake setup              # リポジトリの直下で、最初の1回
cd gateway
rake host               # build/host/bin/nunui-gateway ができる
rake test
```

実行ファイルが使う共有ライブラリはlibcとlibmだけなので、`build/host/bin/nunui-gateway`だけを別の場所に置いても使えます。

`rake host`は`vendor/R2P2-ESP32`のPicoRubyを使いますが、その中には何も書き込みません。`INSTALL_DIR`を付けずにPicoRubyを直接ビルドすると、ぬいのファームウェアのビルドが使う`picoruby/bin/mrbc`が置き換わるので、`rake host`を使ってください。

### インストールと自動起動

```bash
rake install            # ビルドして置き、いまから動かす。更新するときも同じ
```

systemdのユーザーのサービスとして、ログインしている間`nunui-gateway run`を動かします。rootの権限は要りません。手で動かしている`run`があれば、先に止めてください。鍵がまだなければ、このあと`nunui-gateway setup`で作ります。

| 場所 | 内容 |
| --- | --- |
| `~/.local/bin/nunui-gateway` | 実行ファイル |
| `~/.config/systemd/user/nunui-gateway.service` | 自動起動の定義（`systemd/nunui-gateway.service`のコピー） |
| `~/.config/nunui-gateway/config.json` | [設定](#設定)と鍵。`rake install`は変えない |

```bash
systemctl --user status nunui-gateway    # 動いているか
journalctl --user -u nunui-gateway -f    # ログ
systemctl --user stop nunui-gateway      # 止める。startで動かす
systemctl --user disable --now nunui-gateway   # 自動起動をやめる
```

- 実行ファイルはコピーなので、リポジトリで別のブランチをビルドしても、動いているものは変わりません。
- ログインしていないときも動かすには、`loginctl enable-linger`を実行します。
- パソコンがスリープしている間は中継も止まります。

## AtomS3Uのファームウェアのビルドと書き込み

ESP-IDFの準備は[firmware/README.md](../firmware/README.md)と同じです。環境を読み込んでから実行します。

```bash
cd gateway
rake build
rake flash PORT=/dev/ttyACM0   # 最初の1回。AtomS3Uのポートを指定する
rake flash                     # 2回目から。先に rake host で nunui-gateway を作っておく
```

- 2回目からの`rake flash`は、`nunui-gateway bootloader`でAtomS3Uを書き込みモードにしてから書き込みます。書き込みが終わると、自分で再起動します。
- ファームウェアが動かなくなったときは、AtomS3Uのボタンを約2秒押し続けると書き込みモードになります。現れたポートを`PORT`に指定してください。同じパソコンにぬいもつないでいるときは、ポートの取り違えに注意してください。
- `build_config/xtensa-esp-atoms3u.rb`や`mrbgems/`を変えたときは、先に`rake clean_picoruby`を実行します。
- アプリのクラスは、`app/`ではなく`mrbgems/picoruby-nunui-gateway/mrblib/`に置きます。`.mrb`のファイルは読み込むとRAMに載りますが、mrbgemのバイトコードはフラッシュに置かれたままなので、PSRAMのないAtomS3UではRAMの余裕が増えます（`.mrb`の大きさの2倍ほど）。その分、Rubyのヒープ（`Rakefile`の`HEAP_SIZE`）をR2P2の既定より小さくし、Wi-FiとUSBに回しています。
- 書き込むと、AtomS3Uの中のファイル（`/etc`など）は消えます。

### LED

AtomS3UのLEDの色で状態がわかります。

| 色 | 状態 |
| --- | --- |
| 緑 | 機器がアクセスポイントにつながっている |
| 青 | 中継できる。つながっている機器はない |
| 橙 | パソコンが中継していない（`nunui-gateway run`が動いていないなど） |
| 紫 | 鍵がまだない。`nunui-gateway setup`で作る |
| 赤 | アクセスポイントが設定を受け付けなかった |
| 消灯 | アプリが動いていない（シェルを使っているとき） |

### シェル

`nunui-gateway run`（自動起動にしているときは`systemctl --user stop nunui-gateway`）を止めて、`nunui-gateway console`を実行し、Ctrl-Cを押すとR2P2のシェルになります。`irb`で`load "/home/app.mrb"`とすると、もとのアプリに戻ります。Ctrl-]で`console`を終わります。

ESP-IDFのコンソールはUSBに出ないため、起動してすぐのログや、異常で止まったときの出力は見えません。前回の起動の理由は`Gateway.status`の`reset_reason`でわかります。

起動のときに出る`wifi_connect failed`は、R2P2が起動のたびに試すWi-Fiの接続がこのファームウェアにはないためで、問題ありません。

## 使いかた

```bash
nunui-gateway setup      # 最初の1回。AtomS3UのWi-Fiの鍵を作る
nunui-gateway run        # 中継する。Ctrl-Cで止まる
nunui-gateway status     # 動いているrunとAtomS3Uの状態。Wi-FiのSSIDも出る
nunui-gateway send 02:00:00:00:00:01 "こんにちは"  # ESP-NOWで送る
nunui-gateway recv       # 届いたESP-NOWのメッセージを出し続ける
nunui-gateway voice on   # ぬいの声をこのパソコンからも鳴らす。voice offで止める
nunui-gateway console    # AtomS3Uのコンソールを端末で使う。runを止めてから。Ctrl-]で終わる
nunui-gateway ports      # 見つけたAtomS3Uのシリアルポート
nunui-gateway restart    # AtomS3Uを再起動する
nunui-gateway bootloader # AtomS3Uを書き込みモードで再起動する
```

- AtomS3Uは、`run`が動いている間だけWi-Fiのアクセスポイントになります。`nunui-gateway status --show-password`に出るSSIDとパスワードでつないだ機器は、パソコンを通してネットワークに出られます。同時に4台までです。
- ぬいは、`setup`が最後に出す`"gateway_key"`の行を`nui.json`に入れておくと、起動するときにAtomS3Uを見つけて自動でつなぎます（[firmware/README.md](../firmware/README.md)の「ゲートウェイにつなぐ」）。
- アクセスポイントが設定を受け付けなかったときは、`status`の`Wi-Fi`の行の終わりが`failed`になります。`run`を起動しなおすと、同じ設定をもう一度適用します。
- SSIDは`nunui-gw-`とAtomS3Uごとに決まる4桁です。パスワードは、`setup`で作った鍵とSSIDから計算します。鍵を変えなければ変わりません。
- チャンネルは、AtomS3Uが起動するたびに1・6・11から空いているものを選びます。固定するときは`nunui-gateway setup --channel 3`のように1〜11で指定し、`--channel 0`で元に戻します。
- つないだ機器のDNSサーバーは、パソコンが使っているものになります。

- `run`は、AtomS3Uを`/dev/serial/by-id`の名前で探します。つながるまで待ち、抜いて挿し直しても自分でつなぎ直します。ポートを自分で選ぶときは`--ethernet`と`--console`に渡します。
- `run`は、passtの起動と終了もします。passtが止まれば起動し直し、5回続けて止まれば終わります。
- シリアルポートを開く権限が要ります。`Permission denied`と出るときは、ポートを持つグループ（`dialout`や`uucp`）に自分を入れてください。

ぬいやAtomS3Uからは、このパソコンが`10.77.0.1`に見えます。パソコンの`127.0.0.1`で待っているサーバーにも、このアドレスで届きます。パソコンのいるLANが`10.77.0.0/24`だと重なって使えません。

### 設定

`~/.config/nunui-gateway/config.json`（`XDG_CONFIG_HOME`があればその下）。`setup`が、自分だけが読めるファイルとして作ります。鍵が入っているので、ほかの人に見せないでください。

| キー | 内容 |
| --- | --- |
| `gateway_key` | 16進数64桁の鍵。`setup`が作る。`run`がAtomS3Uに渡し、AtomS3Uも`/etc/gateway.json`に覚える |
| `channel` | Wi-Fiのチャンネル。1〜11、または0（既定。起動するたびに選ぶ） |
| `passt` | passtへのつなぎかた。`"fd"`（既定）はソケットを直接渡し、`"socket"`はpasstが作るソケットのファイルにつなぐ。`"fd"`で動かない環境では`"socket"`にする |
| `voice` | ぬいの声を鳴らすプログラム（[ぬいの声を鳴らす](#ぬいの声を鳴らす)）。なければ鳴らさない |

## ぬいの声を鳴らす

リレーボード（[firmware/README.md](../firmware/README.md)の「リレーボード（声の中継）」）と同じように、ぬいが話す内容をパソコンのスピーカーから鳴らせます。ATMC071の代わりに、声を作って鳴らすプログラム（発声プログラム）を別に用意し、`nunui-gateway`がそれを動かします。

設定に`voice`を足し、`nunui-gateway voice on`を実行します。`run`は動かしたままでかまいません。

```json
{"gateway_key": "…", "voice": {"command": ["/path/to/program", "引数"], "volume": 5}}
```

| `voice`のキー | 内容 |
| --- | --- |
| `command` | 発声プログラムと引数のリスト（必須）。シェルを通さないので、`~`や変数は使えない |
| `volume` | 音量。0〜9（既定は5）。起動のときに`#G5`のように渡す |
| `on` | `false`なら鳴らさない。`nunui-gateway voice on`と`voice off`が書き換える |

- はじめて設定したときは、ぬいを1回再起動します。ぬいは、ゲートウェイが声を受け取るかを、起動してつなぐときに調べます。そのあとの`voice on`と`voice off`では、再起動は要りません。
- ぬいの`nui.json`に`relay_to`があれば、ぬいはリレーボードにだけ送ります。
- ぬい本体の声はそのまま鳴ります。パソコンからだけ鳴らすには、ぬいの`nui.json`に`"mute": true`を足します。
- `voice off`は、話の途中でも発声プログラムを止めます。`status`の`voice`の行は、`none`（設定がない）、`off`、`on`、`failed`（止まっていて、起動し直すのを待っている）のどれかです。
- 発声プログラムが止まったら、1秒から始めて最大60秒の間をあけながら起動し直します。何度止まっても、`voice`の設定が間違っていても、ネットワークの中継は続けます。
- 鳴らすのは、鍵ありで届いたメッセージだけです。
- ぬいが話した内容は、`run`に`--verbose`を付けたときだけログに出します。
- ぬいから届かなかった行があると、次の行が届いたときに、`voice: line 12 of 02:00:00:00:00:01 did not arrive`のように通し番号をログに出します。聞こえなかったことばが、ここまで届いていたかを見分けるためです。ぬいが起動し直すと番号は1に戻るので、その直前に抜けた行はわかりません。

### システムトレイで切り替える

```bash
rake install_tray       # トレイのプログラムを置き、いまから動かす。更新するときも同じ
```

トレイに出る吹き出しのアイコンをクリックすると、`voice on`と`voice off`が切り替わります。端末で切り替えたときも、アイコンが変わります。

| アイコン | 状態 |
| --- | --- |
| ピンク | 鳴らしている |
| 灰色に斜線 | 止めている。または、`run`が動いていない、`voice`の設定がない |
| オレンジに斜線 | 発声プログラムが止まっていて、起動し直すのを待っている |

- StatusNotifierItemに対応したトレイ（Waybar、KDEなど）に出ます。GNOMEでは拡張機能が要ります。
- システムのPython（`/usr/bin/python3`）のPyGObjectが必要です（Arch Linuxでは`python-gobject`、Debianでは`python3-gi`）。
- `nunui-gateway-tray`という名前のsystemdのユーザーのサービスとして、デスクトップにログインしている間（`graphical-session.target`）動きます。アイコンを消すには、`systemctl --user disable --now nunui-gateway-tray`を実行します。
- `rake test`は、`/usr/bin/python3`以外のPythonでトレイのテストを動かすとき、環境変数`PYTHON`で指定できます。

### 発声プログラムとのやりとり

発声プログラムは、標準入力と標準出力でATMC071と同じように話します。`nunui-gateway`とは別のプログラムにしているのは、音声合成のライブラリのライセンスを、公開しているこのリポジトリから切り離すためです。

| `nunui-gateway`が書くもの | 発声プログラムの答え |
| --- | --- |
| かなの行と改行（UTF-8）。音声記号はATMC071と同じ | 言い終わったら`>`。読めなければ`E105>`のようなエラー番号と`>` |
| `#J…`（チャイム）と改行 | 鳴り終わったら`>` |
| `#S…`（話速）、`#F…`（音程）、`#G0`〜`#G9`（音量）と改行 | `>` |
| `$`（改行なし） | すぐに話をやめて`E255>`。何も話していなければ、何も答えない |

- 次の行は、答えを受け取ってから書きます。30秒待っても答えがなければ`$`を書き、それにも1秒答えなければ終わらせて、起動し直します。
- 起動したら、音量と、最後に届いた話速と音程を先に書きます。
- 標準エラーに出したものは、`run`のログに混ざります。
- 終わらせるときは`SIGTERM`を送ります。

## AtomS3Uとのやりとり

AtomS3UのUSBには、シリアルポートが2本あります。`nunui-gateway`が開いている間、ほかのプログラムは開けません。

### 1本目（コンソール）

シェルとログの出力に、`@gw `とJSONの行が混ざります。AtomS3Uが出す行は、頭に`0x1E`（ASCIIのレコード区切り。下の例では`␞`）を付けます。

```text
@gw {"cmd":"hello","id":1}                         パソコンからの要求
␞@gw {"re":1,"ok":true,"version":"…"}              AtomS3Uの答え
␞@gw {"event":"station","mac":"…","joined":true}   AtomS3Uからのできごと
```

- `0x1E`はふつうのログには出ず、JSONの中にもそのままでは出ないので、改行のないログのすぐ後ろに続いても、途中で切れた行の後ろでも、`nunui-gateway`は始まりを見つけられます。パソコンからの要求に付けないのは、アプリが動いていない間はR2P2のシェルが受け取るためです。
- `ESPNow`のメッセージはBase64にして`data`に入れます。
- 要求には`id`を付け、AtomS3Uは同じ番号の`re`で1回だけ答えます。`nunui-gateway`は、答えが来るか2秒たつまで次を送りません。
- `cmd`は、`hello`（状態を返す）、`configure`（`key`と`channel`を渡す）、`wifi`（SSIDとパスワードを返す）、`restart`（再起動する）、`bootloader`（書き込みモードで再起動する）、`send`（`to`と`data`。届いたかを`ok`で返す）、`add_peer`（`mac`と、鍵ありなら`key`）、`del_peer`（`mac`）、`voice`（`on`が`true`なら、ぬいの声を受け取るとお知らせで伝え、届いたものを`nunui`で渡す）です。`run`は、つなぐたびに`hello`、`configure`、`voice`を送ります。AtomS3Uは、設定が変わったときだけアクセスポイントを作り直します。
- `configure`はチャンネルを選ぶのに時間がかかることがあるため、答えを8秒待ちます。
- `event`は、`ready`（アプリが起動した。`add_peer`で登録した相手は消えているので、もう一度登録する）、`relay`（アクセスポイントが上がった・下がった）、`station`（機器がつながった・離れた）、`recv`（ESP-NOWのメッセージが届いた。`from`、`data`、`secure`、`rssi`）、`nunui`（`nunui-`で始まる、ファームウェアどうしのメッセージが鍵ありで届いた。`from`、`data`。`voice`が`true`のときだけ）です。
- `cmd`、`re`、`event`のどれも読み取れない行はログとして扱い、`run`が`atom: `を付けて標準エラーに出します。鍵やパスワードがログに残らないように、`@gw `、`"key":`、`"password":`のどれかがあれば、そこから後ろを`(not shown)`に置きかえます。

### 2本目（Ethernet）

「4バイトのビッグエンディアンの長さ + Ethernetフレーム」が両方向に流れます。passtが使う形と同じです。

- パソコンがポートを開くとDTRが立ちます。`nunui-gateway`は100ミリ秒待ってそれまでに届いたものを捨て、長さ0のヘッダー（`00 00 00 00`）を1つ送ります。ここから先がフレームの続きだという印です。
- 長さが14〜1600でなければ、フレームの境目がずれたとみなして、ポートを閉じて200ミリ秒後に開き直します。5回続けてだめなら終わります。

## ESP-NOW

AtomS3Uは、中継と同時に[ESP-NOW](../docs/espnow.md)のメッセージもやり取りします。

- アクセスポイントにつないだ機器は、鍵ありの相手として自動で登録します。鍵は`gateway_key`から作るので、機器も同じ`gateway_key`から作った鍵でAtomS3Uを登録します。登録は、機器がアクセスポイントから離れると消えます。
- `send`の宛先には、`status`の`devices`に出るMACアドレスか、近くの全員に送る`ff:ff:ff:ff:ff:ff`を渡します。届かなければ、終了コードが1になります。
- `recv`は、送り主のMACアドレス、空白、メッセージの順に1行ずつ出します。`--json`を付けると、強さや鍵の有無も入ったJSONになります。
- AtomS3Uは、100ミリ秒ごとに自分のSSIDとチャンネルを知らせます。形式は[docs/espnow.md](../docs/espnow.md)の「ゲートウェイのお知らせ」にあります。パスワードと鍵は電波に乗せません。

### パソコンなしでAtomS3Uだけを使う

`app/home/app.rb`を書き換えると、AtomS3Uを1台のESP-NOWの機器として使えます。`Gateway.start_radio`にチャンネルを渡すと、アクセスポイントを作らずにWi-FiとESP-NOWだけを始めます。

```ruby
Gateway.start_radio(6)
nui = ESPNow.add_peer("02:00:00:00:00:01")
while true
  message = ESPNow.recv(seconds: 10)
  nui.send("pong") if message && message[1] == "ping"
end
```

## ネットワークの作り

| 場所 | アドレス |
| --- | --- |
| ぬい（アクセスポイントにつないだ機器） | `10.77.1.2`から |
| AtomS3Uのアクセスポイント側 | `10.77.1.1` |
| AtomS3UのUSB側 | `10.77.0.2`（passtのDHCPで受け取る） |
| パソコン | `10.77.0.1` |

AtomS3Uは、機器の通信のアドレスを自分の`10.77.0.2`に書き換えて（NAPT）、USBに流します。パソコンのpasstが、ふつうのプログラムの通信としてネットワークに出します。

- パソコンが中継していない間は、アクセスポイントを下げます。つながるのにネットワークに出られない状態を作らないためです。そのあいだもWi-Fiは動いていて、ESP-NOWに使えます。
- パソコンが読むのが遅れると、AtomS3Uは届いたフレームをRAMにためて待ちます。48個たまるか、RAMの空きが24KBを切ると、新しいフレームを丸ごと捨てます。途中まで送ると境目がずれるためです。
- 同時に通せる接続は128本です。IPv6は通しません。
- TCPのウィンドウスケールに対応していない機器では、送るほうがとても遅くなります（ESP-IDFの既定のままのESP32で13kbpsでした）。passtが、対応を確かめずに倍率をかけた値を返すためです。ESP-IDFなら`CONFIG_LWIP_WND_SCALE=y`にします。

## ほかのプログラムから使う

`run`は、`$XDG_RUNTIME_DIR/nunui-gateway.sock`（無ければ`/tmp/nunui-gateway-<uid>.sock`）で、同じユーザーのプログラムからの接続を待ちます。1行に1つのJSONを送ると、AtomS3Uの答えが同じ形で返ります。`@gw `は付けません。

| 要求 | 答え |
| --- | --- |
| `{"cmd":"status"}` | `run`の状態（`attached`、`relaying`、`voice`、流したフレームの数）。AtomS3Uには送らない |
| `{"cmd":"reload"}` | 設定のファイルの`voice`を読み直す。AtomS3Uには送らない |
| `{"cmd":"subscribe"}` | このあと、AtomS3Uからのできごとがすべて届く。声の状態（`status`の`voice`）が変わったときは`{"event":"voice","state":"off"}`のように届く |
| そのほか | AtomS3Uに送り、答えを返す |

`id`を付けると、答えに同じ値の`re`が付きます。うまくいかなかったときの答えは`{"ok":false,"error":"…"}`です。届いたものを読まずにためるプログラムは、接続を切ります。
