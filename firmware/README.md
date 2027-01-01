# nunui firmware

nunuiの本体基板（[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)のキャリア基板）上で動作するファームウェアです。PicoRuby（R2P2-ESP32、mruby VM）を採用しています。

M5Stamp S3Batに搭載されているモジュールはESP32-S3-PICO-1-N8R8（8MBフラッシュ、8MB Octal PSRAM）で、RubyのヒープはPSRAM上に確保します。

起動すると`app/home/app.rb`が動き、「じゅんびできたよ」と話したあと、頭のタップかウェイクワードを待ちます。

## 構成

| パス | 内容 |
|---|---|
| [`../vendor/`](../vendor/) | サブモジュール`R2P2-ESP32/`と、それに当てるパッチ。`patches/*.patch`をR2P2-ESP32に、`patches/picoruby/*.patch`を内部のPicoRubyに適用して使います（PicoRuby向けのパッチは、起動時のWi-Fi接続をCtrl-Cで打ち切れるようにするもの、ゲートウェイを先に試すもの、`SSLContext`のクライアント鍵を外から設定できるようにするもの、TLSの待ち時間に上限をつけるもの。[Wi-Fiなしで起動する](#wi-fiなしで起動する)、[ゲートウェイにつなぐ](#ゲートウェイにつなぐ)、[mTLSの秘密鍵をDSペリフェラルで保護する](#mtlsの秘密鍵をdsペリフェラルで保護する)、[接続の失敗と待ち時間の上限](#接続の失敗と待ち時間の上限)を参照） |
| `build_config/xtensa-esp-nunui.rb` | R2P2の`build_config`をカスタマイズした設定。変更箇所には`nunui:`のコメントを入れています |
| `sdkconfig.defaults`、`partitions.csv` | M5Stamp S3Bat向け（8MBフラッシュ、Octal PSRAM）の設定です。PicoRubyのlittlefsはアドレス（`0x210000`）が固定されているため、`storage`パーティションはR2P2と同一位置に据え置いています。一方、TFLite Microの組み込みでアプリサイズが2MBを超えたため、アプリパーティションは`storage`の後ろ（`0x310000`、4MB）へ移動しています |
| `main/main.c` | PicoRubyの起動前に、左手の`LINE_R`を切り離し、M5PM1経由で`5V_OUT`を有効化します |
| [`mrbgems/picoruby-pdm-mic/`](mrbgems/picoruby-pdm-mic/) | PDMマイクのRubyバインディング用gem |
| [`mrbgems/picoruby-nunui-wake-word/`](mrbgems/picoruby-nunui-wake-word/) | ウェイクワード検出のgem（`WakeWord`）。ネイティブ実装は`components/nunui/wake_word.cc`です |
| `components/microfrontend/` | TensorFlowの音声特徴量抽出ライブラリ（microfrontend）をそのまま取り込んだもの（Apache-2.0） |
| [`../common/mrbgems/picoruby-nunui-espnow/`](../common/mrbgems/picoruby-nunui-espnow/) | ESP-NOWのgemです（ネイティブ実装は`common/components/nunui-espnow/`）。生成コードが近くの機器とやり取りするときと、リレーボードへ発話データを中継するときに使用します |
| [`mrbgems/picoruby-nunui-wifi-power/`](mrbgems/picoruby-nunui-wifi-power/) | Wi-Fiの省電力モード切り替え（`WiFiPower.awake`）および切断時の自動再接続（`WiFiPower.keep_connected`）を行うgem |
| [`mrbgems/picoruby-nunui-pad/`](mrbgems/picoruby-nunui-pad/)、[`mrbgems/picoruby-nunui-equip/`](mrbgems/picoruby-nunui-equip/) | 手のひらの接点（静電容量タッチ・電圧検出）および左手につなぐペンライトを制御するgem |
| [`mrbgems/picoruby-nunui-ds-key/`](mrbgems/picoruby-nunui-ds-key/) | mTLSのクライアント証明書の秘密鍵をDSペリフェラルに置くgem（`DSKey`） |
| [`mrbgems/picoruby-nunui-wsmask/`](mrbgems/picoruby-nunui-wsmask/) | WebSocketフレームのマスク処理をC言語で高速化するgem（`picoruby-net-websocket`用） |
| [`mrbgems/picoruby-nunui-mma8451q/`](mrbgems/picoruby-nunui-mma8451q/) | 加速度センサーMMA8451Qの設定、タップと落下の検出、加速度の読み取りを行うgem（`MMA8451Q`クラス） |
| `components/nunui/` | 各gemのESP32向けネイティブ実装（I2SによるPDM受信とリングバッファ、ウェイクワード検出など） |
| `app/` | デバイス上で動くRubyコードです。`rake build`時にPC上で`.mrb`へコンパイルし、`storage/`の同じ位置に配置します。`app/home/`は実機の`/home/`（`app/home/app.rb`は起動時にR2P2が実行する`/home/app.mrb`、`bringup/`はirbから`load`する動作確認用スクリプト）、`app/lib/`は実機の`/lib/`です。`/lib`はR2P2の`$LOAD_PATH`に入っているため、`app/lib/nui/board.rb`は`require "nui/board"`で読み込めます |
| `storage/` | littlefsに焼き込むファイル |

## ビルドと書き込み

ESP-IDF v5.5.5の環境を読み込んでから実行します。v5.5.6のリリース前に`release/v5.5`ブランチの先端でビルドしたときは、アプリが起動直後に止まりました。ESP-IDF用のPython環境は、`mise.toml`で固定したPython 3.13で構築します。

```sh
git clone -b v5.5.5 --recursive https://github.com/espressif/esp-idf.git ~/works/esp/esp-idf
PATH=$(mise where python)/bin:$PATH ~/works/esp/esp-idf/install.sh esp32s3   # リポジトリルートで実行
```

```sh
export IDF_PYTHON_ENV_PATH=~/.espressif/python_env/idf5.5_py3.13_env
source ~/works/esp/esp-idf/export.sh

rake setup            # サブモジュールの初期化、パッチ適用、ホスト用PicoRubyのビルド
rake build flash      # build_configやmrbgems/を変更した場合は先に rake clean_picoruby を実行
rake monitor
```

### サブモジュールの更新

R2P2-ESP32のコミットを変えたあと（`git pull`やブランチの切り替えのあと）は、`rake setup`の代わりに`rake update`を実行します。`rake setup`と`rake update`の本体はリポジトリルートの`Rakefile`にあり、リポジトリルートと`firmware/`のどちらで実行しても同じです。

```sh
rake update   # パッチを外す → サブモジュールを更新 → 古いビルドを消す → rake setup
```

`rake setup`はR2P2-ESP32と内側のPicoRubyのファイルに直接パッチを当てるので、そのまま`git submodule update`すると、上流でも同じファイルが変わっているときに`Your local changes ... would be overwritten by checkout`で止まります。`rake setup`は当てたパッチの写しを各サブモジュールのgitディレクトリ（`nunui-patches/`）に残しておき、`rake update`はそれを使って、内側のPicoRuby、外側のR2P2-ESP32の順にパッチを外してから更新します。リポジトリのパッチが変わったり消えたりしていても、当てたときのものを外せます。

- パッチがきれいに外れないとき（同じ場所を手で変えているとき）は、何も消さずに止まります。`git -C <dir> diff`で自分の変更を確かめてから、手で外してください。
- 上流で消えたサブモジュールのディレクトリは、追跡されないファイルとして残ります。`rake update`が一覧を出すので、自分のものでなければ消してください。
- 写しを残すようにする前に`rake setup`したチェックアウトでは、いまのリポジトリのパッチを外そうとします。リポジトリから消えたパッチは外せないので、外したあとも変更が残っているときは、サブモジュールを更新する前に止まります。`git -C <dir> diff`で確かめて手で外し（自分の変更がなければ`git -C <dir> checkout -- .`）、もう一度`rake update`を実行してください。

`sdkconfig.defaults`を変更した場合、`rake build`が古い`sdkconfig`を削除して自動で再生成します。

書き込み先のシリアルポートは環境変数`PORT`で指定します。未指定の場合はLinuxでは`/dev/ttyACM0`、macOSでは見つかった`/dev/cu.usbmodem*`を使用します。macOSでは`rake setup`がホスト用PicoRubyのビルドにHomebrewの`openssl@3`を利用するため、事前に`brew install openssl@3`を実行しておきます。

書き込みに失敗する場合は、PWRボタンを3秒ほど長押ししてダウンロードモードに入れてください。

Wi-Fi設定は`rake wifi_config SSID=... PASSWORD=... UNIQUE_ID=...`で`storage/etc/network/wifi.yml`へ書き出します。`UNIQUE_ID`はデバイスの`irb`で`Machine.unique_id`を実行すると取得できます。パスワードは`UNIQUE_ID`を用いて暗号化されるため、別の個体へ載せ替える際は作り直す必要があります。このファイルはGitの管理対象に含めません。

## 動かし方

1. `storage/etc/nui.json.example`をコピーして`storage/etc/nui.json`を作成し、接続先サーバーのホストとポートを記入します（Gitには含めません）。
2. PC側で`cd ../server && pnpm run dev:lan`を実行して開発サーバーを起動します。
3. `rake build flash`で書き込みます。起動すると会話を待ちます。

会話を始めると、サーバー側で発話の終わりを自動検出して返答します。周囲が騒がしく自動検出が働きにくい場合は、2回目のタップでそこまでの音声を区切って送信し、返答を待つこともできます。

### 音を出さずに動かす（消音）

夜間などに音を出さずに実機で確認したい場合は、`nui.json`に`"mute": true`を追加して書き込みます。

```json
{"host": "192.168.0.10", "port": 8787, "mute": true}
```

- 起動時の「じゅんびできたよ」やWi-Fi未接続の案内を含め、発声とチャイム（`#J`）を自身のATMC071に送らず、`voice: (muted) <かな>`としてシリアルに出力します（`Voice.mute`）。
- 発声を送らない代わりに、おおよその発声時間（1文字90ms、最長10秒、チャイムは1.5秒）が経過してから`>`を受け取ったものとして扱います。会話ループや生成コードの`say`は、消音しない場合と同じ順序で進みます。
- `relay_to`にリレーボードのMACアドレスを指定している場合や、声をゲートウェイに送っている場合は、送り先が言い終わったという返事（下記）を受け取った時点で`>`を受け取ったものとして扱います。ESP-NOWの受信確認（ACK）で行がリレーボードに届かなかったとわかった場合（電源が入っていない、電波が届かないなど）は返事を待たず、おおよその発声時間で先へ進みます（ログに`relay: the relay board did not get it`を1回出力します）。届いたのに返事が来ない場合（パソコンが`voice off`のとき、リレーボードのファームウェアが古いときなど）は、おおよその発声時間に2秒を足した時点で先へ進みます。`"broadcast"`では複数のリレーボードが受信しうるため、返事を待ちません。
- 音量・速度などの設定や`#V`などの問い合わせは音が出ないため、消音中もATMC071に送ります。
- 起動直後に読み込むため、シリアルからの指示ではなく`nui.json`で切り替えます（シリアルの指示を受け付けるのは起動後のタップ待ちからで、それまでに発声するため）。
- 消音は各基板のATMC071にだけ効きます。ぬいを消音にしても、`relay_to`を設定していれば発声とチャイムはリレーボードに送られ、リレーボードは消音していなければ再生します。リレーボードの`nui.json`にも`"mute": true`を設定すると、リレーボードも起動時の案内を含めて再生しません。

### ぬいRPC

ぬいは、会話、生成コードの`listen`、`think`、`ask`、`web_search`、エラー時の修正（`fix`）、`say`の記録（`said`）を、すべてぬいRPC（[docs/rpc.md](../docs/rpc.md)）でサーバーの`/v1/rpc`に送ります。1本のWebSocketを続けて使い回すため、続けて話しかけたときや、生成コードが`listen`をくり返すときに、呼び出しのたびにTLSのハンドシェイクを待ちません。

会話のループ（`app/home/app.rb`）は、`app/lib/nui/channel.rb`の`RpcChannel`を通して呼び出します。サーバーが話の終わりを聞きとった時点で`cancel`が届くので、ぬいはそこで音を送るのをやめます。

タップかウェイクワードで会話を始めるときは、開始の合図音を鳴らしながらサーバーにつなぎ、すぐに`talk`を呼び出して音を送ります（`app.rb`の`talk_live`）。合図音はATMC071が自分で鳴らすので、接続の間ほかのRubyのタスクが止まっても途切れません。新しくつなぐには約1.7秒かかるため、合図音（約0.8秒）が終わってからつなぐと、短い言葉はつながる前に話し終わり、サーバーに届くのがその分遅れます。合図音が鳴っている間のタップは、スピーカーの揺れと区別できないため数えません。

`nui.json`の次の設定を使います。

| 設定 | 既定値 | 内容 |
|---|---|---|
| `rpc_idle` | `60` | 最後の呼び出しからこの秒数だけ何も呼ばなければ、接続を閉じます |
| `skill_bytes` | `100000` | ぬいが持つわざ（mrb）の合計の上限（バイト）。下の「わざを持つ」 |

- 接続は`app/lib/nui/link.rb`（`Link`）が持ちます。必要になったときに開き、5秒以上何も届いていない接続は、使う前に`ping`を送って1.5秒以内に返事があるかを確かめます（`busy`などのエラーが返ったときも新しくつなぎます）。わざができたかを確かめる呼び出しだけは、`ping`の返事を待たずに送ります。Wi-Fiがつなぎ直した後や、サーバーが閉じた後は、新しくつなぎます。
- 返事を受けとる前にソケットのエラーで失敗した呼び出しは、1回だけつなぎ直して送り直します。音を送る呼び出し（会話と`listen`）は、音を送りはじめたあとは送り直しません（いままでどおり「ごめんね」と言うか、`listen`が`nil`を返します）。
- 返事の途中でタップして止めたときは、接続を閉じずに、その呼び出しの残りの返事を捨てます。
- シリアルには、新しくつないだときに`nui: rpc connected in <n>ms`、使い回したときに`nui: rpc reused`を出します。
- Ctrl-Cでシェルに入るときは接続を閉じます。リレーボードは使いません。

### わざを持つ

ぬいRPCでは、ぬいは生成コードが動かすわざを、コンパイルしたmrbで`/home/skills/<コードのID>.mrb`に持ちます（`app/lib/nui/skill_cache.rb`）。わざのソースとバイトコード（mrb）はサーバーのD1に保存し、ぬいはバイトコードだけをキャッシュとして持ちます。

- `talk`と`think`の`params`に、動いているPicoRubyのリビジョン`pr`（`RUBY_DESCRIPTION`の短いハッシュ）を付けます（`skill_bytes`が0のときは付けません）。サーバーは、同じPicoRubyでコンパイルしたmrbを動かせるぬいにだけ、`Skill.run("名前")`を呼ぶコードと、そのコードが動かすわざの一覧`skills`を返します（[docs/rpc.md](../docs/rpc.md)）。
- ぬいは、返事を受けとった時点で、持っていないわざを`code.get`で取りにいきます。返事の言葉を話しているあいだも10msごとに接続を読むので、ふつうは話しおわるまでに届きます。届いていなければ、コードを動かす前に最大5秒待ちます（タップすると、待つのをやめてコードも動かしません）。
- `Skill.run("名前")`（`app/lib/nui/device.rb`）は、その名前のわざのmrbを`load`で動かし、終わるまで待ちます。わざのローカル変数はわざの中だけのもので、わざの中で起きた例外は呼んだコードに伝わります。ぬいが持っていないわざを呼ぶと`NameError`になり、このエラーは`fix`に送りません（コードではなく、わざが届かなかったことが原因のため）。
- LLMが書いたコードがエラーか時間切れで止まると、ぬいは「えらーになったよ、かきなおすね。」（時間切れなら「じかんがかかりすぎたよ、かきなおすね。」）と話しながら、`fix`でコードを書き直してもらいます。書き直すのは1回だけで、それも失敗したときや、コードが返ってこなかったときは、うまく動かせなかったことを伝えます。わざの中で止まったときは`fix`に送らず、わざが止まったことだけを伝えます。`fix`に渡せるのはわざを呼ぶコードだけで、LLMにはわざの中身が見えず、代わりのコードを書いてしまうためです。
- `Skill.run("名前", count: 3)`で渡した引数を、わざは`Skill.args[:count]`で読みます。渡していなければ`nil`です。引数は、わざを動かしているタスク（`Task`）に持たせます。わざの中からほかのわざを動かしても、戻れば外側のわざの引数を読めます。2つのタスクが同時にわざを動かしても、引数は混ざりません。わざの中で`Task.new`したタスクは、そのわざの引数を引きつぎます。
- わざの合計が`skill_bytes`を超えると、最後に動かしたのが古いものから消します。`index.json`に名前とバージョン（コードのID）、大きさ、最後に動かした順を記録します。PicoRubyが変わると、持っているわざをすべて消します。

### わざづくりの提案を承諾する

ぬいRPCでは、`talk`と`think`の`params`にデバイスAPIの番号`api`（`8`、`RpcChannel::API`）を付けます。`2`はわざを持てること、`3`はそれに加えて`Skill.accept_proposal`を持つこと、`4`はさらに`listen`の`other: true`を使えること、`5`はさらに`web_search`を持つこと、`6`はさらに`Skill.delete`を持つこと、`7`はさらに`ToneListener.current`と`elapsed_ms`を持つこと、`8`はさらにわざに引数を渡せることを表します。いまのサーバーは、この番号を使いません（[docs/rpc.md](../docs/rpc.md)）。

- サーバーが返事で新しいわざをつくると提案するときは、つくってよいか聞くコードをサーバーが書きます。そのコードは、相手が「いいよ」と答えたら`Skill.accept_proposal("<提案のID>")`（`app/lib/nui/device.rb`）を呼びます。
- `Skill.accept_proposal`は、会話のループにぬいRPCの`skill.accept_proposal`を呼ばせ、サーバーがつくりはじめたら`true`、つくれないときは`false`を返します。10秒（`ACCEPT_TIMEOUT_MS`）待っても返事がないときや接続が切れたときは、つくりはじめたかわからないので`nil`を返します。このときは、会話のループがつなぎ直して`skill.check_proposal`で確かめ、返ってきたセリフを話します。
- サーバーがつくりはじめたら、会話のループが4秒おきに`skill.coding_job_news`を呼び、できた（またはできなかった）と返ってきたら、話しかけられなくてもそのセリフを話します（`app/lib/nui/skill_coding_job_watch.rb`）。つくるのにわからないことがあれば、質問するコードが返ってくるので、それを動かして聞き、答えを`Skill.answer_question`でサーバーに渡します。返事を待つ間も会話のループは止めません。呼んだらすぐに戻り、返事は接続を読んだときに受け取ります。会話の途中で届いた返事はとっておき、会話が終わってから話します。5秒間何も届かなければ接続を閉じます。会話のループが待つのは、接続が閉じていて新しくつなぐときだけです。サーバーにつながらないときにつなぎ直しを待ってばかりにならないように、失敗したあとは30秒おいてから呼びます。コードが動いている間は、終わるまで待ちます。終わっていないコーディングジョブがなくなるか、30分たったら、確かめるのをやめます。つくっている途中で再起動しても伝えられるように、起動したときにも確かめはじめます。コーディングジョブがなければ、1回でやめます。ここで伝えられなかった分は、次の返事で伝わります。
- `Skill.delete("<名前>")`は、会話のループにぬいRPCの`skill.delete`を呼ばせ、サーバーがわざを消したら`true`、消せないときやサーバーにつながらないときは`false`を返します。わざを消してよいか聞くコードが、相手が「いいよ」と答えたあとに呼びます。
- `Skill.accept_proposal`、`Skill.answer_question`、`Skill.delete`はサーバーが書くコードだけが使うので、LLM向けのデバイスAPIの仕様書（`server/src/prompts/device-api.md`）には書きません。ホスト用スタブ（`tools/stub/device.rb`）には、呼び出しを記録して`false`を返すものがあります。
- `web_search`は、サーバーがネットを検索した結果を返します（ぬいRPCの`web_search`）。10〜55秒かかるので、待つ間は会話の返事と同じように、3.5秒たったら「しらべちゅう。」などと話し、60秒（`WEB_SEARCH_TIMEOUT_MS`）まで待ちます。頭をたたくと検索を待つのをやめ、コードも止めて話を聞きます。1つのコードで10回（`MAX_WEB_SEARCHES`）までで、それより多い分はサーバーに聞かずに`nil`を返します。検索のたびに費用がかかるためです。
- `listen(choices, other: true)`は、選択肢のどれでもない返事なら、文字起こし結果を返します（`other`がなければ`nil`）。何も聞こえなければ、どちらも`nil`です。つくってよいか聞いた答えが言い直し（「算数じゃなくて、三択」）だったときに、サーバーが書くコードがそれを`think`で渡すために使います。ぬいRPCの`hear`は、選択肢があるときも文字起こし結果を返すので、`hear`の形は変わりません。サーバーが書くコードのためのものなので、`device-api.md`には書かず、LLMには使わせません。

## ゲートウェイにつなぐ

テザリングの代わりに、パソコンのUSBにつないだAtomS3U（[gateway/](../gateway/README.md)）を通してネットワークに出られます。`nui.json`に、パソコンの`nunui-gateway setup`が出した行を追加します。

```json
"gateway_key": "<64桁の16進>"
```

- 起動時に、ゲートウェイがESP-NOWで送るお知らせを最長で約3秒探し、同じ鍵のものがあればそのアクセスポイントに、なければ`wifi.yml`のアクセスポイントに接続します。SSIDとパスワードは、お知らせと鍵から決まるので、設定しません。
- ゲートウェイを見つけたのに接続できなかったときは（10秒で時間切れ）、その接続を取り消し、次の1回は`wifi.yml`のアクセスポイントを試します。どちらにもつながらなければ、これを繰り返します（`retry_if_failed: false`では、`wifi.yml`のアクセスポイントを1回試して終わります）。
- `wifi.yml`は、ゲートウェイだけを使うときも必要です。国コードや再試行の設定をここから読むためです。
- つなぐ先を選ぶのは起動時だけです。動作中に切れたときは、同じアクセスポイントに再接続します。テザリングとゲートウェイを切り替えるには、ぬいを再起動します。
- ゲートウェイにつながって起動したときは、「じゅんび/できたよ」の代わりに「げーとうぇいに/つながったよ」と発声します。
- 接続中は、生成コードから`ESPNow.gateway`でパソコンに短いメッセージを送れます。
- パソコンに発声プログラムが設定してあれば（[gateway/README.md](../gateway/README.md#ぬいの声を鳴らす)）、ぬいが話す内容をゲートウェイにも送り、パソコンからも鳴らします。`relay_to`があるときは、リレーボードにだけ送ります。
  - ぬいの側の設定は要りません。鍵は`gateway_key`から作ります。送ると、シリアルに`relay: to the gateway …`と出ます。
  - 受け取れるかどうかは、起動時に聞いたお知らせで決めます。パソコンに発声プログラムをはじめて設定したときは、ぬいを1回再起動します。そのあとのオンとオフは、パソコンの`nunui-gateway voice on`と`voice off`だけで切り替わります。
  - パソコンからだけ鳴らすには、ぬいを[消音](#音を出さずに動かす消音)にします。
  - 送るときは、受信のために無線が起きたままになります（リレーボードに送るときと同じ）。
- `gateway_key`がなければ、ゲートウェイを探さず、起動の速さも変わりません。

探す処理は`app/lib/nui/wifi_gateway.rb`にあり、R2P2の`/bin/wifi_connect`が接続を試すたびに呼びます（`vendor/patches/picoruby/0002-connect-to-gateway.patch`）。

## Wi-Fiなしで起動する

起動時、R2P2は`wifi.yml`の設定でアクセスポイントへの接続を試み、`retry_if_failed: true`（`rake wifi_config`の既定）では接続できるまで約11秒ごとに再試行を続けます。この間は`app.rb`が始まらないため、テザリングを切っているとシェルにも入れません。

この再試行中にシリアルコンソールでCtrl-Cを押すと、次の試行の前（最大で約10秒後）に接続を打ち切り、`Interrupted. Continuing without WiFi.`と出力して先へ進みます（`vendor/patches/picoruby/0001-skip-wifi-on-ctrl-c.patch`）。ぬいはWi-Fiがないため「わいふぁいに/つながっていません」と発声してシェルを起動し、irb、`/home/selftest.mrb`の実行、`Task`やgemの動作確認ができます。`wifi.yml`を書き換える必要はありません。Ctrl-Cを押さなければ、これまでどおり接続できるまで待ちます。

- テザリングが後から使えるようになるのを待って会話を始める、という本番の使い方を変えないよう、一定時間で自動的に打ち切る方式は採りませんでした。
- `tools/selftest.sh`は、起動時の再試行（`Retrying...`）を見るとCtrl-Cを送り、シェルで自己診断を実行します。この場合`wifi`と`server`は`FAIL`になります。
- `rake setup`でパッチを当ててから`rake build`します。すでにセットアップ済みの環境では、`rake setup`を再実行し、`rake clean_picoruby`してからビルドします。

## mTLSの秘密鍵をDSペリフェラルで保護する

mTLSのクライアント証明書の秘密鍵を`/etc/client.key`としてファイルに置くと、USB経由のシェル、`esptool`によるフラッシュの読み出し、デバイス上で動くコードのいずれからも読み出せます。ESP32-S3のDS（Digital Signature）ペリフェラルを使うと、秘密鍵を読み出せない形で持たせられます。

- 秘密鍵は、eFuseに書き込んだHMAC鍵から導出される鍵で暗号化した形（`/etc/client.ds`）でのみ存在します。復号と署名はDSペリフェラルの内部で行われます。eFuseのHMAC鍵は読み出し禁止で書き込むため、ファームウェアからも読めません。
- `client.ds`は、そのHMAC鍵を書き込んだ個体でしか使えません。ファイルを読み出されても、ほかの機器では署名できません。
- 防げるのは鍵の持ち出しと複製です。デバイスが手元にある間は、そのデバイスに署名させることはできます。紛失・盗難の際は、Cloudflareで証明書を失効させます（[server/README.md](../server/README.md#2-wafルールを作成する)）。
- DSペリフェラルが扱えるのはRSAのみです（ESP32-S3は4096ビットまで）。

### 鍵の作成

ESP-IDFの環境を読み込み、デバイスをUSBで接続した状態で実行します。

```sh
../tools/make-ds-key.py --port /dev/ttyACM0 --name nunui-1   # 既定はRSA 2048、BLOCK_KEY0
```

ESP32をほかにもつないでいる場合は、書き込む相手を取り違えないよう、Linuxでは`--port`に`/dev/serial/by-id/`のパス（名前にMACアドレスが入っています）を渡します。

このスクリプトは次のことを行います。

1. デバイスのeFuseを読み、指定した鍵ブロックが未使用であることを確かめます。読めない場合や使用済みの場合は、何も作らずに終了します。
2. RSA秘密鍵とCSRを作ります。秘密鍵はメモリ上にのみ存在し、ファイルには書き出しません。
3. 秘密鍵をDSペリフェラル用に暗号化し、`storage/etc/client.ds`と`storage/etc/client.csr`を書き出します。作ったデータは、書き出す前にPC上で復号と署名検証を行って確かめます。既存のファイルは上書きしません。
4. ランダムなHMAC鍵を作り、`espefuse`でeFuseの鍵ブロックに書き込みます（用途は`HMAC_DOWN_DIGITAL_SIGNATURE`）。**この書き込みは元に戻せません。** `espefuse`が書き込み前に確認を求めます。
5. 鍵ブロックの用途を読み直して、書き込まれたかを確かめます。`espefuse`の確認で書き込みをやめた場合は、3で書き出したファイルを削除します。`espefuse`がエラーで終了し、書き込まれたと確認できなかった場合は、ファイルを残して終了します。`espefuse.py --port <ポート> summary`で鍵ブロックの用途を確認し、`HMAC_DOWN_DIGITAL_SIGNATURE`になっていればそのファイルを使い、`USER`のままであればファイルを削除してやり直します。

鍵長は`--bits`で2048、3072、4096から選べます（既定は2048）。DSペリフェラルでの署名は、TLSの接続を新しく張るたびに1回行われ、鍵が長いほど時間がかかります。M5Stamp S3Batでの実測は次のとおりです。

| 鍵 | 署名1回 | ハンドシェイク（P-256の鍵ファイルを使う接続との差） |
| --- | --- | --- |
| RSA 2048 | 220ms | 約0.2秒長い |
| RSA 3072 | 731ms | 約0.7〜0.9秒長い |

既定を2048にしているのは、署名が短いことに加えて、Cloudflareが発行するクライアント証明書の発行元の署名がRSA 2048で（2026年12月に発行した証明書で確認）、ぬいの鍵だけを長くしても全体の強さが変わらないためです。

鍵を作り直すたびに鍵ブロックを1つ消費するため、2048以外を選ぶときは、その鍵長のCSRで証明書を発行できることを、先に使い捨ての鍵で確かめておきます（例: `openssl req -new -newkey rsa:3072 -nodes -keyout /dev/null -subj "/CN=test"`の出力で発行を試す）。

eFuseの鍵ブロックは6つ（`BLOCK_KEY0`〜`BLOCK_KEY5`）あり、1つの鍵につき1つ使います。空きは`espefuse.py --port <ポート> summary`の`KEY_PURPOSE_0`〜`5`で確認できます（`USER`が未使用）。

続けて、`client.csr`からクライアント証明書を発行して`storage/etc/client.crt`に保存し、`storage/etc/nui.json`で鍵ファイルの代わりにDSの鍵を指定します（設定例は`storage/etc/nui.production.ds.json.example`）。書き込む前の確認から、発行、発行後の確認、作り直しまでの手順は、[docs/client-certificate.md](../docs/client-certificate.md)にまとめています。

```json
"cert_file": "/etc/client.crt",
"ds_key_file": "/etc/client.ds",
"ds_key_block": 0
```

- 秘密鍵はどこにも残らないため、証明書の期限が切れたときは、保存しておいた`client.csr`をそのまま使って証明書を発行し直します。`client.csr`を失った場合や、基板を交換した場合は、鍵を作り直します（別の鍵ブロックを使います）。
- 起動時に`TLS.context`がDSペリフェラルで1回署名し、`client.ds`とeFuseの鍵が合っているかを確かめます。合っていなければ、接続を待たずに`DSKey.sign_ms`の例外で止まります。
- DSペリフェラルでの署名は、TLS 1.2の署名方式（PKCS#1 v1.5）で行います。`sdkconfig.defaults`ではTLS 1.3を有効にしていません。
- 動作確認には`tls_check`を使います。DSペリフェラルでの署名時間（`ds sign`）、ハンドシェイク全体の時間、TLSのバージョン（`TLSv1.2`）を出力します。既定の`/healthz`はクライアント証明書がなくても応答するため、証明書が受理されることは、証明書が必要なパスを指定して確かめます。`/v1/rpc`の場合、受理されれば`426`、受理されなければ`403`が返ります。

```ruby
require "nui/tls_check"; tls_check("nunui-talk.example.com", "/v1/rpc")
```

### 実装

`app/lib/nui/tls.rb`が`ds_key_file`を読み、[`DSKey.set`](mrbgems/picoruby-nunui-ds-key/)で`SSLContext`のクライアント鍵に設定します。ESP32向けの実装（`components/nunui/ds_key.c`）は、ESP-IDFの`esp_ds_rsa_sign`をmbedTLSの外部RSA鍵として登録します。PicoRubyの`SSLContext`は鍵をPEMでしか受け取れないため、鍵を外から設定する関数を`../vendor/patches/picoruby/0003-socket-esp32-client-key-hook.patch`で追加しています。

## Wi-Fi切断時の自動再接続

アクセスポイントとの接続が切れても、電源を入れ直さずに自動で再接続します（`WiFiPower.keep_connected`）。

- 再接続処理はESP-IDFのイベントタスク上で実行し、Ruby側では`WiFiPower.lost?`と`WiFiPower.reconnects`を参照するだけにとどめています（`Nui#tend_wifi`）。
- IPアドレスが15秒間取得できない場合や、取得後にアドレスを失った場合（`LOST_IP`）も、一度切断して再接続を試みます。
- 切断中に頭をたたくと「わいふぁいに/つながっていないよ」と発声し、再接続が完了すると「わいふぁいに/つながったよ」（ゲートウェイにつながったときは「げーとうぇいに/つながったよ」）と知らせます。

## ウェイクワード

頭をたたく代わりに、ウェイクワードを呼びかけて会話を開始できます。`nui.json`にmicroWakeWordモデルのマニフェストパスを指定して有効化します。

```json
"wake_word": "/etc/wake_word/nunui_kiite.json",
"wake_vad": "/etc/wake_word/vad.json"
```

- モデルはマイク読み取りタスク（C実装、コア1）内で30msごとに推論されます。Ruby側は`WakeWord.heard?`で検出フラグを確認するだけです（`app/lib/nui/wake.rb`）。
- ウェイクワードを検出したときまでの1秒の音をPSRAMに残し（`components/nunui/wake_audio.c`）、`talk`の音の初めに入れて送ります（`app.rb`の`send_wake_word`）。短い言葉だけでは、だれの声かをサーバーが見分けにくいためです（[server/README.mdの「声の登録」](../server/README.md#声の登録)）。
- 自身の声や応答中のフレーズに誤反応して次の会話が始まるのを防ぐため、nunuiが発話している間およびサーバーと通信している間は検出を一時停止します。
- `wake_vad`（音声区間検出モデル）を併用すると、直前に人の声を検出していたときだけウェイクワードの検出として扱うため、音楽や環境音による誤検出を減らせます（ウェイクワードのモデルの推論は常に動いています）。
- `wake_word`が未設定の場合やモデルの読み込みに失敗した場合は、従来どおりタップ操作のみで動作します。
- 「ぬぬい、きいて」のモデル（`storage/etc/wake_word/nunui_kiite.tflite`、`nunui_kiite.json`、しきい値0.99）を同梱しています。公開可能なデータのみで学習したもので、ライセンスはCC BY-NC 4.0です。学習データの出典は`storage/etc/wake_word/nunui_kiite.LICENSE.md`、作り方と評価は[tools/wake-word/README.md](../tools/wake-word/README.md)にあります（学習に用いた音声はリポジトリに含めません）。
- ほかのモデルを使う場合は、`storage/etc/wake_word/`に配置してからビルド・書き込みを行います（同梱のもの以外はGitの管理対象外です）。
- 音声区間検出モデルには、ESPHomeが公開している[esphome/micro-wake-word-models](https://github.com/esphome/micro-wake-word-models)の`models/v2/vad.json`と`vad.tflite`（Apache-2.0）を使用します。同じリポジトリにある英語の「Okay Nabu」（`okay_nabu.*`）を使えば手軽に動作検証もできます。
- 同梱のモデルの2026-12-23の実機評価（しきい値0.99、VAD有効、1人の声）では、「ぬぬい、きいて」を20回中20回検出し、誤反応は「ねえねえ、きいて」で10回中1回、「おねがい、きいて」で10回中2回でした。誤反応の確率も正しい検出と同じくらい高いため、しきい値では減らせません。
- 実機での動作確認には`load "/home/bringup/wake.mrb"`を用います。1秒ごとに最大確率・推論回数・処理時間を出力し、検出時にチャイムを鳴らします。対象モデルは`app/home/bringup/wake.rb`の先頭で切り替えられます。

## 自己診断（selftest）

基板・配線・ファームウェアの変更後に、各部品が動作しているかを同じ手順で確認できます（`app/lib/nui/self_test.rb`）。項目ごとに`PASS`、`FAIL`、`SKIP`のいずれかを1行ずつ出力し、最後に件数を出力します。

```
selftest: begin
selftest: PASS integer 8 cases
selftest: PASS i2c.pm1 id=0x50,0x20 vbat=4012mV usb=5034mV
selftest: FAIL mic.voice quiet=35 voice=40 (voice min=-120 max=118 mean=0 dev=40) (want 2x)
...
selftest: done pass=14 fail=1 skip=0 in 6789ms
```

ぬいがタップを待っている間にシリアルコンソールで`selftest`と入力すると、会話ループが使用中のマイク・加速度センサー・ウェイクワード・TLSの設定をそのまま使って実行し、終了後もそれらを止めません。実行中（数秒から十数秒）はタップや手のひらの接点、ペンライトの処理が止まります。自己診断そのものが例外で中断した場合は、`selftest: done error <メッセージ>`を出力します。

PCからは`tools/selftest.sh`で実行します（`rake monitor`は先に終了しておきます）。終了コードは、`FAIL`がなければ（各項目が`PASS`か`SKIP`）0、`FAIL`があるか`done error`で中断した場合は1、シリアルポートを開けない・途中で切断された・`TIMEOUT`秒（既定60秒）以内に結果が得られない場合は2です。`selftest`の送信は1回だけで、ぬいが話している間は、話し終えてタップ待ちに戻ってから実行されます。シェルが起動している場合（逆さまで起動したときや、[Wi-Fiなしで起動](#wi-fiなしで起動する)したときなど）は、irbで`load "/home/selftest.mrb"`を実行するか、シェルで`/home/selftest.mrb`を実行します。`tools/selftest.sh`はシェルでも自己診断を実行します。この場合はマイクと加速度センサーを自前で初期化し、終了時にマイクを停止します。

| 項目 | 内容 | `FAIL`の条件 |
|---|---|---|
| `integer` | 2^30、2^31、2^32−1、−2^31、32bitのビット演算、`pack`／`unpack`の結果（VMの整数の扱い） | 期待値と文字列表現が異なる |
| `config` | `/etc/nui.json`の読み込みと`/etc/network/wifi.yml`の有無 | `nui.json`がないかJSONとして読めない、`wifi.yml`がない |
| `storage` | littlefs（`/`）の空きと全体のバイト数（ブロック数×4096） | なし（測るだけ） |
| `i2c.pm1` | M5PM1（I2C0、0x6E）のIDとVBAT・USBの電圧 | IDが`0x50,0x20`でない |
| `i2c.imu` | MMA8451QのWHO_AM_I | `0x1a`でない |
| `imu.gravity` | 加速度の大きさ | 700〜1300mgの範囲外（静止させて実行します） |
| `atmc.version` | ATMC071の`#V`への応答 | 応答がないか空 |
| `atmc.error` | 未定義コマンド`#Q`への応答 | `E251`が返らない（ATMC071が受信内容を解釈してエラーを返せることの確認） |
| `mic.start`、`mic.quiet` | マイクの開始（自前で開始した場合は1秒待って安定させる）と、無音時のサンプル（500ms） | すべてのサンプルが同じ値（DATAの固着など）か、2秒以内に500ms分のサンプルが届かない |
| `wake.model` | `nui.json`の`wake_word`のモデルの推論回数と処理時間（1秒間） | 推論が16回未満か、最大処理時間が30ms以上 |
| `atmc.speak` | 長音を発声させ、`>`が返るまでの時間 | マイクがある場合は、発声開始200ms後から500ms録音し終えた時点ですでに`>`が返っている（録音したサンプルの集計はこの確認の後に行います。実機では500ms分の集計に約1.7秒かかり、長音の発声（約1.8秒）より長いため）。マイクがない場合は500ms未満で`>`が返る（どちらも発声していないと判断） |
| `mic.voice` | 発声中にマイクが拾った音の大きさ（スピーカーからマイクへの回り込み） | 平均偏差が無音時の2倍未満 |
| `wifi` | Wi-Fiの接続状態 | 切断中 |
| `gateway` | ゲートウェイを通してつながっているときに、ESP-NOWのメッセージがゲートウェイに届くか | 届かない |
| `server` | `nui.json`の`host`への`GET /healthz` | 応答がない、200以外、または応答までに10秒以上かかった（すぐ切られた接続は1回だけつなぎ直します。[接続の失敗と待ち時間の上限](#接続の失敗と待ち時間の上限)を参照） |
| `rpc` | サーバーの`/v1/rpc`へつなぎ、同じ接続で`ping`を2回呼んだ時間（1回めはTLSの接続を含む） | 接続できない、10秒以内に返事がない、または2回めの`ping`で接続を開き直した（使い回せていない） |
| `heap` | GC後のRubyヒープの空き | 64KB未満 |

- 最後に結果を声で知らせます（すべて通れば「じこしんだん、ぜんぶおっけー」、`FAIL`があれば「じこしんだん、だめなところがあったよ」）。PCを接続していなくても結果がわかります。
- `nui.json`に`"mute": true`がある場合は、ぬい本体のスピーカーで長音を発声しないため、`atmc.speak`と`mic.voice`を`SKIP`にします（`SKIP`の詳細は`muted ("mute" in /etc/nui.json)`）。結果の読み上げはシリアルへの出力のみで、リレーボードがあればリレーボードで読み上げます。
- 次の場合は該当項目が`SKIP`になります。`nui.json`に`wake_word`がない（`wake.model`）、`host`がない（`server`、`rpc`）、`gateway_key`がないか、`wifi.yml`のアクセスポイントにつながっている（`gateway`）、littlefsのボリュームが見つからない（`storage`）、マイクを開始できない（`mic.quiet`、`wake.model`、`mic.voice`）、`atmc.speak`で聞き取れなかった（`mic.voice`）、加速度センサーを初期化できない（`imu.gravity`）、ヒープの統計が取れない（`heap`）。
- タップ待ちから実行した場合、`relay_to`を設定していれば発声はリレーボードからも再生されます。発声中はウェイクワードの検出を一時停止します。
- しきい値（`mic.voice`の2倍、`atmc.speak`の500msなど）は`SelfTest`の定数で定義しています。実機で測定した値に合わせて調整します。

## 音の聞き分け（ToneListener）

生成コードの`ToneListener`は、マイクの音から決まった周波数の信号音（`freqs:`）か、単音の高さ（`notes:`、MIDIの番号）を聞き分け、同じ値が続いた区間を`[value, ms]`のできごととして返します。できごとは区間が終わってから届くため、いま続いている区間（長くのばした音か、無音か）は`ToneListener.current`で見ます。

- 計算はCで行います。マイク読み取りタスクはサンプルをStreamBuffer（PSRAM、48kHzで250ms分）に渡すだけで待たず、コア1の優先度の低いタスク（`components/nunui/tone_listener.c`）が窓ごとに推定します。Rubyはコア0で動くため、聞いている間も会話ループは遅れません。
- ESP-IDFに依存しない推定とできごとの組み立て（`components/nunui/tone_core.c`）は、ホストで`rake test:c`により合成音で確かめます。
- 周波数はGoertzelで、指定された周波数と、その両外側の雑音の基準だけを計算します。窓の長さは近い2つの周波数を分けられ、いちばん低い周波数の下の雑音の基準が50Hzより上に収まる長さ（8〜64ms）です。いちばん強い周波数が雑音の8倍、同じ組の2番目の4倍以上で、かつ2倍音のほうが強くない（2倍音が基音より強いことの多い声を除くため。スマホの小さなスピーカーのひずみで出る2倍音は、基音より弱い）ときだけ、その番号にします。2倍音が見張る周波数のどれかと重なるときは、この2倍音の判定をしません（別の信号音を声の倍音として除かないため）。
- 音の高さはYIN（窓1024サンプル、16msずつ）です。`tone_core.c`、`mic_filter.c`、`mic_decimator.c`は、プロジェクトの設定によらず`-O2`でビルドします。差分関数は、窓の新しいほうの、いちばん長い周期の2倍（256サンプル以上）だけで計算します。窓全体で計算すると、実機で1窓に14〜15msかかり、16msに間に合わなくなりかけたためです。高い音は周期がサンプルの間に落ち、2〜3周期目で見つかることがあるため、16サンプル以下の周期は短い周期も確かめます。また、そうした短い周期は、2、4、8…周期先の谷で測りなおして、サンプルの間の誤差を小さくします（16kHzでは、C8近くの音は1周期が4サンプルほどしかないため）。基音が2倍音よりずっと弱い音（スマホのスピーカーで鳴らした低めの音や、消えかけの音）は、半分の周期を先に見つけて1オクターブ上に読めてしまうため、周期の奇数倍の谷が偶数倍の谷よりはっきり浅いときは、2倍の周期にします（見つけた周期が16サンプルより長いときだけ。短い周期では谷の深さの補間が粗く、音程の合った純音を1オクターブ下に読むため）。同じ音を続けて弾いたときは、音の大きさの立ち上がり（16msで6dB以上）で区切ります（前後とも`min_ms`以上続き、窓が立ち上がりのあとだけになっても同じ音に読めるときだけ。窓には直前の音が残るため、大きい別の音への立ち上がりも、数窓は直前の音に読めるため）。周期は範囲によらずMIDI 108まで探し、範囲の外の音は最後に除きます（範囲より高い音を、2周期目の谷で範囲の中の低い音に読まないため）。音が始まるには、窓のRMS（16ビットのサンプル）が150以上いります。いちど聞こえた音は、同じ音に読めるあいだ50まで聞き続けます（スマホの鍵盤アプリのピアノの音は、指を離す前に小さくなり、実機でソが0.6〜0.7秒で切れたため）。
- マイクはふだん16kHzで読みます。`freqs:`に7000Hzより高い周波数（20000Hzまで）があるときは、聞いている間だけ48kHzで読みます（音響ペンライトの約19kHzの信号など）。
  - 切りかえはマイク読み取りタスクが行い、そのとき約50ms、録音が途切れます。`stop`するか生成コードが終わると、16kHzにもどります。
  - 48kHzの間も、ウェイクワードと会話には、ローパスフィルター（`components/nunui/mic_decimator.c`）を通して3分の1に間引いた16kHzの音を渡します。そのまま間引くと、19kHzの音が3kHzに折り返して声に混ざるためです。
  - 見張る側には、DCオフセットだけを除き、`Board::MIC_GAIN`をかけない音を渡します。大きな音楽といっしょに鳴る信号音が、増幅で歪まないようにするためです。
  - 7000Hzより高い周波数は、ほかの周波数の3分の1の大きさから聞きます。実機では、30cm離れた小さなスピーカーの19kHzの音が、雑音より約30dB大きくても、ほかの周波数と同じ下限ではときどき途切れたためです。
  - PDMクロックは、16kHzでは128倍（2.048MHz）、48kHzでは64倍（3.072MHz）です。どちらもマイク（MSM261DDB020）の1.1〜4.8MHzに収まります。
- 実機での確認には`load "/home/bringup/tone.mrb"`を用います（音の高さ30秒、電話のプッシュ音30秒。1窓の最長の計算時間と、欠けたサンプル数も出します）。48kHzの確認には`load "/home/bringup/mic48k.mrb"`を用います（18.5〜19.5kHzの音を30秒聞き、16kHzと48kHzで同じ大きさに録れるかも比べます）。

## 近くの機器とのやり取り（ESPNow）

生成コードの`ESPNow`は、近くのぬいやESP32の機器と、ESP-NOWで短いメッセージをやり取りします。メソッドは[gemのREADME](../common/mrbgems/picoruby-nunui-espnow/README.md)、相手の機器の作り方は[docs/espnow.md](../docs/espnow.md)を参照してください。

- コードが最初に`ESPNow`を使ったときに開始し、コードの終了時に`Runner`が`ESPNow.close`で終えます。ESP-NOWが動いている間は、受信のために無線が起きたままになるため（ESP-IDFの既定の動作）、使わないコードでは開始しません。
- リレーボードやゲートウェイへの声の中継とは、受信箱が分かれています。コードはリレーボードの登録を変更できず、`nunui-`で始まるメッセージも受け取りません。
- ESP-NOWのPMKはすべての機器で同じ公開の値で、鍵（`key:`、`relay_key`）はLMKとHMACにだけ使います。
- 実機での確認には`load "/home/bringup/espnow.mrb"`を用います（60秒。もう1台の機器が必要です）。

## 生成コードから利用できるAPI

サーバーから返されたコードは、`app/lib/nui/runner.rb`がSandbox上で会話ループと並行して実行します。利用可能なAPIは`app/lib/nui/device.rb`に定義されており、LLM向けの仕様書（`server/src/prompts/device-api.md`）およびホスト用スタブ（`tools/stub/device.rb`）と内容を同期させておく必要があります。

- `say(kana)`、`listen(choices = nil, seconds: 8)`、`Chime.ring`は、音声合成LSIのUARTやマイク、サーバー接続を管理する会話ループ側で処理する必要があるため、コード実行タスクから`DeviceRequest`経由でリクエストを送り、会話ループ（`Nui#serve_request`）が代行します。
- `listen`は開始チャイムを鳴らしたあと、ぬいRPCの`hear`で音声を送信します。選択肢を指定した場合は該当する選択肢または`nil`を、指定しない場合は文字起こし結果を返します。
- `listen`の録音中に頭をたたくと、その時点までの音声で区切って認識結果を返します。
- 会話ループがリクエストを処理している時間は、生成コードの実行制限時間（`seconds`の1.5倍＋10秒）にはカウントしません。

マイク入力の音声を確認したい場合は、USBでつないで`tools/wake-word/record/record.py`で録音します（[tools/wake-word/README.md](../tools/wake-word/README.md#録音するrecord)）。

### 人の声を録音する（record-voice）

話者推定や聞き取りの比較のために、決まった文を読む人の声を集めたい場合は、`tools/record-voice.rb`を使います（Ruby 3.1以降。gemは不要）。ファームウェアは書き換えず、録音用のプログラムを`/home/record_voice.rb`に送って実行します。

```sh
tools/record-voice.rb                                     # ポートは自動で探す。基板が2つ以上あれば選ぶ
PORT=/dev/ttyACM0 tools/record-voice.rb --seconds 4 --places 30cm,2m --phrases words.txt
```

- 話す人のよび名を入力すると、読む文を1つずつ画面に表示し、文ごとのWAV（16 kHz、16bit、モノラル）と全体のWAVを保存します。
- 短い文（1つ5秒。`--seconds`で変更）のあとに、つなげて読む長い文章（1つ20秒）を表示します。1文ずつの読み上げは、ふだん話しかける声と違うためです。`--phrases`を指定すると、ファイルの文だけを読みます。
- 子どもも読めるように、読む文と録音中の案内はかなで書き、言葉の間を空けています。`--phrases`のファイルの文は、書いたとおりに表示します。
- 保存先は`~/nunui-voices/`です。人の声なので、リポジトリには入れません。
- 録音用のプログラムはソースのまま送り、ぬいがコンパイルします。PicoRubyを更新しても作り直す必要はありません。
- 終了するとぬいを再起動し、ふだんの動作に戻します。

## 正規表現と文字列のメソッド

`picoruby-regexp`を入れているので、`Regexp`、`MatchData`、`String#match`、`scan`、`=~`、`$~`などを使えます。文字列はUTF-8の文字単位で扱います。使える構文とCRubyとの違いは、`vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-regexp/README.md`にあります。

このgemは、mruby本体の`String`のメソッドの一部を置きかえます。正規表現を渡さないときも、次の点がmruby本体と変わります。

- 置換文字列の`` \` ``と`\'`は展開されません（`\0`、`\&`、`\1`〜`\9`は展開されます）。
- `gsub`に置換文字列もブロックも渡さないと、Enumeratorを返さず`ArgumentError`になります。
- UTF-8として正しくないバイト列に`sub`や`gsub`を使うと、不正なバイトの近くの文字を見落とすことがあります。バイナリデータには使いません。
- `[]`、`slice`、`index`、`split`は、正規表現でない引数を元のメソッドに渡すぶん、1回の呼び出しが少し遅くなります。

後方参照（`\1`など）を含む正規表現だけは、照合に長い時間がかかることがあり、その間はほかのタスクも止まります。`build_config/xtensa-esp-nunui.rb`の`REGEX_BT_MAX_STEPS`と`REGEX_BT_MAX_STACK`で上限を決めてあり、超えると`RegexpError`になります。

`rake test`はCRuby上で動くため、これらの違いを検出できません。

## リレーボード（声の中継）

展示などで、ぬいが話す内容を別の基板（リレーボード）のATMC071からも同時に発声させられます。リレーボード側には大型スピーカーやライン出力を接続できます。

ぬいは`Voice`がATMC071へ送るコマンド行（かな文字列、`#J`、`#S`、`#F`）および停止コマンド`$`を、そのままESP-NOWでリレーボードへ送信します（`app/lib/nui/voice_relay.rb`）。リレーボードは受信した行を自身のATMC071へ書き出します（`app/lib/nui/relay_board.rb`）。音量設定（`#G`）は中継せず、リレーボード側独自の`volume`を使用します。サーバーを経由しないため遅延は数ミリ秒に収まり、リレーボードにmTLS証明書を配置する必要もありません。

- ESP-NOWはWi-Fiと同じチャンネルで通信するため、リレーボードもぬいと同じアクセスポイント（iPhoneのテザリングなど）へ接続します。リレーボードのWi-Fi設定（`rake wifi_config`）は、リレーボード自身の`UNIQUE_ID`で生成します。
- リレーボードのファームウェアはぬい本体と共通です。`/etc/nui.json`に`"role": "relay"`を指定するとリレーボードとして動作し、マイク・加速度センサー・手の接点は使用しません。
- リレーボードは起動時に自身のMACアドレスとWi-Fiチャンネルをログへ出力し、「りれーぼーど、じゅんびできたよ」と発声します。ぬい本体も起動時に送信先と自身のMACアドレス・チャンネルをログ出力します。
- リレーボードは受信して再生した行（例: `relay board: heard 12 こんにちわ。`）と、破棄したメッセージおよびその理由（送信元不一致、未暗号化、HMAC不一致、中継対象外コマンドなど）をログに出力します。ログは`rake monitor`で確認できます。
- 途中から電源を入れたリレーボードは、起動前に送られた話速（`#S`）や音程（`#F`）の設定を引き継ぎません。
- リレーボードは、発声またはチャイムを1行言い終える（自身のATMC071が`>`を返す）たびに、送信元のぬいへ`nunui-done <通し番号>`を返します。消音中のぬいは、これで言い終わりを知ります（消音していないぬいは受信しません）。`relay_key`を設定している場合は同じ鍵で暗号化し、ぬいは鍵で検証できた返事のみ受け付けます。

ぬい側の`/etc/nui.json`に追加する設定:

| キー | 内容 |
|---|---|
| `relay_to` | リレーボードのMACアドレス（`"aa:bb:cc:dd:ee:ff"`）または`"broadcast"`です。未指定の場合は、声を受け取る[ゲートウェイ](#ゲートウェイにつなぐ)につながっていればそこに送り、なければ送信しません。MACアドレスを指定すると受信確認と再送が行われますが、`"broadcast"`では行われません |
| `relay_key` | 暗号化キー（16進数32桁）です。リレーボードと同じ値を設定します。`"broadcast"`は暗号化できないため、`relay_to`にMACアドレスを指定する必要があります。ESP-NOWの暗号化（CCMP）に加え、各メッセージにこのキーで計算したHMAC-SHA256（16バイト）を付与します。ぬいとリレーボードのPMKが同じでないと届かないため、ファームウェアは両方を同じバージョンにします |

リレーボード側の`/etc/nui.json`（設定例は`storage/etc/nui.relay.json.example`）:

| キー | 内容 |
|---|---|
| `role` | `"relay"` |
| `relay_from` | ぬいのMACアドレス（`aa:bb:cc:dd:ee:ff`、`AA-BB-…`、`aabbcc…`のいずれの形式でも可）です。指定するとその個体からの発話のみ受け付けます。未指定の場合はすべてのぬいから受け付けます |
| `relay_key` | ぬいと同じ暗号化キーです（`relay_from`の指定が必須）。設定するとHMACが一致するメッセージのみ受け付けます（ぬいのMACアドレスを詐称した平文フレームがESP-NOW経由で届いても破棄します）。検証に失敗した件数はログに出力されます |
| `volume` | 音量（0〜9）。未指定時は`9` |
| `voice_tx`、`voice_rx` | ESP32からATMC071へ接続するピン番号。未指定時は本体基板と同じ`G9`、`G8` |

鍵は`ruby -rsecurerandom -e 'puts SecureRandom.hex(16)'`などで生成します。`nui.json`はGitの管理対象に含めません。

リレーボードには予備の本体基板（M5Stamp S3Bat）をそのまま利用し、ATMC071は本体基板と同じピンに接続します。

## 起動時の電源

M5PM1（I2C 0x6E、G48 = SDA、G47 = SCL）のGPIO1で`5V_OUT`の昇圧を有効にします。電源投入直後はオフになっており、そのままではATMC071のアンプと`LINE_R`のレベル変換が動作しません。ATMC071はVA（5V）≥ VD（3.3V）の条件があるため、`main/main.c`でPicoRubyの起動より先に`5V_OUT`を有効化し、あわせてUSBとVBATの電圧をログへ出力しています。M5PM1のADCはUSB VBUSと`5V_IN`ピンのみを計測でき`5V_OUT`自体は測れないため、`5V_OUT`の出力確認はテスターで行います。

M5PM1のレジスタ仕様（`m5stack/M5PM1`ライブラリのソースコードおよびデータシートより）:

| 操作 | レジスタ | 内容 |
|---|---|---|
| 転送形式 | — | 読み出しは「レジスタ番号を書き込んでSTOPなし（Repeated Start）→ 読み出し」です。16bit値はリトルエンディアンで、各転送の間には0.5〜1msの間隔を空けます |
| スリープ解除 | — | アドレスのみの転送（NACKで可）のあと10ms待機します。`SLP_TO`が0であればスリープしません |
| ID | `0x00` / `0x01` | `0x50` / `0x20` |
| I2C設定 | `0x09` | 既定値`0x00`（100kHz、スリープなし）。変更しません |
| GPIO1をGPIO機能に設定 | `0x16` | bit3:2 = `00` |
| プルアップ／ダウン無効 | `0x14` | bit3:2 = `00` |
| 出力High | `0x11` | bit1 = `1` |
| プッシュプル出力 | `0x13` | bit1 = `0`（既定では全ピンがオープンドレイン） |
| 出力モードに設定 | `0x10` | bit1 = `1` |
| 電源保持の解除確認 | `0x07` | bit1 = `0`であることを確認します |
| 電圧（mV） | `0x22` / `0x24` / `0x26` | VBAT / VIN / 5VINOUT。M5Stamp S3BatではVINは`5V_IN`ピン（本体基板では未接続）、5VINOUTはUSB VBUSを指します。`5V_OUT`（昇圧出力）を測るADCは存在しません |
| シャットダウン | `0x0C` | 120ms待ってから`0xA1`を書き込みます（`0xA2`で再起動） |

- `0x06`（`PWR_CFG`）のbit3（`BOOST5V_EN`）はPM1の10番ピンを制御しますが、M5Stamp S3Batでは未接続です。`5V_OUT`の昇圧IC（SY7088）のENピンにつながっているのはGPIO1（`5VOUT_EN`）のみです。
- リセットやダウンロードモード時に`0x10`・`0x11`・`0x16`は`0x00`、`0x13`は`0x1F`へ初期化されるため、起動のたびに設定し直します。

## 接続の高速化

タップしてからサーバー接続が完了するまでの間も録音は継続していますが、短い発話では接続にかかる時間がそのまま応答遅延につながります。本番環境（Cloudflare、mTLS）へのTLS接続時間は、以下の3つの対策により2.9〜3.3秒から約1.1秒まで短縮され、WebSocket接続を含めても約1.4秒になりました。ただしCloudflare側の要因により、しばらく通信が空いたあとの初回接続では1秒ほど長くなることがあります。

- 発話中のみWi-Fiの省電力モードを無効化します（`WiFiPower.awake`）。省電力が有効なままだと、サーバーからのパケットがアクセスポイントのビーコン間隔（102.4ms）まで待たされるためです。
- CPUクロックを240MHzに設定し、mbedTLSの`CONFIG_MBEDTLS_ECP_FIXED_POINT_OPTIM`を有効化します（ESP32-S3には楕円曲線暗号のハードウェアアクセラレータがないため）。
- `ca.pem`に中間証明書WE1を含め、P-384署名の検証を省略します。

### 接続の失敗と待ち時間の上限

TLSの接続（`SSLSocket.open`）と読み書きはC側で待つため、その間はRubyのタスクがすべて止まります。PicoRubyのESP32版には待ち時間の上限がなく、接続の途中でサーバーが黙ると、相手が切るまで、ぬい全体が止まったままでした。`vendor/patches/picoruby/0002-ssl-timeout-and-reason.patch`で、次の上限と、失敗の理由の表示（`SSL connection failed: handshake: reset by the peer (-0x0050)`など）を加えています。上限の値は、PicoRubyのRP2040版に合わせています。上限は1つの操作の全体にかかります。mbedTLSは1つの操作の中でソケットを何度も読み書きするので、そのたびに残り時間だけ待ちます。

| 待つもの | 上限 | 過ぎたとき |
| --- | --- | --- |
| TLSのハンドシェイク（全体で） | 10秒 | `SSL connection failed: handshake: ...` |
| 書き込み（TLSのレコード1つ、最大4KBごと） | 10秒 | `SSL send failed: write: ...`。その接続は使えなくなる |
| `readpartial`、`read`、`gets`（データが届くまで） | 60秒 | `SocketError`（`read timeout`）。接続は続けて使える |

`read_nonblock`は待ちません。TCPの接続（SYNの再送）にはlwIPの上限がかかります。`TCPSocket`（TLSを使わない開発用の接続）に、この上限はありません。

TLSのハンドシェイクの途中で、サーバー側（Cloudflare）から接続を切られることがあります。ぬいの不具合ではなく、PCから直接つないでも起きます。2026-12-26〜27の測定では、本番が米国西海岸の拠点につながっていたとき、実機で69接続中9回、PCから120接続中22回切られました。東京の拠点につながるようになってからは、実機で101接続、PCから120接続で0回でした。ClientHelloを送る時機を変えても（ACKのすぐあと、12msあと、ACKと同じパケット）、切られる場所がサーバーの返事の前からあとに移るだけで、切断はなくなりません。サーバー側が切る理由はわかっていません。つながった拠点は、`https://<host>/cdn-cgi/trace`の`colo`でわかります（東京は`NRT`）。拠点は、回線とCloudflareのプランによって変わることがあります。

切られた接続は、つなぎ直すとたいていつながります（2026-12-26の実機での測定では、切られた12回とも、次の1回でつながりました）。そのため`TLS.open`（`app/lib/nui/tls.rb`）は、ハンドシェイク中に相手に切られたとき（理由が`handshake: reset by the peer`）だけ、1回つなぎ直します。証明書の検証の失敗やタイムアウトなどは、くり返しても失敗するだけなので、つなぎ直しません。

上限と理由は、ホストで`rake test:c`により確かめます（`test/c/ssl_socket_test.c`。パッチを当てたPicoRubyのファイルを使うので、先に`rake setup`が必要です）。

## メモリ管理

- Rubyのヒープ（`HEAP_SIZE`）は1MBとし、PSRAM上に確保します。Wi-FiおよびmbedTLSのバッファもPSRAMを利用する設定にしています。
- 命令キャッシュは32KB（`CONFIG_ESP32S3_INSTRUCTION_CACHE_32KB`、既定は16KB）にしています。コードの多くはフラッシュから読んで実行するため、16KBでは読みこみ待ちが多く、Rubyの処理が遅くなります。その代わり、内蔵RAMが16KB減ります。2026-12-27の実機での測定では、アプリが待機しているときの内蔵RAMの空きは約82KB、起動から自己診断までの最小は約49KBでした（16KBのときは約99KBと約66KB）。内蔵RAMを多く使う機能を足して足りなくなったときは、この設定を見直します。
- 自前のRubyコードはあらかじめPC上でコンパイルしておき、デバイス上でコンパイルするのはサーバーから届く短い生成コードのみにとどめています。
- PicoRubyタスクのスタックサイズ（`PICORB_TASK_STACK_SIZE`）は16KBに拡張しています。R2P2の既定値（8KB）では、Sandbox内でコードをコンパイルした際にスタックが溢れてヒープを破壊してしまうためです。

### 整数の表現

R2P2-ESP32 0.5.0以降に合わせ、`build_config/xtensa-esp-nunui.rb`では`MRB_INT32`と`MRB_WORD_BOXING`に`mruby-bigint`を組み合わせています。`mrb_value`は4バイトになり、31ビットに収まらない整数はヒープ上のIntegerに、`mrb_int`（32ビット）に収まらない整数はBignumになります。この定義は`vendor/R2P2-ESP32/components/picoruby-esp32/CMakeLists.txt`の定義と一致させる必要があります。

- gemのC実装から整数を返すときは`mrb_fixnum_value`を使いません。`mrb_fixnum_value`は値をシフトしてタグを付けるだけなので、2<sup>30</sup>以上の値が壊れます。`mrb_int`の値は`mrb_int_value`、`int`などCの符号付きの値は`mrb_int64_value`、`uint32_t`は`mrb_uint64_value`、`size_t`は`mrb_value_from_size_t`で作ります。

## ピン配置

全体の接続は[../docs/hardware/nunui-board.md](../docs/hardware/nunui-board.md)を参照してください。Rubyコードからは`app/lib/nui/board.rb`の`Board`定数経由で参照します。

| 用途 | ピン |
|---|---|
| PDMマイク | CLK G7、DATA G6 |
| ATMC071（UART、19200bps） | TX G9、RX G8（実機確認済み。ネット名はATMC071側から見た表記） |
| MMA8451Q（I2C 0x1D） | SDA G11、SCL G10、INT1 G3 |
| M5PM1（I2C 0x6E、モジュール内部） | SDA G48、SCL G47 |
| LINE_R（左手、SN74LVC4245A経由） | DATA G4、OE# G5（Lowで出力有効） |
| 左手の接点 | G2（`TOUCH_R`） |
