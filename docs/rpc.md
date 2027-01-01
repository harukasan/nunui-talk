# ぬいRPC

ぬいRPCは、ぬいとサーバーが1本のWebSocketの上で、名前つきの呼び出しを送り合うためのプロトコルです。JSON-RPC 2.0の形を借り、`jsonrpc`メンバーをなくし、バイナリを運べるようにしています。

ぬいがサーバーを呼び出すときは、すべてぬいRPCを使います。続けて呼び出す間は1本の接続を使い回し、呼び出しごとにTLSの接続を張り直さずにすみます。

この文書は、ぬいRPCの仕様です。サーバーの実装は`server/src/rpc/`、手元で試す道具は`tools/rpc.mjs`です。

## つなぎ方

エンドポイントは`GET /v1/rpc?v=1`のWebSocketです。クライアント証明書の確認は、ほかのデバイス用のエンドポイントと同じです。

- `v`はぬいRPCのバージョンです。サーバーが知らないバージョンなら、WebSocketにせず、400と`{"error":"unsupported rpc version","supported":[1]}`を返します。
- 知らないクエリは無視します。
- つないだあとにあいさつのメッセージはありません。最初のフレームから呼び出しを送れます。

## テキストのフレーム

テキストのフレーム1つが、JSONのオブジェクト1つです。まとめ送り（配列）はありません。

| 種類 | 形 | 見分け方 |
|---|---|---|
| 呼び出し | `{"id":1,"method":"ask","params":{"question":"…"}}` | `method`と`id`がある |
| おしらせ（返事なし） | `{"method":"said","params":{"said":["…"]}}` | `method`があり`id`がない |
| 返事 | `{"id":1,"result":{"answer":"…"}}` | `method`がなく`id`がある |
| 失敗 | `{"id":1,"error":"not_found","message":"…"}` | `error`がある |

- `params`と`result`は省けます。`{"id":5}`は「結果なしで成功」です。`params`を書くときはオブジェクトにします。
- `id`は正の整数です。ぬいが出す呼び出しは奇数（1, 3, 5…）、サーバーが出す呼び出しは偶数（2, 4, 6…）で、接続ごとに1からやり直します。
- `error`は短い名前で、`unknown_method`、`bad_params`、`not_found`、`too_large`、`busy`、`failed`の6つから選びます。`message`は人が読む説明で、省けます。
- JSONとして読めないフレーム、`method`も`id`もないフレームは、ログに残して捨てます。接続は切りません。
- 知らない名前のおしらせは捨てます。知らない名前の呼び出しには`unknown_method`を返します。
- おしらせで送るメソッド（下の表で「おしらせ」と書いたもの）は、おしらせとしてだけ受けます。`id`をつけて呼んだら`unknown_method`です。ほかのメソッドをおしらせで送っても、動かさずに捨てます。

## バイナリの添付

呼び出しか返事に添付をつけるときは、次のどちらか1つを書きます。

- 全部の長さがわかっているときは`"bytes":1234`（0以上の整数）
- 長さがまだわからない流しこみのときは`"stream":true`（`true`だけ）

そのあとのバイナリのフレームが、その添付になります。両方を書いた呼び出しや、型がちがう呼び出しには`bad_params`を返します。おしらせには添付をつけられません。

