# Project Nunui

導電糸と PicoRuby でつくる電子ぬいぐるみ。

ぬいぐるみのおなかを押すと返事をする。手をにぎるとしっぽが光る。
布と糸でできた「やわらかいハードウェア」の上で Ruby を動かして、
ふんわりしたメタプログラミングを試すプロジェクト。

## 構成

| 役割 | 使うもの |
|---|---|
| コントローラ | M5Capsule (ESP32-S3FN8 / Flash 8MB / 内蔵バッテリー 250mAh / IMU BMI270 / RTC BM8563) |
| ランタイム | [R2P2-ESP32](https://github.com/picoruby/R2P2-ESP32) (PicoRuby, VM: mruby) |
| センサ | 導電糸の刺繍 + 導電布 (抵抗式 / 静電容量式) |
| 音声出力 | アクエスト [ATMC071-1F1](https://www.a-quest.com/products/aquestalk_atmc071.html) (AquesTalk1 + 1.45W D級アンプ, UART 19200bps, かな表記音声記号列 UTF-8) |
| 発光 | SK6812 系 RGB LED (Grove 経由) |

M5Capsule の外部 GPIO は G1 / G3 / G5 / G7 / G9 / G13 / G15 / G43 / G44、
Grove ポートは HY2.0-4P (G13 / G15)。

## ディレクトリ

```
nunui/
├── app/    デバイスにアップロードする .rb (R2P2 の /home 相当)
├── lib/    Nunui ライブラリ本体
└── docs/   ドキュメント
    └── picorubykaigi/  PicoRubyKaigi 2026 Assemble のプロポーザル
```

## PicoRubyKaigi 2026 Assemble

2026-10-31 (土) 浅草橋ヒューリックホール＆カンファレンス。
ショーケースセッションでの展示を目指している。
プロポーザル草稿は [docs/picorubykaigi/proposal.md](docs/picorubykaigi/proposal.md)。

**CFP 締切: 2026-08-31 (月) 23:59 JST**

## ステータス

立ち上げ直後。まだ何も動いていない。
