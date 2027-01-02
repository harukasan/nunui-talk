# データベースのスキーマ

サーバーがD1に持つデータベース`nunui-talk`の、テーブルと列の説明です。Workerからはバインディング`DB`で使います。ぬいの長期記憶（終わったできごと）と、わざと、わざをつくる提案とコーディングジョブと、声を登録した人（話者推定）と、記憶をまとめたWikiが入っています。

テーブルの定義は[server/migrations/](../server/migrations/)のSQLにあります。どの記録を、いつD1へ移すかは、[server/README.mdの「長期記憶」](../server/README.md#長期記憶)に書いています。返事の途中経過と直近の記録は、このデータベースではなくDurable Objectにあります（`server/src/models/conversation/store.ts`）。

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
        INTEGER person_id FK
    }
    speaker_identification_people |o--o{ utterances : "話した人"
    utterances ||--o| utterance_feelings : "読みとった気持ち"
    utterance_feelings {
        TEXT episode_id PK, FK
        INTEGER seq PK, FK
        TEXT feeling
        TEXT mood
        REAL brightness
        REAL energy
        INTEGER version
        TEXT probabilities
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
        INTEGER deleted_at
    }
    skill_versions {
        INTEGER id PK
        INTEGER skill_id FK, UK
        INTEGER number UK
        TEXT summary
        TEXT source
        TEXT args
        INTEGER seconds
        TEXT note
        TEXT review
        INTEGER created_at
    }
    skill_codes {
        TEXT id PK
        INTEGER version_id PK, FK
        TEXT picoruby
        BLOB bytes
        INTEGER created_at
    }
    skill_versions ||--o{ skill_runs : "ぬいで動かした結果"
    skill_runs {
        INTEGER id PK
        INTEGER version_id FK
        TEXT result
        TEXT error
        INTEGER ms
        INTEGER at
    }
    skills |o--o{ skill_proposals : "つくりなおす提案"
    skill_proposals |o--o| skill_coding_jobs : "つくるコーディングジョブ"
    skills |o--o{ skill_coding_jobs : "保存したわざ"
    skill_proposals {
        TEXT id PK
        TEXT nui_id
        TEXT name
        TEXT summary
        TEXT request
        INTEGER created_at
        INTEGER accepted_at
        INTEGER skill_id FK
    }
    skill_coding_jobs ||--o{ skill_coding_job_files : "作業フォルダ"
    skill_coding_jobs ||--o{ skill_coding_job_turns : "LLMのターン"
    skill_coding_jobs ||--o{ skill_coding_job_calls : "保存前のツールの結果"
    skill_coding_jobs ||--o{ skill_coding_job_reviews : "AIレビュー"
    skill_coding_jobs ||--o{ skill_coding_job_questions : "持ち主への質問"
    skill_coding_jobs ||--o{ skill_coding_job_traces : "LLMが考えたこと"
    skill_coding_prompts ||--o{ skill_coding_job_traces : "指示とツール"
    skill_coding_jobs ||--o| skill_coding_job_notices : "完了通知"
    skill_coding_job_questions {
        TEXT id PK
        TEXT skill_coding_job_id FK
        INTEGER n
        TEXT question
        TEXT choices
        INTEGER created_at
        INTEGER asked
        INTEGER asked_at
        TEXT answer
        INTEGER answered_at
        INTEGER closed_at
    }
    skill_coding_job_notices {
        TEXT id PK
        TEXT nui_id
        TEXT skill_coding_job_id FK, UK
        INTEGER created_at
        INTEGER sent_at
    }
    skill_coding_job_reviews {
        TEXT skill_coding_job_id PK, FK
        INTEGER n PK
        TEXT verdict
        TEXT review
        INTEGER applied
        REAL usd
        INTEGER at
    }
    skill_coding_job_traces {
        TEXT skill_coding_job_id PK, FK
        TEXT role PK
        INTEGER n PK
        TEXT model
        TEXT effort
        TEXT prompt_id FK
        TEXT input
        TEXT thinking
        TEXT said
        TEXT searches
        INTEGER input_tokens
        INTEGER cached_tokens
        INTEGER output_tokens
        INTEGER reasoning_tokens
        INTEGER ms
        INTEGER at
    }
    skill_coding_prompts {
        TEXT id PK
        TEXT prompt
        INTEGER created_at
    }
    skill_coding_job_files {
        TEXT skill_coding_job_id PK, FK
        TEXT path PK
        TEXT content
        INTEGER updated_at
    }
    skill_coding_job_turns {
        TEXT skill_coding_job_id PK, FK
        INTEGER n PK
        TEXT response_id
        TEXT calls
        TEXT outputs
        REAL usd
        TEXT outcome
        INTEGER simulations
        INTEGER at
        INTEGER searches
        INTEGER fetches
    }
    skill_coding_job_calls {
        TEXT skill_coding_job_id PK, FK
        INTEGER n PK
        TEXT call_id PK
        TEXT result
        INTEGER at
    }
    skill_coding_jobs {
        TEXT id PK
        TEXT nui_id
        TEXT skill_proposal_id FK, UK
        TEXT kind
        TEXT state
        TEXT name
        TEXT request
        INTEGER skill_id FK
        INTEGER turns
        REAL usd
        INTEGER created_at
        INTEGER ended_at
        TEXT result
        TEXT doing
    }
    speaker_identification_people ||--o{ speaker_identification_voices : "声の特徴"
    speaker_identification_people ||--o{ speaker_identification_registrations : "登録しているところ"
    speaker_identification_people {
        INTEGER id PK
        TEXT name UK
        INTEGER created_at
        INTEGER owner
    }
    speaker_identification_voices {
        INTEGER id PK
        INTEGER person_id FK
        BLOB voice
        INTEGER at
    }
    speaker_identification_registrations {
        TEXT nui_id PK
        INTEGER person_id FK
        INTEGER started_at
        INTEGER repeating_at
        INTEGER kept
        INTEGER too_short
    }
    wiki_pages ||--o{ wiki_page_names : "別の呼び名"
    wiki_pages ||--|{ wiki_page_versions : "バージョン"
    wiki_pages ||--o{ wiki_page_episodes : "もとのできごと"
    wiki_pages ||--o{ wiki_page_coding_jobs : "もとのコーディングジョブ"
    episodes ||--o| wiki_episodes : "Wikiでの番号"
    skill_coding_jobs ||--o| wiki_coding_jobs : "Wikiでの番号"
    wiki_episodes ||--o{ wiki_page_episodes : "使ったページ"
    wiki_coding_jobs ||--o{ wiki_page_coding_jobs : "使ったページ"
    wiki_pages {
        INTEGER id PK
        TEXT nui_id UK
        TEXT kind
        TEXT directory
        TEXT title UK
        TEXT summary
        INTEGER created_at
        INTEGER updated_at
        INTEGER tidied_at
    }
    wiki_page_names {
        INTEGER page_id PK, FK
        TEXT name PK
    }
    wiki_page_versions {
        INTEGER page_id PK, FK
        INTEGER number PK
        TEXT body
        TEXT written_by
        INTEGER created_at
    }
    wiki_episodes {
        INTEGER number PK
        TEXT episode_id FK, UK
        INTEGER read_at
    }
    wiki_coding_jobs {
        INTEGER number PK
        TEXT skill_coding_job_id FK, UK
        INTEGER read_at
    }
    wiki_page_episodes {
        INTEGER page_id PK, FK
        INTEGER episode_number PK, FK
    }
    wiki_page_coding_jobs {
        INTEGER page_id PK, FK
        INTEGER coding_job_number PK, FK
    }
```

1つのできごと（`episodes`）に、発話（`utterances`）と動かしたコード（`programs`）が0行以上つきます。どちらもない、空のできごとは作りません。

1つのわざ（`skills`）には、バージョン（`skill_versions`）が1つ以上つきます。わざを保存し直すたびに、バージョンが1つ増えます。

`programs`は、わざを名前とバージョン番号で記録するだけで、`skills`への外部キーは持ちません。わざがなくなっても、使ったことは記憶に残すためです。

- 時刻はすべて、1970-01-01 00:00:00 UTCからのミリ秒です。
- テーブルはすべて`STRICT`で、列の型に合わない値は書き込めません。
- `episodes`の行を消すと、その発話と気持ちの記録とコードも消えます。`skills`の行を消すと、そのバージョンとコンパイルしたコードも消えます（`ON DELETE CASCADE`）。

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
| `person_id` | INTEGER | 可 | 声でわかった、話した人。`speaker_identification_people.id`への外部キー。わからなければNULL |

主キーは（`episode_id`, `seq`）で、`person_id`にもインデックスがあります。

`person_id`に入るのは、声を登録した人との点数が閾値（`voices.ts`の`OWNER_SCORE`）以上だったときと、「ぬぬい、きいて」の声も合わせて持ち主とわかったときです。次の発話ではNULLです。

- ぬいが話したことと、だれの声かわからなかったこと
- 声を比べていないこと（`listen`で聞いた発話、文字で送った発話、声が短すぎた発話、比べた結果が返事に間に合わなかった発話）
- この列を足した`0018`より前にD1へ移したこと

声の登録を消すと、その人の発話は残り、`person_id`がNULLになります（`ON DELETE SET NULL`）。

## utterance_feelings

相手の発話から読みとった気持ちと、そのときのぬいの気分です。読みとれた発話1つが1行で、間に合わなかった発話や`listen`で聞いた発話には行がありません。長くて分けた発話では、最初の行につきます。だれの気持ちかは、このテーブルには持たず、発話の`person_id`から読めます。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `episode_id`、`seq` | TEXT、INTEGER | 不可 | どの発話か。`utterances`への外部キー |
| `feeling` | TEXT | 不可 | いちばん確率の高かった相手の気持ち |
| `mood` | TEXT | 不可 | いちばん確率の高かったぬいの気分 |
| `brightness` | REAL | 可 | 気持ちの明るさ。1（暗い）から5（明るい）。答えがなければNULL |
| `energy` | REAL | 可 | 元気さ。1（低い）から5（高い）。答えがなければNULL |
| `version` | INTEGER | 不可 | 質問のバージョン。1は、確率を記録する前のもの |
| `probabilities` | TEXT | 可 | すべての選択肢の確率のJSON。`{"feeling": {"うれしい": 0.6, …}, "mood": {…}}`。バージョン1ではNULL |

主キーは（`episode_id`, `seq`）です。確率は、その気持ちだと読んだ確からしさで、気持ちの強さではありません。選択肢はこれから変わり、確率はいつもまとめて読むので、JSONで持ちます。`version`が違う数字どうしは比べられません。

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
| `summary` | TEXT | 不可 | 使っているバージョンの使いみち（`skill_versions.summary`と同じ）。`0006`より前のWorkerが読み書きするので残しています（下の「`skills.summary`を残す理由」） |
| `state` | TEXT | 不可 | `draft`（下書き。返事からは呼べず、ダッシュボードで`trial`か`active`にすると使えます。AIレビューを通ったわざを`draft`で保存するかどうかは`SKILL_CODING_SAVED_STATE`で決めます）、`trial`（ためし中）、`active`（有効）、`stopped`（止めた）のどれか。返事から呼べるのは`trial`と`active` |
| `active_version` | INTEGER | 不可 | 動かすバージョンの番号。`id`と合わせて`skill_versions`（`skill_id`, `number`）への外部キーで、そのわざにない番号は書き込めません |
| `created_at` | INTEGER | 不可 | 作った時刻 |
| `updated_at` | INTEGER | 不可 | 最後に変えた時刻 |
| `deleted_at` | INTEGER | 可 | 消した時刻（`0009`で足しました）。消していなければNULL。消したわざも行とバージョンを残し、ダッシュボードで復活できます。返事からは呼べません |

`skills`と`skill_versions`はたがいに参照しています。新しいわざは、`PRAGMA defer_foreign_keys = true`で始まる1つの`batch`で、2つのテーブルにまとめて書きます。

### `skills.summary`を残す理由

使いみちは`0006`からバージョンごとに`skill_versions.summary`に持ちます。デプロイではD1のマイグレーションをWorkerより先に当てるので、そのあいだは`0006`より前のWorkerが、`skills.summary`を読み書きし、`skill_versions.summary`には空文字を書きます。このため`skills.summary`はしばらく消さず、次のように両方を使います。

- 新しいWorkerは、使いみちを`skills.summary`と`skill_versions.summary`の両方に書きます。前のバージョンにもどすときも、`skills.summary`をそのバージョンの使いみちにします
- 新しいWorkerは、`skill_versions.summary`が空文字のときは`skills.summary`を読みます
- 新しいWorkerは、わざを保存するか前のバージョンにもどす前に、`skill_versions.summary`が空文字のバージョンに、`skills.summary`を書き写します（前のWorkerがそのバージョンについて読んでいた値です）

前のWorkerが同じわざを続けて2回保存すると、1回目のバージョンの使いみちは残らず、あとで`skills.summary`の値で読みます。前のWorkerで前のバージョンにもどしたときは、前のWorkerはこれまでどおり`skills.summary`を変えず、新しいWorkerはもどしたバージョンの使いみちを読みます。

`0006`より前のWorkerがどこにも残っていなくなったら、別のマイグレーションで、空文字の`skill_versions.summary`に`skills.summary`を書き写してから、`skills.summary`を消します。そのマイグレーションを当てる前に、`skills.summary`を読み書きしないWorkerをデプロイしておきます。

## skill_versions

わざのバージョン1つが1行です。前のバージョンにもどせるように、すべて残します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `skill_id` | INTEGER | 不可 | どのわざか。`skills.id`への外部キー |
| `number` | INTEGER | 不可 | わざの中のバージョン番号。1から始まり、同じわざの中では重なりません |
| `summary` | TEXT | 不可 | 使いみち。LLMに見せる1行。バージョンごとに持つので、前のバージョンにもどすと使いみちももどります（`0006`で足しました）。`0006`より前のWorkerが保存したバージョンは空文字で、そのときは`skills.summary`を読みます |
| `source` | TEXT | 不可 | Rubyのソース |
| `args` | TEXT | 可 | わざを動かすときに渡せる引数のJSON（`[{"name","type","description"}]`。`0011`で足しました）。引数がなければNULL。バージョンごとに持つので、前のバージョンにもどすと引数ももどります |
| `seconds` | INTEGER | 不可 | 動く秒数のめやす。`say`や`listen`などでぬいを待つ時間は入れません。ぬいは、待った時間を除いてこの1.5倍と10秒をこえたわざを止めます |
| `note` | TEXT | 可 | 保存するときに書いたメモ。コーディングエージェントがつくったバージョンは、作業フォルダの`notes.md` |
| `review` | TEXT | 可 | このバージョンを通したAIレビューのJSON（`skill_coding_job_reviews.review`と同じ形）。ダッシュボードで保存したバージョンはNULL |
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

## skill_runs

わざをぬいで動かした結果です。わざを動かしたコード1つにつき、わざごとに1行です。コードの中で同じわざを何回動かしても1行です。ぬいが`skill.ended`で知らせたときに書きます（[rpc.md](rpc.md#メソッド)）。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `version_id` | INTEGER | 不可 | どのバージョンか。`skill_versions.id`への外部キー。同じコードのバージョンが2つ以上あれば、使用中のもの、なければいちばん新しいもの |
| `result` | TEXT | 不可 | `done`（最後まで動いたか、`think`でサーバーに話を渡して終わった）、`error`（例外）、`timeout`（時間切れ）、`stopped`（途中で止めた）のどれか |
| `error` | TEXT | 可 | 例外のメッセージ。300文字まで（ぬいが切ります）。例外がなければNULL |
| `ms` | INTEGER | 不可 | コードがそのわざをはじめて動かしてから、最後に終わるまでの時間（ミリ秒）。話したり聞いたりしていた時間も入ります |
| `at` | INTEGER | 不可 | サーバーが受けとった時刻 |

（`version_id`, `at`）にインデックスがあります。バージョンを消すと、結果も消えます。

## skill_proposals

ぬいが返事でつくると提案したわざが、1つ1行です。ぬいがつくってよいか聞き、相手が「いいよ」と答えて提案が承諾されると、`accepted_at`が入ります。くわしい流れは[server/README.mdの「わざをつくる」](../server/README.md#わざをつくる)にあります。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | 主キー。ランダムなUUID。LLMには見せません |
| `nui_id` | TEXT | 不可 | どのぬいの提案か。`skills.nui_id`と同じく、証明書なしでつないだぬいは空文字 |
| `name` | TEXT | 不可 | つくるわざの名前。ひらがなだけ。もうあるわざをつくりなおすなら、そのわざの名前 |
| `summary` | TEXT | 不可 | わざの使いみちを1行で |
| `request` | TEXT | 不可 | コーディングエージェントが読む、頼まれたことの詳しい説明 |
| `created_at` | INTEGER | 不可 | 提案した時刻 |
| `accepted_at` | INTEGER | 可 | 提案が承諾された（`skill.accept_proposal`が通った）時刻。まだならNULL |
| `skill_id` | INTEGER | 可 | つくりなおすわざ（`0010`で足しました）。`skills.id`への外部キーで、新しいわざならNULL。承諾するときに、`name`のわざがこれと違えば（聞いたあとに保存・復活・削除されていれば）、承諾しません |

インデックス`skill_proposals_by_nui`（`nui_id`, `created_at`）は、1体のぬいの新しい提案を読むためのものです。

## skill_coding_jobs

わざをつくったり、もうあるわざをつくりなおしたりする仕事（わざのコーディングジョブ）が、1つ1行です。1体のぬいで終わっていないコーディングジョブ（`state`が`queued`、`waiting_owner`、`running`、`reviewing`）は、1つまでです。入れてから1時間たっても終わっていないコーディングジョブは、止まったものとみなします。そのぬいは新しい提案を承諾でき、承諾と同じトランザクションで、止まったコーディングジョブを`failed`にし、`ended_at`に承諾の時刻を、`result`に`{"kind":"stuck"}`を入れます。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | 主キー。ランダムなUUID |
| `nui_id` | TEXT | 不可 | どのぬいのコーディングジョブか |
| `skill_proposal_id` | TEXT | 可 | つくる提案。`skill_proposals.id`への外部キーで、1つの提案にコーディングジョブは1つまで（`UNIQUE`）。提案を消すとNULL |
| `kind` | TEXT | 不可 | `create`（新しくつくる）か`repair`（`skill_id`のわざをつくりなおす） |
| `state` | TEXT | 不可 | `queued`（待ち）、`waiting_owner`（答え待ち）、`running`（つくっている）、`reviewing`（レビュー中）、`done`（できた）、`failed`（失敗）、`needs_part`（部品が足りない）、`stopped`（止めた）のどれか |
| `name` | TEXT | 不可 | わざの名前 |
| `request` | TEXT | 不可 | つくること、または直すこと |
| `skill_id` | INTEGER | 可 | 保存した、またはつくりなおすわざ。`skills.id`への外部キーで、わざを消すとNULL |
| `turns` | INTEGER | 不可 | LLMのターンの数 |
| `usd` | REAL | 不可 | LLMにかかった費用（米ドル） |
| `created_at` | INTEGER | 不可 | コーディングジョブを入れた時刻 |
| `ended_at` | INTEGER | 可 | 終わった時刻。終わっていなければNULL |
| `result` | TEXT | 可 | 結果の説明。ダッシュボードと完了通知に使います |
| `doing` | TEXT | 可 | `running`のコーディングジョブがいま呼んでいる、または書いているツールのJSON（`{"name", "arguments"}`。`arguments`は、わかっている分だけのことがあります）。ダッシュボードに出すためのもので、LLMが考えている間とターンを保存したあとはNULL |

インデックス`skill_coding_jobs_by_nui`（`nui_id`, `created_at`）は、1体のぬいのコーディングジョブを新しい順に読むためのものです。

## skill_coding_job_files

コーディングジョブの作業フォルダのファイルが、1つ1行です。コーディングエージェントが書き、わざとして保存するまで、ぬいには届きません。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブか。`skill_coding_jobs.id`への外部キー |
| `path` | TEXT | 不可 | `skill.rb`、`notes.md`、`scenarios/<名前>.json`、`data/<名前>.txt`（`.json`、`.csv`）のどれか |
| `content` | TEXT | 不可 | ファイルの内容。UTF-8のバイト数で、1つ64KB、コーディングジョブ全体で256KBまで（D1の`length(CAST(content AS BLOB))`と同じ数え方） |
| `updated_at` | INTEGER | 不可 | 最後に書いた時刻 |

主キーは（`skill_coding_job_id`, `path`）です。コーディングジョブを消すと、ファイルも消えます。

## skill_coding_job_turns

コーディングエージェントのLLMの1ターンが、1つ1行です。LLMの返事1つと、その返事で呼んだツールの結果を持ちます。次のターンは、この行の`response_id`の続きとして、`outputs`をLLMに渡します。同じターンをやり直したときは、同じ行を書き直します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブか。`skill_coding_jobs.id`への外部キー |
| `n` | INTEGER | 不可 | コーディングジョブの中のターンの番号。1から始まります |
| `response_id` | TEXT | 不可 | OpenAIのResponses APIの返事のID |
| `calls` | TEXT | 不可 | 呼んだツールのJSON（`[{"id","name","arguments"}]`） |
| `outputs` | TEXT | 不可 | ツールの結果のJSON（`[{"id","output"}]`）。`calls`と同じ順番 |
| `usd` | REAL | 不可 | このターンの費用（米ドル） |
| `outcome` | TEXT | 不可 | このターンの結果のJSON。続けるなら`{"kind":"continue"}`、`submit`でわざを出したら`submitted`、`needs_part`で足りない部品を伝えたら`needs_part`。わざを出したあとはレビューに進み、足りない部品を伝えたらコーディングジョブは終わります。それより後の呼び出しは実行しません |
| `simulations` | INTEGER | 不可 | このターンでシミュレーターを動かした回数。シミュレーターを動かす前に断った`simulate`や、実行しなかった`simulate`は数えません |
| `at` | INTEGER | 不可 | 記録した時刻 |
| `searches` | INTEGER | 不可 | このターンでLLMがウェブを検索した回数（既定は0）。1つのコーディングジョブで5回までにするために数えます |
| `fetches` | INTEGER | 不可 | このターンで`fetch_page`、`github_files`、`github_read`、`github_search`がリクエストを送った呼び出しの回数（既定は0）。ページやファイルが返らなかったものも数えます。引数を断ってリクエストを送らなかったものと、実行しなかったものは数えません |

主キーは（`skill_coding_job_id`, `n`）です。コーディングジョブを消すと、ターンも消えます。

## skill_coding_job_calls

外にリクエストを送るツール（`simulate`、`submit`、`fetch_page`、`github_`で始まるツール）の1回の呼び出しの結果が、1つ1行です。ツールが動いたらすぐに書き、ターンを`skill_coding_job_turns`に保存するバッチで消します。ターンの保存に失敗してそのターンをやり直すときは、ここにある結果を使い、シミュレーターやページの取得をもう一度動かしません。ファイルを読み書きするツールは、やり直しても同じ結果になるので残しません。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブか。`skill_coding_jobs.id`への外部キー |
| `n` | INTEGER | 不可 | ターンの番号 |
| `call_id` | TEXT | 不可 | LLMの返事の中の、ツールの呼び出しのID |
| `result` | TEXT | 不可 | ツールが返したもののJSON（`server/src/jobs/skill-coding/tools.ts`の`ToolResult`） |
| `at` | INTEGER | 不可 | 書いた時刻 |

主キーは（`skill_coding_job_id`, `n`, `call_id`）です。コーディングジョブを消すと、これも消えます。

## skill_coding_job_reviews

コーディングエージェントが`submit`したわざの、AIレビュー1回が1行です。`fix`は2回までで、そのたびにコーディングエージェントが直して、もう一度`submit`します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブか。`skill_coding_jobs.id`への外部キー |
| `n` | INTEGER | 不可 | コーディングジョブの中のレビューの番号。1から始まります |
| `verdict` | TEXT | 可 | `pass`（通す）、`fix`（直させる）、`reject`（コーディングジョブを終える）。`pass`でも、`checks`に`false`があれば`fix`にして入れます。レビュアーが判定を返さなかった（拒否した、途中で切れたなど）ときはNULLで、コーディングジョブを`failed`（`no_verdict`）で終えます |
| `review` | TEXT | 不可 | レビュアーが返したJSON（`{"verdict","reasons","checks"}`）。判定がなかったときは、レビュアーが言ったこと（`{"why"}`） |
| `applied` | INTEGER | 不可 | レビューの結果をコーディングジョブに反映したら1（判定なしで失敗にした場合も含みます）。レビュアーが答えるまでにコーディングジョブが終わっていた（止められた、止まったとみなされた）ら0で、費用だけを記録し、コーディングジョブの状態は変えず、わざも保存しません |
| `usd` | REAL | 不可 | このレビューの費用（米ドル）。`skill_coding_jobs.usd`には、ターンとレビューの費用の合計が入ります。`applied`が0のレビューの費用も入ります |
| `at` | INTEGER | 不可 | 記録した時刻 |

主キーは（`skill_coding_job_id`, `n`）です。コーディングジョブを消すと、レビューも消えます。

## skill_coding_job_traces

コーディングエージェントとレビュアーのLLMが、なぜそう決めたか、何を渡されていたかの記録です。わざづくりを改善するための資料で、LLMの返事1回が1行です。コーディングジョブはこのテーブルを読まないので、書けなくてもログに残すだけで続けます。30日を過ぎた行は、次の記録を書くバッチで消します（`TRACE_DAYS`）。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブか。`skill_coding_jobs.id`への外部キー |
| `role` | TEXT | 不可 | `agent`（コーディングエージェント）か`reviewer`（レビュアー） |
| `n` | INTEGER | 不可 | `agent`なら`skill_coding_job_turns.n`、`reviewer`なら`skill_coding_job_reviews.n`と同じ番号。LLMに聞き直したときは、使った最後の返事で書き直します |
| `model` | TEXT | 不可 | モデル |
| `effort` | TEXT | 可 | 考える深さ（`reasoning.effort`）。指定しなければNULL |
| `prompt_id` | TEXT | 不可 | 渡した指示とツール。`skill_coding_prompts.id`への外部キー |
| `input` | TEXT | 可 | 指示のほかに渡した内容。前のターンのツールの結果だけを渡したターンはNULL（`skill_coding_job_turns.outputs`にあります） |
| `thinking` | TEXT | 可 | 考えたことの要約（OpenAIの`reasoning.summary`）。考えたことの全文は、OpenAIが返しません。要約がなければNULL |
| `said` | TEXT | 可 | ツールの呼び出しのほかに書いた文。レビュアーでは判定のJSON |
| `searches` | TEXT | 不可 | ウェブ検索の検索語や開いたページのJSON配列 |
| `input_tokens`、`cached_tokens`、`output_tokens`、`reasoning_tokens` | INTEGER | 可 | トークン数。`cached_tokens`は入力のうちキャッシュから読んだ分、`reasoning_tokens`は出力のうち考えるのに使った分 |
| `ms` | INTEGER | 不可 | LLMの返事にかかった時間（ミリ秒） |
| `at` | INTEGER | 不可 | 記録した時刻 |

主キーは（`skill_coding_job_id`, `role`, `n`）で、`at`にインデックスがあります。`input`、`thinking`、`said`は40万文字で切ります。コーディングジョブを消すと、記録も消えます。

## skill_coding_prompts

LLMに渡した指示とツールの定義です。同じ内容は1行にまとめるので、`prompt_id`が同じ記録は、同じプロンプトで動いています。どの記録からも使われなくなった行は、記録を消すバッチで消します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | 主キー。`prompt`のSHA-256 |
| `prompt` | TEXT | 不可 | 指示とツールのJSON（`{"instructions","tools"}`） |
| `created_at` | INTEGER | 不可 | はじめて使った時刻 |

## skill_coding_job_questions

コーディングエージェントが、つくっている途中に`ask_question`で持ち主に聞いた質問が、1つ1行です。ぬいが声で聞きます。答えを待つ間、コーディングジョブは`waiting_owner`です。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | 主キー。ランダムなUUID。LLMには見せません |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブか。`skill_coding_jobs.id`への外部キー |
| `n` | INTEGER | 不可 | 聞いたターン。1つのターンに質問は1つまで（`skill_coding_job_id`との組で重なりません） |
| `question` | TEXT | 不可 | ぬいが言う質問 |
| `choices` | TEXT | 不可 | 答えの候補のJSON配列。1つめは、答えがないときに決めるもの |
| `created_at` | INTEGER | 不可 | 質問した時刻。`closed_at`までの時間は、コーディングジョブの上限の15分に数えません |
| `asked` | INTEGER | 不可 | 質問をぬいに渡した回数 |
| `asked_at` | INTEGER | 可 | 最後に渡した時刻。まだならNULL |
| `answer` | TEXT | 可 | 答え。候補のどれかか、聞きとったそのままの文。答えがなければNULL |
| `answered_at` | INTEGER | 可 | ぬいが、答えか、答えがなかったことを伝えた時刻。伝えていなければNULL |
| `closed_at` | INTEGER | 可 | コーディングジョブが待つのをやめた時刻。答えがないまま終えたときも入ります。待っている間はNULL |

コーディングジョブを消すと、質問も消えます。

## skill_coding_job_notices

コーディングジョブが終わったことを、ぬいが伝える完了通知です。1つのコーディングジョブに1つです。ぬいが確かめたとき（`skill.coding_job_news`）はその返事に入れ、それより先に話しかけられたら、次の返事（`talk`、`think`、`/v1/text`）で、セリフの頭に足し、そのセリフを入れたフレーム（ぬいRPCの`talk.speech`か結果）や返事を送れたら`sent_at`を入れます。セリフと合わせて1023バイトに収まらない完了通知は、次の返事にまわします。

セリフはここに保存しません。伝えるときに、コーディングジョブの`name`と`result`、それに今のわざの状態から選びます。できたわざが持ち主の確認待ち（`draft`）ならそう伝え、ほかの状態なら、できたことだけを伝えます。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | TEXT | 不可 | 主キー。ランダムなUUID |
| `nui_id` | TEXT | 不可 | 伝えるぬい。`skill_coding_jobs.nui_id`と同じ |
| `skill_coding_job_id` | TEXT | 不可 | どのコーディングジョブの完了通知か。`skill_coding_jobs.id`への外部キーで、重なりません |
| `created_at` | INTEGER | 不可 | コーディングジョブが終わった時刻 |
| `sent_at` | INTEGER | 可 | 完了通知を入れたセリフを送った時刻。送るまではNULL |

（`nui_id`, `sent_at`）にインデックスがあります。コーディングジョブを消すと、完了通知も消えます。次の提案の承諾で止まったとみなして終えたコーディングジョブ（`result`が`{"kind":"stuck"}`）には、承諾と同じトランザクションで完了通知を入れ、失敗したことを伝えます。持ち主がダッシュボードで止めたコーディングジョブには、完了通知を作りません。

## speaker_identification_people

話者推定のために声を登録した人が、1人1行です。ダッシュボードで名前を入れて登録した人だけが入ります。どのぬいで登録しても、すべてのぬいで共通です。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `name` | TEXT | 不可 | 名前。重なりません |
| `created_at` | INTEGER | 不可 | はじめて登録した時刻 |
| `owner` | INTEGER | 不可 | ぬいが「マスター」と呼ぶ持ち主なら1、ほかの人は0。1の人は多くても1人（`People.setOwner`が、ほかの人を0にする） |

人を消すと、声の特徴と、続いている登録も消えます。その人の発話は残り、だれが話したか（`utterances.person_id`）だけが消えます。もとにもどせるようには残しません。

## speaker_identification_voices

登録のときに復唱した文1つにつき1行です。録音は残さず、[speaker-identification/](../speaker-identification/README.md)のWorkerが計算した声の特徴だけを残します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `person_id` | INTEGER | 不可 | だれの声か。`speaker_identification_people.id`への外部キー |
| `voice` | BLOB | 不可 | 声の特徴。長さ1に正規化した192個の32ビット浮動小数点数（リトルエンディアン、768バイト） |
| `at` | INTEGER | 不可 | 保存した時刻 |

`person_id`にインデックスがあります。1人の発言を平均せずに残すのは、あとから声を足しても、すべての発言から計算し直せるようにするためです。声の特徴を計算するモデルや前処理を変えたときは、前の特徴とは比べられないので、このテーブルを空にして登録し直します。

## speaker_identification_registrations

続いている登録が、ぬい1体につき1行です。ダッシュボードで登録をはじめると入り、必要な数の発言がそろうか、途中でやめると消えます。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `nui_id` | TEXT | 不可 | 主キー。話しかけるぬい。`skills.nui_id`と同じく、証明書なしでつないだぬいは空文字 |
| `person_id` | INTEGER | 不可 | だれの声を登録しているか。`speaker_identification_people.id`への外部キー |
| `started_at` | INTEGER | 不可 | はじめた時刻。10分たつと、行が残っていても終わったとみなします |
| `repeating_at` | INTEGER | 可 | ぬいが復唱する文を最後に言いはじめた時刻。これより前に聞きはじめた発言は、ほかのコードへの答えなので使いません。まだならNULL |
| `kept` | INTEGER | 不可 | 声の特徴を残した発言の数 |
| `too_short` | INTEGER | 不可 | 声が短くて使えなかった発言の数 |

`person_id`にインデックスがあります。

## wiki_pages

会話と、わざをつくるときのメモを、LLMがまとめたページです。1ページが1行です。本文は`wiki_page_versions`にあります。まとめ方は、[server/README.mdの「Wikiにまとめる」](../server/README.md#wikiにまとめる)に書いています。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `id` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `nui_id` | TEXT | 不可 | どのぬいの記憶か。`skills.nui_id`と同じく、証明書なしでつないだぬいは空文字 |
| `kind` | TEXT | 不可 | 何をもとに書いたページか。`topic`（会話に出てきたこと）、`research`（わざをつくるときに調べたこと）、`schedule`（日付が決まっていること）のどれか。ページを移しても変わりません |
| `directory` | TEXT | 不可 | 置いてあるディレクトリ。`しらべたこと/天文`のように「/」でつなぎます。ページのないディレクトリはありません |
| `title` | TEXT | 不可 | 題名。ディレクトリがちがっても、同じぬいのページの中で重なりません。スケジュールは`2026-08-25`のような日付 |
| `summary` | TEXT | 不可 | なんのページかの1行の説明。ページの一覧に使います |
| `created_at`、`updated_at` | INTEGER | 不可 | つくった時刻と、最後に変えた時刻 |
| `tidied_at` | INTEGER | 可 | 会話から最後に書いたあとで、整理した時刻。まだなら`NULL`。使うのは`topic`のページだけ |

ページを消すと、別の呼び名、すべてのバージョン、もとの記録とのつながりも消えます。できごとをすべて消すときは、`research`のほかのページも同じトランザクションで消します。前のバージョンにも、消した会話の内容が残るためです。

## wiki_page_names

ページの別の呼び名が、1つ1行です。ページを探すときと、`[[呼び名]]`のリンクに使います。主キーは（`page_id`, `name`）です。

## wiki_page_versions

ページの本文が、変えるたびに1行増えます。`number`がいちばん大きい行が、いまの本文です。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `page_id` | INTEGER | 不可 | どのページか。`wiki_pages.id`への外部キー |
| `number` | INTEGER | 不可 | ページの中で1から数えたバージョン |
| `body` | TEXT | 不可 | 本文のMarkdown。`[会話12]`と`[わざづくり3]`は出典で、数字は`wiki_episodes`と`wiki_coding_jobs`の`number`。`[[きなこ]]`は、その題名か呼び名のページへのリンク |
| `written_by` | TEXT | 不可 | 書いたのがLLMなら`nui`、持ち主なら`owner` |
| `created_at` | INTEGER | 不可 | 書いた時刻 |

主キーは（`page_id`, `number`）です。

## wiki_episodesとwiki_coding_jobs

Wikiにまとめるできごとと、コーディングジョブが、1つ1行です。UUIDのままではLLMが書きまちがえやすいので、ページの中で出典を示すための短い番号をつけます。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `number` | INTEGER | 不可 | 主キー。自動で振る番号 |
| `episode_id`、`skill_coding_job_id` | TEXT | 不可 | どのできごとか、どのコーディングジョブか。`episodes.id`、`skill_coding_jobs.id`への外部キーで、重なりません |
| `read_at` | INTEGER | 可 | ページにまとめた時刻。まだならNULL |

まとめたページと`read_at`は、1つのトランザクションで書きます。途中で失敗すれば、次のときに同じ記録を読みなおします。できごとやコーディングジョブを消すと、この行も消えます。

## wiki_page_episodesとwiki_page_coding_jobs

ページが、どの記録をもとに書かれたかです。1つのページと1つの記録の組が1行です。前のバージョンだけが使った記録も残します。

| 列 | 型 | NULL | 内容 |
| --- | --- | --- | --- |
| `page_id` | INTEGER | 不可 | どのページか。`wiki_pages.id`への外部キー |
| `episode_number`、`coding_job_number` | INTEGER | 不可 | もとの記録。`wiki_episodes.number`、`wiki_coding_jobs.number`への外部キー |

2つの列の組が主キーです。記録からページを探すために、`episode_number`と`coding_job_number`にもインデックスがあります。

## 順番と、長い内容の分け方

`seq`は1から始まり、`utterances`と`programs`を通して数えます。2つのテーブルを合わせて`seq`で並べると、起きた順になります。片方のテーブルだけを見ると、番号は飛びます。

D1の1行に入るのは2,000,000バイトまでです。長い発話やコードは、続きを次の`seq`の行に入れます。分けた行は`at`が同じなので、`seq`の順につなぐと元の内容に戻ります。

## テーブルを読み書きするコード

SQLは、次のファイルに置きます。コーディングジョブの状態は`SkillCodingJob`のメソッドだけで変え、ほかのファイルには`skill_coding_jobs`を変えるSQLを書きません。1つのトランザクションでほかのテーブルも変えるときは、メソッドが文（`D1PreparedStatement`）を返し、呼ぶ側が1つの`batch`にまとめます。

| テーブル | ファイル（`server/src/`からのパス） |
|---|---|
| `episodes`、`utterances`、`utterance_feelings`、`programs` | `models/memory/episodes.ts`（書く）、`models/memory/search.ts`（読む） |
| `skills`、`skill_versions`、`skill_codes`、`skill_runs` | `models/skills/nui-skills.ts`（ぬいのわざを探す、保存する）、`models/skills/skill.ts`（わざ1つを読む、変える）、`models/skills/rows.ts`（2つが使うSQLの部品） |
| `skill_proposals` | `models/skills/proposal-store.ts` |
| `skill_coding_jobs`、`skill_coding_job_turns`、`skill_coding_job_calls`、`skill_coding_job_reviews`、`skill_coding_job_questions` | `models/skill-coding-job/job.ts` |
| `skill_coding_job_files` | `models/skill-coding-job/files.ts` |
| `skill_coding_job_traces`、`skill_coding_prompts` | `models/skill-coding-job/traces.ts` |
| `skill_coding_job_notices` | `models/skill-coding-job/notices.ts` |
| `speaker_identification_people` | `models/speaker-identification/people.ts` |
| `speaker_identification_voices`、`speaker_identification_registrations` | `models/speaker-identification/registrations.ts`（`people.ts`も発言を数えるために、`voices.ts`も声を比べるために読む） |
| `wiki_pages`、`wiki_page_names`、`wiki_page_versions`、`wiki_page_episodes`、`wiki_page_coding_jobs` | `models/wiki/nui-wiki.ts` |
| `wiki_episodes`、`wiki_coding_jobs` | `models/wiki/records.ts`（番号を振る、読む）、`models/wiki/nui-wiki.ts`（ページといっしょに`read_at`を書く） |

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

つくったわざのバージョンごとに、AIレビューの回数と、ぬいで動かした結果を並べます。

```sql
SELECT s.name, v.number,
  (SELECT count(*) FROM skill_coding_job_reviews r WHERE r.skill_coding_job_id = j.id) AS reviews,
  (SELECT count(*) FROM skill_runs r WHERE r.version_id = v.id AND r.result = 'done') AS done,
  (SELECT count(*) FROM skill_runs r WHERE r.version_id = v.id AND r.result IN ('error', 'timeout')) AS failed
FROM skill_coding_jobs j
JOIN skills s ON s.id = j.skill_id
JOIN skill_versions v ON v.skill_id = s.id AND v.number = json_extract(j.result, '$.version')
WHERE j.state = 'done'
ORDER BY j.ended_at DESC;
```

コーディングエージェントが、どのプロンプトで何を考えたかを、ターンの順に読みます。

```sql
SELECT n, substr(prompt_id, 1, 8) AS prompt, thinking, reasoning_tokens, ms
FROM skill_coding_job_traces
WHERE skill_coding_job_id = ?1 AND role = 'agent'
ORDER BY n;
```

## スキーマを変えるとき

1. `server/migrations/`に、次の番号のSQLファイルを足します。デプロイしたあとのファイルは書きかえません。適用ずみのファイルは、もう一度は実行されないためです。
2. この文書の図と表を合わせて直します。
3. `cd server && pnpm test`を実行します。テストは`server/migrations/`のSQLでテーブルを作ります。

本番へは、`pnpm run deploy`がWorkerをデプロイする前に適用します。