- バイナリのフレームに印はつけません。同じ向きで最後に開いた添付のものです。1フレームは4096バイトまでです。こえるフレームが来たら、受ける側はその添付を`cancel`し、そのフレームの中身は使いません。
- 同じ向きに開ける添付は、同時に1つだけです。開いている間に同じ向きで次の添付つきの呼び出しを送ったら、受けた側は`busy`を返します。バイナリのフレームはどちらのものか見分けられないので、受けた側は開いていた添付も`cancel`します。ほかの理由で添付つきの呼び出しを断るときも同じです。
- 添付の間にも、添付のないテキストのフレームは自由にはさめます。
- 長さがわかっている添付は、そのバイト数を受けたら終わりです。
- 長さがわからない添付は、送る側のおしらせ`{"method":"end","params":{"id":1,"why":"tap"}}`で終わります。`why`は省けます。
- 受ける側がもう要らなくなったら、おしらせ`{"method":"cancel","params":{"id":1}}`を送ります。送る側はすぐに止めて`end`を返します。受ける側は、その`end`が来るまでのバイナリを捨てます。
- 呼び出しが添付を最後まで受けずに返事をするときは、返事の前に`cancel`を送ります。
- 添付つきの呼び出しを`bad_params`、`unknown_method`、`busy`で断るときも、返事の前に`cancel`を送ります。
- メソッドがまだ読みはじめていない添付は、サーバーが256KiBまでためます。こえたら`cancel`します。
- 開いている添付がないときに来たバイナリは、ログに残して捨てます。

## メソッド

ぬいからサーバーへの呼び出しです。サーバーからぬいへの呼び出しは、まだありません。

| メソッド | params | 添付 | 途中のおしらせ（サーバーから） | result |
|---|---|---|---|---|
| `ping` | なし | なし | なし | なし |
| `talk` | `rate`、`stopped`、`started_by`、`wake_word_bytes`、`pr`（どれも省ける） | `stream: true`（マイクのPCM） | `cancel`、`talk.heard`、`talk.speech` | `transcript`、`speech`、`skill`、`code`、`seconds`、`stop`、`skills`（省くことがある） |
| `think` | `text`、`stopped`、`pr`（`text`のほかは省ける） | なし | `talk.heard`、`talk.speech` | `talk`と同じ |
| `hear` | `rate`、`choices`、`mode`、`start`、`said`（どれも省ける） | `stream: true` | `cancel` | `transcript`と、`choice`、`number`、`word`のどれか |
| `ask` | `question` | なし | なし | `answer`（なければ`null`） |
| `web_search` | `question`、`fields`、`count`、`no_repeat`（`question`のほかは省ける） | なし | なし | `items`（見つかったものの配列。なければ`null`） |
| `fix` | `transcript`、`code`、`error` | なし | なし | `talk`と同じ |
| `said`（おしらせ） | `said`（文字列の配列） | なし | なし | 返事なし |
| `skill.started`（おしらせ） | `id`（わざのコードのID）、`name`（わざの名前） | なし | なし | 返事なし |
| `skill.ended`（おしらせ） | `id`、`name`（`skill.started`と同じ）、`result`、`ms`、`error`（省くことがある） | なし | なし | 返事なし |
| `code.get` | `id`（わざのコードのID） | 返事に`bytes`（mrb） | なし | `picoruby`（コンパイルしたPicoRubyのリビジョン） |
| `skill.accept_proposal` | `id`（わざをつくる提案のID） | なし | なし | `accepted`（コーディングジョブを入れたら`true`） |
| `skill.check_proposal` | `id`（わざをつくる提案のID） | なし | なし | `speech`（つくっているかを伝えるセリフ。なければ`null`）、`working`（つくっていれば`true`） |
| `skill.delete` | `name`（わざの名前） | なし | なし | `deleted`（わざを消したら`true`） |
| `skill.coding_job_news` | なし | なし | なし | `speech`（完了通知のセリフ。なければ`null`）、`code`（質問するコード。なければ`null`）、`seconds`（コードが動く秒数。なければ`null`）、`working`（終わっていないコーディングジョブがあれば`true`） |
| `skill.answer_question` | `id`（質問のID）、`answer`（答え。なければ`null`） | なし | なし | `accepted`（答えを待っていたら`true`） |

