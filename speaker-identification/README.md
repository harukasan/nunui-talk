# 話者推定

声から話し手を見分けるための、声の特徴を計算するCloudflare Workerです。サーバー（[server/](../server/README.md)）とは別のWorkerとして動かし、サービスバインディングで呼び出します。いまは、[声の登録](../server/README.md#声の登録)に使っています。

インターネットからは届きません（`workers.dev`とプレビューURLは無効で、ホスト名も割り当てません）。受け取った音声と計算した特徴は、保存もログへの出力もしません。

## 使いかた

サービスバインディングのRPCで、次のメソッドを呼びます（`src/index.ts`）。

| メソッド | 動作 |
| --- | --- |
| `voice(pcm)` | 16kHz、モノラル、16ビットリトルエンディアンのPCMから、声の特徴（長さ1に正規化した192個の数）を計算します。前後の無音を除いた声が0.5秒より短いときは`null`を返します。10秒より長いときは、最初の10秒だけを使います |
| `warm()` | モデルを読みこみます。最初の計算だけ時間がかかるので、話しはじめたときに呼んでおくと待ち時間が減ります |

2つの特徴の内積がコサイン類似度になり、1に近いほど同じ人の声です。1人の登録には、いくつかの発言の特徴を平均し、長さを1に正規化して使います。

## サーバーと別のWorkerにする理由

Workersのメモリーの上限は、1つのisolateにつき128MBです。計算には、10秒の声で約58MBと、ONNX RuntimeのWasmとモデルの約23MBが要ります。サーバーのPicoRubyのWasmと同じisolateで動かすと余裕がなくなるので、分けています。

## モデル

[3D-Speaker](https://github.com/modelscope/3D-Speaker)のCAM++（[iic/speech_campplus_sv_zh_en_16k-common_advanced](https://www.modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced)、Apache License 2.0）の重みを8ビットに量子化した`model/campplus-int8.onnx`を使います。中国語と英語の音声で学習したモデルです。

[Common Voice](https://commonvoice.mozilla.org/)の日本語の100人（残響と雑音を加えたもの）で、4人を5発言ずつ登録して調べた結果です。

| 判定に使う発言 | 4人のうちだれかを当てる | 登録していない人の誤認を1%に抑えたとき、登録した人をその人と判定できる |
| --- | --- | --- |
| 1発言 | 98.8% | 76.8% |
| 3発言の平均 | 99.9% | 95.3% |

この測定では、特徴の抽出に[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)を使いました。`src/fbank.ts`とは設定が少し違い、同じ声でも値が変わります。登録と判定には、必ず同じ実装の特徴を使ってください。モデルや`src/fbank.ts`、`src/speech.ts`を変えたときも、前の特徴とは比べられないので、登録し直しが必要です。

モデルを作り直すときは、次のコマンドを実行します。`reference.py`は、Kaldiの特徴抽出とWorkersの外のONNX Runtimeで計算した値を、テストと比べるために`test/fixtures/reference.json`へ書き出します。

```sh
pip install -r model/requirements.txt
python3 model/quantize.py
python3 model/reference.py
```

## 開発とデプロイ

```sh
cd speaker-identification
pnpm install
pnpm test
pnpm run typecheck
pnpm run lint
pnpm run deploy
```

デプロイ先のCloudflareアカウントは、サーバーと同じにします。サービスバインディングは、同じアカウントのWorkerにしかつなげないためです。
