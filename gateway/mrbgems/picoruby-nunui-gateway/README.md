# picoruby-nunui-gateway

ゲートウェイのAtomS3Uで、USBとチップの状態をRubyから扱うmrbgemです。`Gateway`モジュールを提供します。

| メソッド | 内容 |
|---|---|
| `Gateway.status` | ファームウェアのバージョン、MACアドレス、起動の理由、空きメモリをハッシュで返す |
| `Gateway.write_line(line)` | コンソールに1行書く。`puts`と違い、ほかのタスクのログが行の途中に混ざらない |
| `Gateway.restart` | 再起動する |
| `Gateway.bootloader` | esptoolで書き込めるモードで再起動する |

ゲートウェイのアプリのクラスも、バイトコードをフラッシュに置くためにここに入れています。

- アプリのクラス: [mrblib/](mrblib)
- Rubyバインディング: [src/mruby/gateway.c](src/mruby/gateway.c)
- ESP32向け実装: [../../components/nunui-gateway](../../components/nunui-gateway)
