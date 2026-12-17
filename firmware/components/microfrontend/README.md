# microfrontend

TensorFlow の `tensorflow/lite/experimental/microfrontend/lib` を、テスト、ファイル入出力、コマンドを除いてそのまま持ってきたもの。microWakeWord のモデルは、この特徴量（30ms 窓、10ms 間隔、40 チャンネルの対数メルフィルタバンク）で学習されている。

- 取得元: https://github.com/tensorflow/tensorflow/tree/ebc5882b6b60e967407007fcef2f2c861c3c1a70/tensorflow/lite/experimental/microfrontend/lib
- ライセンス: Apache License 2.0（`LICENSE`）。Copyright The TensorFlow Authors。
- 変更: なし。`kiss_fft_int16.c` と `CMakeLists.txt` はこのリポジトリで書いたもの。kissfft（BSD-3-Clause）は esp-tflite-micro に入っているものを使う。
