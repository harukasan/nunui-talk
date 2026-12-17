# nunui-talk

PicoRubyで動く「はなせるぬい」nunui（ぬぬい）のファームウェアとサーバー。

ぬいの頭をぽんとたたくか、「ぬぬい、きいて」と話しかけると、ぬいが聞き取りを始める。ぬいはマイクの音をサーバーに流し、サーバーが次の処理をして結果を返す。

1. OpenAIの`gpt-transcribe`で文字起こしをする
2. LLMでぬいのセリフと、デバイスで実行するPicoRubyのコードを生成する

ぬい（[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)を載せた本体基板、R2P2-ESP32上のPicoRuby）は、セリフを音声合成LSI（ATMC071）でしゃべり、返ってきたコードを実行する。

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

ファームウェアでできること（くわしくは[firmware/README.md](firmware/README.md)）:

- 頭のタップ（加速度センサー）か、ウェイクワード「ぬぬい、きいて」（microWakeWord）で話し始める。話し終わりはサーバーが聞き分け、うるさい場所では2回目のタップで区切る
- しゃべっている途中にたたくと、止めて次の聞き取りを始める
- 生成されたコードは、`say`、`listen`、`ask`、`think`などでぬいの体（声、マイク、手のペンライトなど）を使う
- Wi-Fiが切れても、電源を入れ直さずにつなぎ直す。切れている間にたたくと、つながっていないことを言う
- ESP-NOWで、ぬいの声をリレーボード（予備の本体基板）にも送り、同時にしゃべらせる

## プロジェクトについて

PicoRubyが動くマイコンを内蔵したぬいぐるみ「IoTぬい」を作っている。導電糸で配線とタッチセンサの電極を兼ね、マグネット接点でペンライトなどのアクセサリーを着脱する。リモートのLLMが生成したRubyコードをマイコンで動かして、ぬいに自律的なふるまいをさせる。

対象のハードウェアは、[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)を載せた自作の本体基板。ハードウェアの資料は[docs/hardware/](docs/hardware/)、ファームウェアの前提と実装方針は[docs/nunui-firmware-handoff.md](docs/nunui-firmware-handoff.md)と[docs/firmware/implementation-plan.md](docs/firmware/implementation-plan.md)にまとめてある。

## PicoRubyKaigi 2026 Assembleでの展示

[PicoRubyKaigi 2026 Assemble](https://picorubykaigi.org/2026/)（2026-10-31）のショーケースセッション「[Soft Hardware, Softer Software with PicoRuby](https://picorubykaigi.org/2026/schedule/harukasan/)」で展示した。プロポーザルは[docs/picorubykaigi/proposal.md](docs/picorubykaigi/proposal.md)にある。

## 構成

| パス | 内容 |
|---|---|
| `firmware/` | ぬいのファームウェア（ESP-IDF、R2P2-ESP32、PicoRuby）。[firmware/README.md](firmware/README.md)にビルドと設定をまとめてある |
| `server/` | Cloudflare WorkersのAPIサーバー（TypeScript）。[server/README.md](server/README.md)にAPI、ローカルでの動かし方、デプロイをまとめてある |
| `tools/` | デバイスなしでサーバーを確かめるスクリプト（使い方は[server/README.md](server/README.md#ローカルで動かす)） |
| `tools/kicad_to_md.rb` | KiCadの回路図から`docs/hardware/`の部品表とネット一覧を作り直す |
| `docs/hardware/` | 本番基板（本体、マイク、ペンライト）の資料 |
| `docs/firmware/` | 本番基板向けファームウェアの実装方針と、bring-upの記録 |
| `docs/nunui-firmware-handoff.md`、`docs/project-files/` | 設計スレッドからのハンドオフと設計メモ |
| `docs/picorubykaigi/` | PicoRubyKaigi 2026 Assembleのプロポーザル |
