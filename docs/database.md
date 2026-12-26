# データベースのスキーマ

サーバーがD1に持つデータベース`nunui-talk`の、テーブルと列の説明です。Workerからはバインディング`DB`で使います。いまは、ぬいの長期記憶（終わったできごと）が入っています。

テーブルの定義は[server/migrations/](../server/migrations/)のSQLにあります。どの記録を、いつD1へ移すかは、[server/README.mdの「長期記憶」](../server/README.md#長期記憶)に書いています。返事の途中経過と直近の記録、わざは、このデータベースではなくDurable Objectにあります（`server/src/dashboard/store.ts`、`server/src/skills/store.ts`）。

## テーブルの関係

```mermaid
erDiagram
    episodes ||--o{ utterances : "話したこと"
    episodes ||--o{ programs : "動かしたコード"
    episodes {
        TEXT id PK
        TEXT nui_id
        INTEGER started_at
    }
    utterances {
        TEXT episode_id PK, FK
        INTEGER seq PK
        INTEGER at
        TEXT speaker
        TEXT text
    }
    programs {
        TEXT episode_id PK, FK
        INTEGER seq PK
        INTEGER at
        TEXT code
        TEXT skill_name
        INTEGER skill_version
    }
```

1つのできごと（`episodes`）に、発話（`utterances`）と動かしたコード（`programs`）が0行以上つきます。どちらもない、空のできごとは作りません。

- 時刻はすべて、1970-01-01 00:00:00 UTCからのミリ秒です。
- テーブルはすべて`STRICT`で、列の型に合わない値は書き込めません。
- `episodes`の行を消すと、その発話とコードも消えます（`ON DELETE CASCADE`）。

## episodes

できごと1つが1行です。だれかが話しかけてから、静かになるまでを1つと数えます。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | 主キー。ランダムなUUID |
| `nui_id` | TEXT | 可 | どのぬいか。クライアント証明書のCNで、CNのない証明書ならフィンガープリント。証明書なしでつないだときはNULL |
| `started_at` | INTEGER | 不可 | できごとの最初の記録の時刻 |

インデックス`episodes_by_nui`（`nui_id`, `started_at`）は、1体のぬいのできごとを時刻の順や期間で読むためのものです。

## utterances

できごとの中で話したことを、言葉のまま残します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `episode_id` | TEXT | 不可 | どのできごとか。`episodes.id`への外部キー |
| `seq` | INTEGER | 不可 | できごとの中の順番 |
| `at` | INTEGER | 不可 | 記録した時刻 |
| `speaker` | TEXT | 不可 | 話したのが相手なら`person`、ぬいなら`nui` |
| `text` | TEXT | 不可 | 話した内容 |

主キーは（`episode_id`, `seq`）です。

## programs

できごとの中でぬいが動かしたものです。LLMがその場で書いたコードか、保存してあるわざのどちらかが入ります。動き出す前にタップで止めたものも入ります。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `episode_id` | TEXT | 不可 | どのできごとか。`episodes.id`への外部キー |
| `seq` | INTEGER | 不可 | できごとの中の順番 |
| `at` | INTEGER | 不可 | 記録した時刻 |
| `code` | TEXT | 可 | その場で書いたコード。わざならNULL |
| `skill_name` | TEXT | 可 | わざの名前。その場で書いたコードならNULL |
| `skill_version` | INTEGER | 可 | わざのバージョン番号。その場で書いたコードと、バージョンを記録していなかったころのわざはNULL |

主キーは（`episode_id`, `seq`）です。`CHECK`制約で、`code`と`skill_name`はどちらか一方だけが入り、`skill_version`は`skill_name`があるときだけ入ります。わざのコードはわざの保存先にあるので、ここには写しません。

## 順番と、長い内容の分け方

`seq`は1から始まり、`utterances`と`programs`を通して数えます。2つのテーブルを合わせて`seq`で並べると、起きた順になります。片方のテーブルだけを見ると、番号は飛びます。

D1の1行に入るのは2,000,000バイトまでです。長い発話やコードは、続きを次の`seq`の行に入れます。分けた行は`at`が同じなので、`seq`の順につなぐと元の内容に戻ります。

## 読み方の例

1つのできごとを、起きた順に読みます。

```sql
SELECT seq, at, speaker AS kind, text AS content FROM utterances WHERE episode_id = ?1
UNION ALL
SELECT seq, at, 'program', COALESCE(code, skill_name) FROM programs WHERE episode_id = ?1
ORDER BY seq;
```

1体のぬいの、ある期間のできごとを新しい順に読みます。

```sql
SELECT id, datetime(started_at / 1000, 'unixepoch', '+9 hours') AS started
FROM episodes
WHERE nui_id = ?1 AND started_at >= ?2 AND started_at < ?3
ORDER BY started_at DESC;
```

## スキーマを変えるとき

1. `server/migrations/`に、次の番号のSQLファイルを足します。デプロイしたあとのファイルは書きかえません。適用ずみのファイルは、もう一度は実行されないためです。
2. この文書の図と表を合わせて直します。
3. `cd server && pnpm test`を実行します。テストは`server/migrations/`のSQLでテーブルを作ります。

本番へは、`pnpm run deploy`がWorkerをデプロイする前に適用します。
