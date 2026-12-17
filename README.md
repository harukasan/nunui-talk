# nunui-talk

PicoRubyで動く「はなせるぬい」nunui（ぬぬい）のファームウェアとサーバー。

ぬいの頭をぽんとたたくか、「ぬぬい、きいて」と話しかけると、ぬいはマイクの音をサーバーに流す。サーバーは文字起こしとLLMで、ぬいのセリフとPicoRubyのコードを返し、ぬいはセリフをしゃべってコードを実行する。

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

[M5Stamp S3Bat](https://docs.m5stack.com/ja/core/Stamp-S3Bat)を載せた本体基板で動く（ESP-IDF、R2P2-ESP32、PicoRuby）。くわしくは[firmware/README.md](firmware/README.md)。

- 頭のタップかウェイクワード「ぬぬい、きいて」で話し始める
- セリフを音声合成LSI（ATMC071）でしゃべり、しゃべっている途中にたたくと止まる
- サーバーから届いたPicoRubyのコードを実行し、声、マイク、手のペンライトなどを動かす
- Wi-Fiが切れても、電源を入れ直さずにつなぎ直す
- ESP-NOWで、ぬいの声をリレーボードにも送り、同時にしゃべらせる

## サーバー

Cloudflare Workersで動くAPIサーバー（TypeScript）。くわしくは[server/README.md](server/README.md)。

- ぬいの音声をOpenAIで文字起こしし、LLMでセリフとPicoRubyのコードを作る
- セリフはATMC071が読める形に直し、コードはPicoRubyのコンパイラで確かめてから返す
- ぬいとはクライアント証明書（mTLS）でつなぐ
- 展示の画面に会話を流すダッシュボードがある

## プロジェクトについて

PicoRubyが動くマイコンを内蔵したぬいぐるみ「IoTぬい」を作っている。導電糸で配線とタッチセンサの電極を兼ね、マグネット接点でペンライトなどのアクセサリーを着脱する。リモートのLLMが生成したRubyコードをマイコンで動かして、ぬいに自律的なふるまいをさせる。

ハードウェアの資料は[docs/hardware/](docs/hardware/)、ファームウェアの前提と実装方針は[docs/nunui-firmware-handoff.md](docs/nunui-firmware-handoff.md)と[docs/firmware/implementation-plan.md](docs/firmware/implementation-plan.md)にまとめてある。

## PicoRubyKaigi 2026 Assembleでの展示

[PicoRubyKaigi 2026 Assemble](https://picorubykaigi.org/2026/)（2026-10-31）のショーケースセッション「[Soft Hardware, Softer Software with PicoRuby](https://picorubykaigi.org/2026/schedule/harukasan/)」で展示した。プロポーザルは[docs/picorubykaigi/proposal.md](docs/picorubykaigi/proposal.md)にある。

## 構成

| パス | 内容 |
|---|---|
| `firmware/` | ぬいのファームウェア（[firmware/README.md](firmware/README.md)） |
| `server/` | APIサーバー（[server/README.md](server/README.md)） |
| `tools/` | デバイスなしでサーバーを確かめるスクリプト（使い方は[server/README.md](server/README.md#ローカルで動かす)） |
| `tools/kicad_to_md.rb` | KiCadの回路図から`docs/hardware/`の部品表とネット一覧を作り直す |
| `docs/hardware/` | 本番基板（本体、マイク、ペンライト）の資料 |
| `docs/firmware/` | 本番基板向けファームウェアの実装方針と、bring-upの記録 |
| `docs/nunui-firmware-handoff.md`、`docs/project-files/` | 設計スレッドからのハンドオフと設計メモ |
| `docs/picorubykaigi/` | PicoRubyKaigi 2026 Assembleのプロポーザル |