- `params`の値の制約（長さの上限、`choices`と`mode`は同時に使えない、など）は、`server/src/schema.ts`の`TalkParams`、`ThinkParams`、`HearParams`、`AskRequest`、`WebSearchRequest`、`FixRequest`、`SaidRequest`、`SkillEndedParams`のとおりです。合わないときは`bad_params`を返します。
- `rate`はPCMのサンプリング周波数で、8000から48000までの整数です。省くと16000です。範囲の外は`bad_params`です。PCMは16bit、リトルエンディアン、モノラルです。
- `talk.heard`は`{"id":1,"turn":"<ターンのid>"}`、`talk.speech`は`{"id":1,"speech":"…"}`です。`talk.heard`は話を聞きとれたこと、`talk.speech`はコードより先にできたセリフを伝えます。
- `stopped`は、タップで途中で止めた前のターンのidです。64文字までです。
- `started_by`は、会話を始めたきっかけで、`tap`（頭のタップ）か`wake_word`（ウェイクワード）です。サーバーはログと会話の記録（`startedBy`）に残します。呼ばれていないのに聞きはじめた回数を、きっかけごとに調べるためです。
- `wake_word_bytes`は、送る音の初めの何バイトがウェイクワードの音かです。0から96000までの偶数で、省くと0です。サーバーはこの部分を、だれの声かを見分けるときにだけ使い（[server/README.mdの「声の登録」](../server/README.md#声の登録)）、文字起こしと話の終わりの検出には渡しません。
- `think`は、コードが聞いたことを`think`で渡したときの呼び出しです。音のない`talk`として返事をします。
- `pr`は、ぬいのPicoRubyのリビジョンです。ぬいは`RUBY_DESCRIPTION`にある短い形（7桁以上の16進数）を送ります。
- `pr`がサーバーの`mrbc`のリビジョン（`server/src/vendor/PICORUBY_REVISION`）の先頭と同じぬいは、わざを自分で持ち、`Skill.run("名前")`で動かせるものとして扱います（[わざを持つぬいへの返事](#わざを持つぬいへの返事)）。
- 返事でわざづくりを提案することがあります（[server/README.mdの「わざをつくる」](../server/README.md#わざをつくる)）。
- ファームウェアは、デバイスAPIの番号`api`も送ります。サーバーは使いません。サーバーとファームウェアは、同じコミットのものを組み合わせる前提です。
- `skill.accept_proposal`は、サーバーが書いた確認のコードが、相手の「いいよ」のあとで呼びます。IDは64文字までで、空なら`bad_params`です。承諾できない提案（ないか、ほかのぬいの提案か、2分より前の提案か、承諾ずみでコーディングジョブが終わった提案か、聞いたあとに同じ名前のわざが保存・復活・削除された提案）と、ぬいにほかのコーディングジョブが動いているときは`accepted`が`false`です。返事が届く前に接続が切れても、サーバーは承諾の処理を終わりまで進めます。ぬいが同じIDで呼び直すと、そのコーディングジョブが終わっていなければ、2つめは入れずに`true`を返します。
- `skill.check_proposal`は、`skill.accept_proposal`の返事を受けとれなかったぬいが、つくりはじめられたかをあとで確かめるために呼びます。サーバーは、承諾が届いていなければ、ここで承諾します（承諾できる条件は同じです）。つくっていれば、つくりはじめたことを伝えるセリフと`working: true`を、つくれなければ、つくれていないことを伝えるセリフと`working: false`を返します。コーディングジョブがもう終わっていれば`speech`は`null`で、結果は完了通知で伝わります。
- `skill.delete`は、サーバーが書いた確認のコードが、相手の「いいよ」のあとで呼びます。名前は100文字までで、空なら`bad_params`です。返事から呼べるわざ（有効とためし中）にその名前がないときと、そのわざをつくりなおしているときは、`deleted`が`false`です。消したわざは、ダッシュボードで復活できます（[server/README.mdの「わざを消す」](../server/README.md#わざを消す)）。
- `web_search`は、コードの`web_search`が呼びます。`fields`は項目の名前と説明のオブジェクト（1から8個）で、`items`の各要素は、同じ名前に、ぬいが読めるひらがなと数字の文字列を入れたオブジェクトです。`fields`を省くと、`items`は`{"answer":"…"}`の1つだけです。`count`は1から5で、省くと1です。`no_repeat`が`true`なら、同じぬいが同じ`question`で前に見つけたもの（直近の20回分）を避けます。検索と答えづくりが55秒までに終わらなければ、失敗したときと同じく`items`を`null`にします。
- `skill.coding_job_news`は、わざができたかと、コーディングエージェントが持ち主に聞きたいことを、ぬいが確かめるために、わざをつくっている間と起動したときに呼びます。`speech`があれば、ぬいはそれを話します。サーバーは、返事を送れたら完了通知を伝えたことにするので、次の`talk`や`think`の返事ではくり返しません。質問があれば、`code`にサーバーが書いたコードが入り、ぬいは`speech`があれば話してから、そのコードを動かします。サーバーは、返事を送れたら質問を1回渡したことにします。同じ質問を渡すのは2回までで、2回めは1回めから1分以上たってからです。
- `skill.answer_question`は、質問するコードが`Skill.answer_question`で呼びます。IDは64文字まで、答えは500文字までです。答えをもう待っていないか、ほかのぬいの質問なら、`accepted`が`false`です。
- `hear`の`said`は、コードが`listen`の前に`say`で言ったセリフです。答えの前にダッシュボードに記録します。
- `skill.started`は、コードが`Skill.run`でわざを動かしはじめたことを知らせます。`id`と`name`は`skills`で受けとったものです。ソースが同じわざはIDも同じなので、名前も送ります。1つのコードの中で同じわざを何回動かしても、送るのは1回です。サーバーは、受けとった名前とIDを、D1を読まずにそのままダッシュボードに記録します。`said`より先に送るので、わざのセリフより前に記録されます。届かなくても、わざはそのまま動きます。
- `skill.ended`は、コードが動かしたわざの結果を、コードが終わったあとに知らせます。`result`は、`done`（最後まで動いたか、`think`でサーバーに話を渡して終わった）、`error`（例外で終わった。コードが例外を受けとめたときも同じ）、`timeout`（動ける時間をこえて止めた）、`stopped`（タップか、ほかのコードか、わざを動かしたコードの終わりで止まった）のどれかです。`error`は例外のメッセージで、ぬいは300文字までにして送ります（サーバーが受けとるのは2000文字まで）。`ms`は、コードがそのわざをはじめて動かしてから、最後に終わるまでの時間（ミリ秒）で、話したり聞いたりしていた時間も入ります。1つのコードの中で同じわざを何回動かしても、送るのは1回で、1回でも例外があれば`error`です。サーバーは`id`と`name`からわざのバージョンを見つけて、[`skill_runs`](database.md#skill_runs)に残し、ダッシュボードの会話の画面にも出します。`said`よりあとに送るので、わざのセリフのあとに出ます。届かなければ、結果は残りません。
- `code.get`は、そのぬいのわざをコンパイルしたmrbを返事の添付で返します。IDは16桁の16進数で、ちがう形は`bad_params`、ないか、ほかのぬいのわざなら`not_found`です。
- サーバーは返事の添付を、返事のすぐあとにまとめて送りきります。間にほかのフレームははさみません。ぬいがその添付を`cancel`したら、サーバーは`end`（`why`は`cancel`）を返します。

ダッシュボードには、ぬいRPCの前にあったエンドポイントの名前（`talk`と`think`は`GET /v1/live`、`hear`は`GET /v1/hear`、`ask`は`POST /v1/ask`、`fix`は`POST /v1/fix`、`said`は`code say`。あとから足した`web_search`は`web_search`）で記録し、ぬいRPCで来たことを`rpc: true`で残します。前からの記録と同じ名前にして、まとめて読めるようにするためです。`skill.started`は`skill started`、`skill.ended`は`skill ended`、`skill.accept_proposal`でコーディングジョブを入れたときは`skill coding job`で記録します。この3つは画面に出すための記録で、LLMが読む直近の会話と長期記憶には入れません。

### talkの流れ

```
ぬい → {"id":1,"method":"talk","params":{"rate":16000},"stream":true}
ぬい → バイナリ（PCM 3200バイトずつ）…
サ   → {"method":"cancel","params":{"id":1}}          話の終わりを聞きとった
ぬい → {"method":"end","params":{"id":1,"why":"server"}}
サ   → {"method":"talk.heard","params":{"id":1,"turn":"…"}}
サ   → {"method":"talk.speech","params":{"id":1,"speech":"…"}}
サ   → {"id":1,"result":{"transcript":"…","speech":"…","code":null,"seconds":null,"stop":false}}
```

- ぬいは、開始の合図音が鳴り終わるのを待たず、聞きはじめたときに`talk`を送ります。サーバーは`talk`が届いたら、開いているダッシュボードに「きいています…」と出します。記録には残さず、そのターンの記録が来るか、ターンが失敗したら消します。
- サーバーは、話の終わり（無音か長さの上限）を聞きとった時点で`cancel`を送ります。ぬいはそこで音を送るのをやめ、「考え中」に入れます。
- タップか長さの上限でぬいが先に終えるときは、`cancel`を待たずに`end`を送ります。`why`は`tap`か`max`です。
- 10秒分の音に言葉がなかったときと、ウェイクワードで始まって上限まで続いたとき（登録した人の声とわかったときを除く）は、`talk.heard`も`talk.speech`もなく、`speech`が空の返事が`result`で来ます（[server/README.mdの「発話終了の検出」](../server/README.md#発話終了の検出)）。
- 何も聞きとれなかったときは、`talk.heard`も`talk.speech`もなく、「聞きとれなかった」の返事が`result`で来ます。
- サーバーの中で失敗したら`{"id":1,"error":"failed","message":"…"}`です。

`hear`も同じ流れで、途中のおしらせは`cancel`だけです。

### わざを持つぬいへの返事

わざを持つぬい（`pr`が合うぬい）には、わざのソースを送りません。返事の`code`は`Skill.run("名前")`の形になり、そのコードが動かすわざを`skills`で知らせます。ぬいは、持っていないわざだけを`code.get`で取りに行ってから、コードを動かします。

```
サ   → {"id":1,"result":{"transcript":"…","speech":"…","skill":"ぽんぽんうらない",
         "code":"Skill.run(\"ぽんぽんうらない\")","seconds":30,"stop":false,
         "skills":[{"name":"ぽんぽんうらない","id":"0123456789abcdef","seconds":30,"bytes":2345}]}}
ぬい → {"id":2,"method":"code.get","params":{"id":"0123456789abcdef"}}   持っていないときだけ
サ   → {"id":2,"result":{"picoruby":"…"},"bytes":2345}
サ   → バイナリ（mrb）
```

- `skills`の各要素は、わざの名前（`name`）、コンパイルしたmrbのID（`id`）、秒数（`seconds`）、mrbの大きさ（`bytes`）です。
- `skills`には、`code`が`Skill.run`で動かすわざと、そのわざの中の`Skill.run`の先を3段まで入れます。同じわざは1回だけです。動かすわざがなければ`skills`を省きます。
- 動かすわざの中で呼ばれているのに、もう動かせないわざ（消したわざ、止めたわざ、ないわざ）は、`{"name":"…","id":null}`で知らせます。ぬいはその名前を忘れるので、前に取りに行ったmrbが残っていても、`Skill.run`は「わざがない」という例外になります。`id`が`null`の要素を知らないぬいは、その要素を読みとばします。
- わざに渡す引数は、`code`の`Skill.run`に書きます（`Skill.run("めそっどしらべ", method: "String#sub")`）。引数は`code`だけに入り、`skills`は変わりません。
- `skill`を選んだ返事の`seconds`は、そのわざの秒数です。LLMがコードの中で`Skill.run`を使ったときは、`seconds`にわざの秒数も足すようLLMに伝えています。
- わざのmrbは、`Runner.start`の包みをかけずにソースをそのままコンパイルしたものです。ぬいは`load`で読みこみ、わざの中の例外は`Skill.run`を呼んだところに上がります。IDはソースとPicoRubyのリビジョンで決まるので、わざを直すとIDが変わります。
- わざを持たないぬいには、いままでどおり`code`にわざのソースを入れて返し、`skills`は送りません。そのぬいには、`Skill.run`を使うコードも、ほかのわざを動かすわざも返しません。

## 接続の長さ

開くのはぬいです。必要になったときに開き、最後の呼び出しが終わってからしばらく何も呼ばなければ、ぬいが閉じます。

サーバーは、安全のための上限として次のときに閉じます。値は`server/wrangler.jsonc`の`vars`にあります。

| 変数 | 既定値 | 閉じるとき |
|---|---|---|
| `RPC_IDLE_MS` | `90000` | 進行中の呼び出しがなく、この間フレームが来なかったとき |
| `RPC_MAX_MS` | `900000` | つないでからこの時間をこえたあと、進行中の呼び出しが終わったとき |
| `RPC_MAX_CALLS` | `200` | この回数の呼び出しを受けたあと、進行中の呼び出しが終わったとき |
| `RPC_MAX_SUBREQUESTS` | `30` | 呼び出しがOpenAIへ送ったリクエストがこの数に達したあと、進行中の呼び出しが終わったとき |

上限をこえてから閉じるまでに届いた呼び出しには`busy`を返します。

1つの接続の呼び出しはすべて、WebSocketを受けた1回のWorkerの実行（invocation）の中で動くため、Cloudflareの外へのサブリクエストの上限（Workers Freeで50、Workers Paidで10000）を接続全体で分け合います。`RPC_MAX_SUBREQUESTS`の既定値はWorkers Freeに合わせ、上限まで残る20を進行中の呼び出しにあてています。1回の会話でも、リトライを含めると10回ほどOpenAIへリクエストすることがあるためです。Workers Paidでは上げてかまいません。Durable Object（ダッシュボード）への呼び出しは別の上限（Workers Freeで1000）で、`RPC_MAX_CALLS`の範囲におさまります。

- 閉じるときはWebSocketのclose（1000）を使います。相手が閉じたあとに呼びたくなったら、ぬいがつなぎ直します。
- サーバーは、返事を送った直後に閉じることがあります。ぬいは、それまでに届いた返事をそのまま話し、返事のコードが使うわざを受けとれていなければ、つなぎ直して`code.get`をもう一度だけ送ります。
- 接続が切れたら、進行中の呼び出しの返事は両側で捨てます。続きから再開するしくみはありません。サーバーで始まった処理（LLMや記録）は最後まで動くことがあるので、呼び出しが済んだかどうかはわかりません。つなぎ直して同じ呼び出しを送ると、記録が2つ残ることがあります。

WebSocketはWorkerで受け、Durable Objectでは受けません。Workersはつないでいる時間に課金されませんが、Durable ObjectはWebSocketをつないでいる間ずっと時間の課金がかかるためです。

## 手元で試す

`pnpm run dev`で起動したサーバーに、`tools/rpc.mjs`で呼び出せます。呼び出しごとに、送ってから返事までのmsを出します。`--repeat`をつけると、同じ接続で何回も呼びます。

```sh
tools/rpc.mjs ping
tools/rpc.mjs talk sample.wav
tools/rpc.mjs hear sample.wav ぐー ちょき ぱー
tools/rpc.mjs think "じゃんけんがしたい"
tools/rpc.mjs ask "しりとりで りんご のつぎ"
tools/rpc.mjs web_search "雑学の三択クイズ" '{"question":"問題文","answer":"正しい答え"}' 3
tools/rpc.mjs fix "かぞえて" "puts(x)" "undefined local variable or method 'x' (NameError)"
tools/rpc.mjs said "きみの/かち。" "また/あそぼーね。"
tools/rpc.mjs --repeat 3 hear sample.wav ぐー ちょき ぱー
```

`talk`と`hear`は、16kHz、16bit、モノラルのWAVのPCMを実時間で送り、ファイルを送りきってから`end`を送ります。その前に`cancel`が来れば、サーバーが話の終わりを聞きとったということです。

接続先は`NUI_SERVER`で変えられます。
