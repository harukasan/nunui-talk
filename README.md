# nunui-talk

PicoRubyで動く「はなせるぬい」nunui（ぬぬい）のファームウェアおよびAPIサーバーです。

頭をぽんとたたくか「ぬぬい、きいて」と話しかけると、マイクの音声をサーバーへ送ります。サーバーは文字起こしとLLMでセリフとPicoRubyコードを返し、ぬいはセリフを話してコードを実行します。

```mermaid
flowchart LR
  nunui["nunui<br>M5Stamp S3Bat + PicoRuby"]
  relay["リレーボード"]
  worker["Cloudflare Workers"]
  subgraph openai["OpenAI"]
    stt["gpt-transcribe"]
    llm["LLM<br>Structured Outputs"]
  end
  nunui -- "PCM<br>WebSocket + mTLS" --> worker
  worker -- "transcript, speech, code" --> nunui
  worker --> stt
  worker --> llm
  nunui -- "ESP-NOW" --> relay
```

## ファームウェア

[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)を搭載した本体基板上で動作します（ESP-IDF、R2P2-ESP32、PicoRuby）。詳細は[firmware/README.md](firmware/README.md)を参照してください。

- 頭のタップまたはウェイクワード「ぬぬい、きいて」で会話を開始します。
- 音声合成LSI（ATMC071）でセリフを読み上げます。発話中に頭をたたくと途中で停止できます。
- サーバーから受け取ったPicoRubyコードを実行し、音声・マイク・左手のペンライトなどを制御します。
- Wi-Fi接続が切れても、電源を入れ直すことなく自動で再接続します。
- ESP-NOWでリレーボードにも声を送り、外部スピーカーから同時に発声させられます。

## サーバー

Cloudflare Workers上で動作するTypeScript製のAPIサーバーです。詳細は[server/README.md](server/README.md)を参照してください。

- ぬいから送られた音声をOpenAIで文字起こしし、LLMでセリフとPicoRubyコードを生成します。
- セリフはATMC071が読み上げられる形式へ変換し、コードはPicoRubyコンパイラで構文チェックしてから返します。
- ぬいとの通信はクライアント証明書（mTLS）で認証します。
- 展示用の画面に会話の様子をリアルタイム表示するダッシュボードを備えています。

## プロジェクトについて

PicoRubyが動くマイコンを内蔵したぬいぐるみ「IoTぬい」のプロジェクトです。導電糸をタッチセンサーの電極に使い、マグネット接点でペンライトなどのアクセサリーを着脱できます。リモートのLLMが生成したRubyコードをマイコン上で実行し、ぬいに自律的な振る舞いをさせます。

ハードウェアの資料は[docs/hardware/](docs/hardware/)に、各部の仕組みについては[docs/hardware/how-it-works.md](docs/hardware/how-it-works.md)にまとめています。

[PicoRubyKaigi 2026 Assemble](https://picorubykaigi.org/2026/)（2026-10-31）のショーケースセッション「[Soft Hardware, Softer Software with PicoRuby](https://picorubykaigi.org/2026/schedule/harukasan/)」で展示しました。提出したプロポーザルは[docs/picorubykaigi/proposal.md](docs/picorubykaigi/proposal.md)を参照してください。

## 構成

| パス | 内容 |
|---|---|
| `firmware/` | ぬいのファームウェア（[firmware/README.md](firmware/README.md)） |
| `server/` | APIサーバー（[server/README.md](server/README.md)） |
| `speaker-identification/` | 声の特徴を計算して話し手を見分けるためのWorker（いまは声の登録だけに使う。[speaker-identification/README.md](speaker-identification/README.md)） |
| `gateway/` | パソコンのUSBにつないだAtomS3Uで、ぬいの通信を中継するゲートウェイ（開発中。[gateway/README.md](gateway/README.md)） |
| `common/` | ほかのファームウェアからも使えるコード（ESP-NOWのgemと、そのESP32向けの実装） |
| `vendor/` | ファームウェアのビルドに使うR2P2-ESP32（サブモジュール。PicoRubyを含みます）と、それに当てるパッチ |
| `Rakefile` | `vendor/`の準備（`rake setup`）と更新（`rake update`）、`common/`のテスト（`rake test:c`）（[firmware/README.md](firmware/README.md#ビルドと書き込み)） |
| `tools/` | デバイスなしでサーバーの動作を確認するスクリプト（使い方は[server/README.md](server/README.md#ローカルで動かす)） |
| `tools/selftest.sh` | USBでつないだぬいの自己診断を実行するスクリプト（[firmware/README.md](firmware/README.md#自己診断selftest)） |
| `tools/record-voice.rb` | USBでつないだぬいのマイクで、文を読む人の声を録音するスクリプト（[firmware/README.md](firmware/README.md#人の声を録音するrecord-voice)） |
| `tools/kicad_to_md.rb` | KiCadの回路図から`docs/hardware/`の部品表・ネット一覧を再生成するスクリプト |
| `docs/rpc.md` | ぬいとサーバーが1本のWebSocketで呼び出しを送り合うプロトコル（ぬいRPC）の仕様 |
| `docs/database.md` | サーバーのデータベース（D1）のテーブルと列の説明 |
| `docs/espnow.md` | ぬいとESP-NOWでやり取りする機器の作り方（チャンネル、鍵） |
| `docs/client-certificate.md` | ぬいのmTLSのクライアント証明書の作り方（鍵とCSRの作成、Cloudflareでの発行、確認、作り直し） |
| `docs/hardware/` | 本番基板（本体・マイク・ペンライト）の資料 |
| `docs/picorubykaigi/` | PicoRubyKaigi 2026 Assembleのプロポーザル |

## License

nunui-talk is released under the [MIT License](LICENSE), except for the hardware documents in [docs/hardware/](docs/hardware/), which are released under [CERN-OHL-W-2.0](docs/hardware/LICENSE). Third-party software it uses and its licenses are listed in [CREDITS.md](CREDITS.md).
