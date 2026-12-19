# nunui-say-strings

Rubyコード中から`say`メソッドに渡される文字列リテラルの位置をPrismパーサで抽出するツール（`say-strings`）をビルドするためのmrbgemです。

サーバー（[server/src/aquestalk/code.ts](../../../src/aquestalk/code.ts)）がLLM生成コード内の`say`引数だけをAquesTalk向けのかな表記へ書き換えるために使います。`listen`の比較文字列など、`say`以外の文字列には手を付けません。

## 使い方

```sh
say-strings code.rb
```

標準出力にJSONを1行で出力します。

```json
{"strings": [{"start": 4, "end": 20, "keep": [[10, 14]], "escaped": false}]}
```

- `start` / `end`: `say(...)`・`say "..."`・`self.say`の第1引数文字列のバイト範囲
- `keep`: 文字列内に含まれる式展開（`#{...}`）のバイト範囲一覧
- `escaped`: エスケープシーケンスやヒアドキュメントなど、ソース上の表記がそのまま文字列内容と一致しない場合`true`
- リテラル連結（`"あ" "い"`）は単一の文字列範囲にならないため対象外です。
- 構文エラー時は`{"error": true}`を出力します。

## ビルド

Cloudflare Workers向けのWasm版は[server/wasm/build.sh](../../build.sh)で`mrbc`と一緒にビルドされ、[server/src/vendor/](../../../src/vendor/)へ配置されます。手順は[server/README.md](../../../README.md#応答の検証セリフの変換と構文チェック)を参照してください。

Emscripten（`emcc`）でビルドする際は、Workersから読み込めるよう`-sEXPORT_NAME=createSayStrings`を付与しています。

## 実装

- gem定義: [mrbgem.rake](mrbgem.rake)
- ツール本体: [tools/say-strings/say-strings.c](tools/say-strings/say-strings.c)
