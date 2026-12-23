# ウェイクワード「はい、ぬぬい」のモデルを作る

ファームウェアは microWakeWord のモデル（`.tflite` とマニフェストの `.json`）を `/etc/wake_word/` から読み込む（`firmware/app/lib/nui/wake.rb`）。「ぬぬい、きいて」のモデル（`nunui_kiite.*`）は、ここの道具で作って同梱している（「同梱しているモデル」）。ESPHome が公開している英語の「Okay Nabu」（`okay_nabu.*`）と音声検出（`vad.*`）は [esphome/micro-wake-word-models](https://github.com/esphome/micro-wake-word-models) の `models/v2` から取ってきて置く（`firmware/README.md`）。ここにあるのは「はい、ぬぬい」のモデルを作るための道具。

| ファイル | 内容 |
|---|---|
| `make_samples.py` | 合成音声で「はい、ぬぬい」と、似た言葉（「はい」「ぬいぐるみ」など）のサンプルを作る |
| `train.py` | microWakeWord の学習ノートブックと同じ手順を、手順ごとのコマンドにしたもの |
| `host/` | ファームウェアと同じ C++ のコードを PC で動かし、WAV でモデルを試す `wake-host` |

## 流れ

1. サンプルを集める（合成音声と、人の声の録音）
2. 学習する（M1 Max の CPU で 20000 ステップが 15 分ほど。GPU はなくてよい）
3. `wake-host` で録音に対して試し、しきい値を決める
4. `firmware/storage/etc/wake_word/` に置き、`/etc/nui.json` の `wake_word` を書き換えて書き込む
5. 実機で `bringup/wake.rb` を動かし、しきい値を詰める

## 1. サンプルを集める

`samples/positive/` の下の WAV（16kHz、モノラル、16bit）が「はい、ぬぬい」、`samples/negative/` の下が似た言葉。サブフォルダの名前は自由。

### 合成音声

英語の多話者モデル（904 話者）で、英語のつづりで読ませる。日本語の発音にはならないが、声の種類の多さが効く。`--count 3` で数個作って聞き、`make_samples.py` の `SPELLINGS` を直してから増やす。

```sh
git clone https://github.com/rhasspy/piper-sample-generator
wget -O piper-sample-generator/models/en_US-libritts_r-medium.pt \
  https://github.com/rhasspy/piper-sample-generator/releases/download/v2.0.0/en_US-libritts_r-medium.pt
pip install torch torchaudio piper-tts==1.3.0 numpy scipy
python make_samples.py piper --count 2000
```

Apple Silicon の Mac では GPU（MPS）が使われ、6000 個が 2 分ほどでできる。出てくる WAV は 22.05kHz だが、`train.py features` が 16kHz に直す。

macOS なら、OS の日本語音声（`say -v '?' | grep ja_JP`）でも作れる。声は数種類だが、日本語の発音になる。

```sh
python make_samples.py say --count 600
```

OpenAI と Gemini の音声合成 API でも作れる。日本語として自然で、声ごとに「早口で」「ぼそっと」などの調子を変えて読ませる。どちらもゆっくり読むので、人が呼ぶ速さ（1〜1.45 秒）まで ffmpeg で速め、速めきれないものや途中で切れたものは外す（`*.toolong`、`*.tooshort`）。

```sh
OPENAI_API_KEY=... python make_samples.py openai --count 1300 --jobs 8      # 13 種類の声。1 ドルほど
GEMINI_API_KEY=... python make_samples.py gemini --count 2880 --batch --jobs 3   # 日本語の声が 144 種類。1 ドル弱
```

Gemini は Tier 1 だと、モデルごとに 1 分 10 回、1 日 100 回までしか読ませられない（1 日の分は日本時間の 17 時に戻る）。`--batch` をつけると Batch API でまとめて頼み、この回数に数えられず、料金も半分になる。100 個ずつの組が 3〜4 分で返ってくる。途中で止めても、同じコマンドで続きから作る。`--batch` なしのときは `--rpm 6` などで間隔をあける。

どの合成音声も、前後の無音を切り落としてある。モデルが一度に聞くのは 1.5 秒で、クリップの終わりから数えるので、言葉のあとに無音が長いと言葉の頭がはみ出す。

日本語は VOICEVOX のエンジンを起動しておくと、全部の話者とスタイルで、速さ・高さ・抑揚を変えて読ませる。声ごとに利用規約が違うので、使う前に確かめる。

```sh
python make_samples.py voicevox --count 1000
```

### 人の声の録音（いちばん効く）

合成音声だけのモデルは、実際の声で取りこぼしやすい。持ち主と周りの人に、「はい、ぬぬい」を 1 回ずつ区切って、距離や声の大きさ、速さを変えて言ってもらう。1 人 30〜50 回、数人分あるとよい。`samples/positive/recorded/` に 1 回 1 ファイルで置く。

- nunui のマイクで録るのがいちばん本番に近い。`nui.json` の `talk_path` を `/mic` にして `tools/pcm-sink.rb` に送る（`firmware/README.md` の「マイクの音を確かめたいとき」）
- PC のマイクなら `tools/record.sh sample.wav`

長い録音は、無音で区切って 1 回ずつのファイルにする（例: `ffmpeg -i long.wav -af silenceremove=...` か Audacity のラベル書き出し）。

## 2. 学習する

```sh
pip install git+https://github.com/OHF-Voice/micro-wake-word   # Python 3.10〜3.12
pip install 'datasets==3.6.0' soundfile librosa tensorboard   # datasets 4 以降は音声の読み込みに torchcodec を求める
python train.py download     # 増強用の音（部屋の響き、雑音、音楽）、言葉でない音の特徴量、日本語の音声。展開して約 37GB
python train.py features     # samples/ を増強して特徴量にする
python train.py train        # 学習。最後に量子化したストリーミングモデルでテストした結果が出る
python train.py export --cutoff 0.97 --window 5
```

`export` は `firmware/storage/etc/wake_word/hai_nunui.tflite` と `hai_nunui.json` を書き出す。`--cutoff` は `train` のテスト結果（しきい値ごとの再現率と誤検出の頻度）を見て選ぶ。

**ライセンスの注意**: `download` で取ってくる AudioSet、FMA、学習済みの負例の特徴量はライセンスが混ざっていて、microWakeWord のノートブックも「個人の非商用に限る」と書いている。できたモデルは公開リポジトリに入れない（`firmware/.gitignore` で `hai_nunui.*` を除いてある）。

`train` は 3 段階（20000、10000、10000 ステップ）で学習率を下げていく。`features` は、1.6 秒より長い「正解」のクリップを外す（モデルが一度に聞ける 1.5 秒に収まらない）。

### 聞いたことのない声で確かめる

`samples/<word>/heldout.txt` に書いたパターン（1 行に 1 つ、`positive/gemini/00012_Podcaster-3.wav` のようなパスに当てる）のクリップは、学習に使わない。`evaluate.py` は、モデルをフォルダごとのクリップにそのまま（雑音なしで）聞かせ、反応した割合を出す。外しておいた声は「held out」として別に数えるので、初めての人の声にどのくらい反応するかの目安になる。

```sh
printf '%s\n' '*/gemini/*-3.wav' '*/gemini/*-7.wav' > samples/okay_nunui/heldout.txt
python evaluate.py --word okay_nunui
python evaluate.py --word okay_nunui --model work/models/okay_nunui-v1/stream_state_internal_quant.tflite
```

合成音声を英語話者（Piper）、macOS、OpenAI だけで学習したモデルは、学習した声には 97% 以上反応するのに、聞いたことのない Gemini の声には 50〜66% しか反応しなかった。声の種類を増やすのがいちばん効く。

`kokoro_samples.py` は、手元で動く Kokoro（Apache-2.0）の日本語の声に、ほかの言語を含む 54 の声を 1〜2 個混ぜて、1 個ずつ違う話者のクリップを作る（`positive/kokoro`、`negative/kokoro`、`negative/kokoro_close`）。学習には入れず（`features --exclude '*/kokoro*/*'`）、学習していない声の確認に使う。準備はファイルの先頭にある。`make_samples.py --people` は、Gemini に話者の説明（年齢や話し方）を渡して声の幅を広げたクリップを `gemini_people` フォルダに作る。学習に足すと macOS の声への反応は上がったが、似た言葉への誤反応も増えたので、採用していない。

`evaluate.py` の最後の行（ambient）は、言葉の入っていない日本語の音声（`download` が取ってくる FLEURS の日本語のテスト用 650 文、2.4 時間）を続けて聞かせたときの、1 時間あたりの誤反応の回数。学習ツールが出す誤検出の頻度は英語の会話で測ったものなので、日本語ではこちらを見る。FLEURS の学習用の 2292 文は、`features` が「反応してはいけない音」の特徴量にして学習に入れる。

`make_samples.py` はフォルダごとに `texts.tsv`（ファイル名と、読ませた言葉）を書く。これがあると `evaluate.py` は言葉ごとの表も出すので、どの呼び方が弱いか、どの似た言葉に反応してしまうかが分かる。

### 2 つの呼び方に 1 つのモデルで反応する

`--word nunui` は「オーケー、ぬぬい」と「はい、ぬぬい」の両方を正解にする。似た言葉は「オーケー、ぬいぐるみ」「はい、どうぞ」のように、出だしが同じで続きが違うものを 40 種類ほど入れてある。「Okay ぬぬい」だけのモデルは「オーケー、グーグル」「オーケー、ぬいぐるみ」に 2〜4 割反応した（出だしの「オーケー」に頼っていた）。続きの違う言葉を教えると半分以下になる。似た言葉の数は `--negatives` で決める（既定は `--count` の半分）。

```sh
python make_samples.py say --word nunui --count 900 --negatives 900
python make_samples.py openai --word nunui --count 2600 --negatives 2600 --jobs 6
python make_samples.py gemini --word nunui --count 4320 --negatives 2880 --batch --jobs 5
python train.py --word nunui features && python train.py --word nunui train
python evaluate.py --word nunui
```

英語話者（Piper）の声は入れない。「Okay ぬぬい」で比べたところ、日本語の声だけで学習したほうが、聞いたことのない日本語の声への反応も、日本語の音声での誤反応も良かった。

### 試して分かったこと（合成音声だけで学習した場合）

日本語の音声での誤反応が同じ（1 時間に 0.4 回）になるしきい値で比べた。

| 変えたこと | 結果 |
|---|---|
| 学習を 2 倍に伸ばす（`--steps 40000,20000,20000`） | 変わらない |
| SpecAugment（`--time-mask 5 --freq-mask 5`） | 変わらない |
| モデルの幅を 1.5 倍に（`--filters 96`、89KB） | 反応も誤反応も増え、差し引きは同じ |
| 呼び方ごとに別のモデル（`features --exclude-text`、`evaluate.py --model a b`） | 誤反応が足し算になり、少し悪い |
| 1 音違いの言葉を教える（`make_samples.py --close`、`--hard-weight 5`） | 「ぬるい」「ぬのい」への誤反応は半分になるが、本物の聞き逃しが大きく増える |
| 呼び方を「ぬぬい、きいて」にする（`--word nunui_kiite`） | 反応は良いが、「ねえねえ、きいて」「おねがい、きいて」に半分反応する（後ろの言葉に頼る） |

| 「ぬぬい、きいて」に、片方だけ本物の音を教える（`splice.py`） | 「日本語の断片 + きいて」への誤反応が 29% から 2% に。「ママ、きいて」なども下がる |
| 「ねえねえ、きいて」を似た言葉に混ぜて教える（`--close`） | 下がらない（約半分）。1.4 万個の中の 1840 個では、引かれる回数が足りない |
| それを別枠にして何度も引かせる（`features --closest gemini_close say_close splice_front`、`train --closest-weight 5 --closest-penalty 3`）。「ねえねえ」+ 本物の「きいて」をつないだ音も足す（`splice.py --front 3000`） | 48% から 2% に。学習に使っていない声でも 35% から 9% に。本物への反応はほぼ変わらない。ふだんの誤反応は少し増えるので、しきい値を 0.95 にする |

モデルの作り方では良くならず、効くのはデータのほう。

### Common Voice の日本語

話者が多く（学習用 1890 人、テスト用は別の 2408 人）、各自の機材で録った声なので、誤反応の測定に向く。FLEURS の 2.4 時間では 1 時間に 0.4 回に見えたモデルが、Common Voice の 9 時間では 3.3 回だった。[Mozilla Data Collective](https://mozilladatacollective.com/) でログインして規約に同意し、API キーを作る（再配布は不可）。

```sh
pip install datacollective
MDC_API_KEY=... python -c "import datacollective; datacollective.download_dataset('<dataset id>', download_directory='work/common_voice_ja')"
```

`train.tsv` と `test.tsv` から話者ごとに数クリップを選び、16kHz の WAV にして `work/common_voice_ja/train/` と `test/` に置く。`features` は `train/` を「反応してはいけない音」の特徴量にし、`evaluate.py` は `test/` でも誤反応を数える。次は実機のマイクで録った人の声と家の音。

同じ言葉を別の条件で学習して比べるときは `--run` で名前をつける（`work/<word>-<run>/` にできる）。`features --exclude` は、その学習だけから外すクリップのパターン。

```sh
python train.py --word okay_nunui --run b features --exclude 'positive/piper/*'   # 英語話者の声を正解から外す
python train.py --word okay_nunui --run b train
python evaluate.py --word okay_nunui --run b
```

## 3. PC で試す

`wake-host` は、ファームウェアの `wake_word.cc` と同じコードで WAV を流し、聞き取れたかと確率の最大値を出す。学習に使っていない録音で試す。

```sh
cd host && ./build.sh        # firmware で rake build したあと（TFLM を使う）。TFLM=... で別の場所も指定できる
S=../../../firmware/storage/etc/wake_word
./wake-host --vad $S/vad.json $S/hai_nunui.json ~/rec/hai_nunui_*.wav      # 聞き取れてほしい
./wake-host --vad $S/vad.json $S/hai_nunui.json ~/rec/chatter_*.wav        # 聞き取れてほしくない
./wake-host --cutoff 0.9 $S/hai_nunui.json ~/rec/*.wav                     # しきい値を変えて試す
```

`--gain 4` で、ファームウェアがマイクの音にかけている倍率（`Board::MIC_GAIN`）をまねできる。nunui のマイクで録った音は、すでに倍率がかかっているので 1 のまま。

## 4. ファームウェアに入れる

`/etc/nui.json`（`firmware/storage/etc/nui.json`）に書く。

```json
"wake_word": "/etc/wake_word/hai_nunui.json",
"wake_vad": "/etc/wake_word/vad.json"
```

`rake build flash` で書き込むと、起動時に `nui: listening for "はい、ぬぬい" with VAD` と出る。

## 5. 実機で詰める

シェルで `load "/home/bringup/wake.mrb"` を実行する（ファイルの先頭の `WORD` を `hai_nunui.json` にする）。1 秒ごとに確率の最大値と、推論の回数と時間を出し、聞き取るとチャイムを鳴らす。ぬいぐるみに入れた状態で、言ってほしい距離から言う、会話する、音楽を流す、静かにする、を試し、マニフェストの `probability_cutoff` を決める。

## サードパーティのもの

`CREDITS.md`（MIT 公開の準備中のブランチ）に、次を足す。

| ファイル | 元 | ライセンス |
| --- | --- | --- |
| `firmware/components/microfrontend/tensorflow/` | [TensorFlow](https://github.com/tensorflow/tensorflow) の `tensorflow/lite/experimental/microfrontend/lib`（変更なし） | Apache-2.0（Copyright The TensorFlow Authors） |
| `okay_nabu.*`, `vad.*`（リポジトリには入れず、取ってきて `firmware/storage/etc/wake_word/` に置く） | [esphome/micro-wake-word-models](https://github.com/esphome/micro-wake-word-models) の `models/v2`（Kevin Ahrendt） | Apache-2.0 |
| `tools/wake-word/train.py` | [microWakeWord](https://github.com/OHF-Voice/micro-wake-word) の `basic_training_notebook.ipynb` の手順をもとにしたもの | Apache-2.0 |

ビルド時に取ってくるもの: [esp-tflite-micro](https://github.com/espressif/esp-tflite-micro)（Apache-2.0、TFLite Micro と kissfft（BSD-3-Clause）を含む）、[esp-nn](https://github.com/espressif/esp-nn)（Apache-2.0）。どちらも `firmware/components/*/idf_component.yml` から。

## 実機のマイクで録った声

呼びかけと、反応してはいけない似た言い回しを、実機のマイクで数十回ずつ録って学習に入れるのが、合成音声のどの工夫よりも効いた。「ぬぬい、きいて」63 個、「ねえねえ、きいて」22 個、「ねえ、きいて」24 個のうち 3 分の 2 を学習に入れると（それぞれ 20 回複製し、似た言い回しは `--closest` のセットに入れる）、残りの 3 分の 1 での誤反応は 43% と 38% から 0 になり、呼びかけへの反応は 90% のままだった。録音は `samples/<word>/positive/recorded` と `negative/recorded_close` に置く。リポジトリには入れない。

### 録音する（`record/`）

`record/record.py` は、ファームウェアを書き換えずに、USB でつないだぬいのマイクを録音する。Ctrl-C でシェルに入り、`record.mrb` を `/home` に送って実行する。ぬいがやることをしゃべってから、指定した秒数だけ 16 kHz の音声を流す。

```sh
pip install pyserial
mrbc -o record/record.mrb record/record.rb     # ファームウェアのホスト用ビルドの mrbc
PORT=/dev/cu.usbmodemXXXX python -u record/record.py out 600 TV
PORT=... python -u record/record.py out 180 KIITE
PORT=... python -u record/record.py out 75 NEENEE NEE ONEGAI
ffmpeg -f s16le -ar 16000 -ac 1 -i out/TV.pcm out/TV.wav
```

- フェーズごとに秒数を変えるには `KIITE=180` のように書く。Ctrl-C でシェルに入れないファームウェアでは、ぬいを逆さまにして起動してシェルにしてから、`AT_SHELL=1` を付けて実行する（macOS ではポートを開くとボードがリセットされる）。
- `TV`、`KIITE`、`NEENEE`、`NEE`、`ONEGAI` は録音だけをする（ウェイクワードを読み込まず、チャイムも鳴らさない）。
- `A1`、`B`、`A2`、`T`、`TP` は、`/etc/wake_word` のモデルで聞きながら録音する。呼びかけを聞くとチャイムを鳴らし、1 秒ごとの最大確率を `out/PHASE.csv` に書く。同じ場所で 2 つのモデルを比べるために使う。
- フェーズと、ぬいがしゃべる合図は `record.rb` にある。
- `record.rb` は `nui/board` と `nui/voice` を `require` で読むので、`/lib/nui` のあるファームウェアが要る。
- 終わったら、ぬいをリセットすると通常のアプリに戻る。
- macOS では、初めてつないだときにアクセサリの接続の許可を求められる。許可するまで `/dev/cu.usbmodem*` は現れない。

### 録音を合成音声に生かす試み

`device.py` は、録音から分かったことを合成音声に移そうとするもの。Common Voice での誤反応の回数をそろえて比べた。

- `eq` と `features --device-eq 0.5`（合成音声の半分にマイクの音色をかけ、録音した部屋の音を背景に混ぜる）: 良くも悪くもならなかった。
- `vary` と `splice`（録音の高さと速さを変えたもの、録音の前半や後半をほかの発話につないだもの）: 似た言葉への誤反応は減るが、学習していない声への反応が 10 ポイントほど下がる。採用しなかった。
- `make_samples.py --heard`: 録音を音声認識にかけて出てきた言葉（「胸に効いて」「寝て聞いて」など）を負例にする。それらの言葉への誤反応は減るが、ほかは変わらない。

`make_samples.py gemini --ending N` は、呼びかけと同じ終わり方をする別の言い回し（「おねがい、きいて」「ちょっと、きいて」など）を `negative/gemini_ending` に作る。「ねえねえ、きいて」だけを `--closest` に入れたモデルは、合成音声の「おねがい、きいて」に 30% 反応した。`gemini_ending` も `--closest` に入れると 3% になった。そのままだと `--closest` の中で「ねえねえ」の割合が薄まり、学習していない声の「ねえねえ、きいて」への誤反応が 11% から 22% に増えたので、`--closest-weight` を 5 から 9 に上げた（15%）。

音声認識は、名前を教えないと呼びかけの録音の 5 分の 1 でしか「ぬぬい」と聞き取らない。教えると 80% ほどになる。

## 公開できるモデル（`--public`）

`train.py --public`（`download`、`features`、`train`、`export` の前に付ける）は、公開するモデルの学習に使える音だけで学習する。負例の特徴量は `work/public_negatives` に分けて置く。

| 置き換えるもの | `--public` で使うもの | ライセンス |
| --- | --- | --- |
| 背景に混ぜる AudioSet と FMA | [MUSAN](https://www.openslr.org/17/) の `noise` と `music`、実機で録った部屋の音（`work/device_room`） | CC BY 4.0（各フォルダの LICENSE に録音ごとの記載がある）、自前 |
| ノートブックの負例の特徴量（`speech`、`dinner_party`、`no_speech`） | MUSAN の `speech`、`noise`、`music`、FLEURS の日本語、Common Voice の日本語 | CC BY 4.0、CC BY 4.0、CC0-1.0 |
| 学習中の検証に使う長い会話 `dinner_party_eval` | FLEURS の日本語の `dev` | CC BY 4.0 |
| MIT の部屋のインパルス応答（配布ページにライセンスの記載がない） | 計算で作った 300 個の部屋（`train.py` の `computed_rooms`） | 自前 |
| macOS の声（`say*` フォルダ。Apple のライセンスは個人の非商用利用に限っている） | 使わない | |

そのまま使うもの: Gemini と OpenAI の声（規約は、そのサービスと競合するモデルを作ることを禁じている。1 つの言い回しの検出器はそれに当たらない）と、自分たちの録音。VOICEVOX は使わない。声ごとに規約が違い、出力からの機械学習を禁じているものがある。`splice.py --without say rec --suffix _pub` は、macOS の声を使わずにつなぎ合わせの負例を作る。

```sh
python train.py --public download
python splice.py --word nunui_kiite --tail 4000 --head 2000 --front 3000 --without say rec --suffix _pub
python train.py --public --word nunui_kiite --run pub features \
  --exclude '*/splice_tail/*' '*/splice_head/*' '*/splice_front/*' '*/rec_splice_*/*' '*/recorded_vary/*' '*/recorded_close_vary/*' \
  --closest gemini_close splice_front_pub recorded_close
python train.py --public --word nunui_kiite --run pub train --hard-weight 5 --closest-weight 5 --closest-penalty 3
python train.py --public --word nunui_kiite --run pub export --cutoff 0.8
```

すべての音で学習したモデルと、Common Voice での誤反応が 1 時間に 0.4 回になるしきい値（0.97 と 0.8）で比べた結果:

- 学習に入れなかった自分たちの録音では同じ（21 個中 19 個に反応、「ねえねえ、きいて」「ねえ、きいて」15 個には 0）。
- 学習していない合成音声への反応は 79% に対して 75%。
- 「おねがい、きいて」への誤反応は 37% に対して 8%。
- 学習から外した macOS の声への反応は 70% に対して 26%。学習した声に寄りやすくなっている。

### 同梱しているモデル

`firmware/storage/etc/wake_word/nunui_kiite.*` は、上の手順に次の 3 つを足して作った。

- 実機の録音を増やした（テレビをつけた部屋での呼びかけと似た言い回し、テレビの音だけの録音）。
- `make_samples.py gemini --ending 1100` で作った `gemini_ending` を `--closest` に足した。
- `train` を `--closest-weight 9`、`export` を `--cutoff 0.99` にした。

```sh
python train.py --public --word nunui_kiite --run pub features \
  --exclude '*/splice_tail/*' '*/splice_head/*' '*/splice_front/*' '*/rec_splice_*/*' '*/recorded_vary/*' '*/recorded_close_vary/*' '*/gemini_heard/*' '*/gemini_people*/*' '*/kokoro*/*' \
  --closest gemini_close gemini_ending splice_front_pub recorded_close
python train.py --public --word nunui_kiite --run pub train --hard-weight 5 --closest-weight 9 --closest-penalty 3
python train.py --public --word nunui_kiite --run pub export --cutoff 0.99
```

PC での評価（しきい値 0.99、学習に入れなかったもの）:

| 対象 | 結果 |
| --- | --- |
| 実機で録った「ぬぬい、きいて」（別の 3 日分、55 個） | 53 個に反応 |
| 実機で録った「ねえねえ、きいて」「ねえ、きいて」「おねがい、きいて」（32 個） | 0 個に反応 |
| 学習していない声の「ぬぬい、きいて」（Kokoro、400 個） | 98% |
| 学習していない声の「ねえねえ、きいて」など（Kokoro、320 個） | 15% |
| 学習していない Gemini の声の「○○、きいて」（151 個） | 3% |
| Common Voice の日本語 9 時間、FLEURS の日本語 2.4 時間 | 誤反応 0 回 |
| テレビの横で録った 12 分 | 誤反応 0 回 |

実機（しきい値 0.99、VAD あり、1 人の声、2026-12-23）では、「ぬぬい、きいて」20 回中 20 回に反応し、「ねえねえ、きいて」には 10 回中 1 回、「おねがい、きいて」には 10 回中 2 回、誤って反応した。誤反応の確率（0.988〜0.996）は正しい反応（0.988〜1.0）と重なるので、しきい値を上げても分けられない。
