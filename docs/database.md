# データベースのスキーマ

サーバーがD1に持つデータベース`nunui-talk`の、テーブルと列の説明です。Workerからはバインディング`DB`で使います。ぬいの長期記憶（終わったできごと）と、わざが入っています。

テーブルの定義は[server/migrations/](../server/migrations/)のSQLにあります。どの記録を、いつD1へ移すかは、[server/README.mdの「長期記憶」](../server/README.md#長期記憶)に書いています。返事の途中経過と直近の記録は、このデータベースではなくDurable Objectにあります（`server/src/dashboard/store.ts`）。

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
    skills ||--|{ skill_versions : "バージョン"
    skill_versions ||--o{ skill_codes : "コンパイルしたmrb"
    skills {
        INTEGER id PK
        TEXT nui_id UK
        TEXT name UK
        TEXT summary
        TEXT state
        INTEGER active_version FK
        INTEGER created_at
        INTEGER updated_at
    }
    skill_versions {
        INTEGER id PK
        INTEGER skill_id FK, UK
        INTEGER number UK
        TEXT source
        INTEGER seconds
        TEXT note
        INTEGER created_at
    }
    skill_codes {
        TEXT id PK
        INTEGER version_id PK, FK
        TEXT picoruby
        BLOB bytes
        INTEGER created_at
    }
```

1つのできごと（`episodes`）に、発話（`utterances`）と動かしたコード（`programs`）が0行以上つきます。どちらもない、空のできごとは作りません。

1つのわざ（`skills`）には、バージョン（`skill_versions`）が1つ以上つきます。わざを保存し直すたびに、バージョンが1つ増えます。

`programs`は、わざを名前とバージョン番号で記録するだけで、`skills`への外部キーは持ちません。わざがなくなっても、使ったことは記憶に残すためです。

- 時刻はすべて、1970-01-01 00:00:00 UTCからのミリ秒です。
- テーブルはすべて`STRICT`で、列の型に合わない値は書き込めません。
- `episodes`の行を消すと、その発話とコードも消えます。`skills`の行を消すと、そのバージョンとコンパイルしたコードも消えます（`ON DELETE CASCADE`）。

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

主キーは（`episode_id`, `seq`）です。`CHECK`制約で、`code`と`skill_name`はどちらか一方だけが入り、`skill_version`は`skill_name`があるときだけ入ります。わざのコードは`skill_versions`にあるので、ここには写しません。

## skills

わざ1つが1行です。名前はぬいごとに重なりません（`UNIQUE (nui_id, name)`）。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `nui_id` | TEXT | 不可 | どのぬいのわざか。`episodes.nui_id`と同じIDで、証明書なしでつないだぬいは空文字。NULLどうしは`UNIQUE`で重なりとみなされないため、NULLにはしません |
| `name` | TEXT | 不可 | わざの名前 |
| `summary` | TEXT | 不可 | 使いみち。LLMに見せる1行 |
| `state` | TEXT | 不可 | `draft`（下書き。まだ使っていません）、`trial`（ためし中）、`active`（有効）、`stopped`（止めた）のどれか。返事から呼べるのは`trial`と`active` |
| `active_version` | INTEGER | 不可 | 動かすバージョンの番号。`id`と合わせて`skill_versions`（`skill_id`, `number`）への外部キーで、そのわざにない番号は書き込めません |
| `created_at` | INTEGER | 不可 | 作った時刻 |
| `updated_at` | INTEGER | 不可 | 最後に変えた時刻 |

`skills`と`skill_versions`はたがいに参照しています。新しいわざは、`PRAGMA defer_foreign_keys = true`で始まる1つの`batch`で、2つのテーブルにまとめて書きます。

## skill_versions

わざのバージョン1つが1行です。前のバージョンにもどせるように、すべて残します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `skill_id` | INTEGER | 不可 | どのわざか。`skills.id`への外部キー |
| `number` | INTEGER | 不可 | わざの中のバージョン番号。1から始まり、同じわざの中では重なりません |
| `source` | TEXT | 不可 | Rubyのソース |
| `seconds` | INTEGER | 不可 | 動く秒数のめやす |
| `note` | TEXT | 可 | 保存するときに書いたメモ |
| `created_at` | INTEGER | 不可 | 保存した時刻 |

## skill_codes

バージョンをmrbにコンパイルしたものです。ダッシュボードで保存するときと、わざを持つぬいへの返事でまだないときに作ります。1つのバージョンに、PicoRubyのリビジョンやコンパイルのしかたがちがうものが何行かあることがあります。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | コードとPicoRubyのリビジョンから作る16桁の16進数。同じコードなら、別のわざでも同じIDになります |
| `version_id` | INTEGER | 不可 | どのバージョンか。`skill_versions.id`への外部キー |
| `picoruby` | TEXT | 不可 | コンパイルしたPicoRubyのリビジョン |
| `bytes` | BLOB | 不可 | mrbの中身 |
| `created_at` | INTEGER | 不可 | 保存した時刻 |

主キーは（`id`, `version_id`）です。ぬいには、そのぬいのわざのコードだけを渡します。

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

1つのできごとで使ったわざを、そのとき動かしたソースと一緒に読みます。

```sql
SELECT p.seq, p.skill_name, p.skill_version, v.source
FROM programs p
JOIN episodes e ON e.id = p.episode_id
JOIN skills s ON s.nui_id = COALESCE(e.nui_id, '') AND s.name = p.skill_name
JOIN skill_versions v ON v.skill_id = s.id AND v.number = p.skill_version
WHERE p.episode_id = ?1
ORDER BY p.seq;
```

## スキーマを変えるとき

1. `server/migrations/`に、次の番号のSQLファイルを足します。デプロイしたあとのファイルは書きかえません。適用ずみのファイルは、もう一度は実行されないためです。
2. この文書の図と表を合わせて直します。
3. `cd server && pnpm test`を実行します。テストは`server/migrations/`のSQLでテーブルを作ります。

本番へは、`pnpm run deploy`がWorkerをデプロイする前に適用します。
