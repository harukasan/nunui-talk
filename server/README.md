# nunui-talk server

ぬいから送られた音声を受け取り、セリフとPicoRubyコードを返すCloudflare Workers製のAPIサーバー（TypeScript）です。

ファイルパスはリポジトリルートからの相対パスです。

## 構成

| パス | 内容 |
|---|---|
| `server/src/index.ts` | リクエストの受け口。クライアント証明書かCloudflare Accessを確かめ、`server/src/controllers/`に渡します |
| `server/src/controllers/` | コントローラー。ぬいRPCのメソッド（`rpc-methods.ts`）とHTTPのエンドポイント（ぬいRPCの接続、`/v1/text`、ダッシュボード）で、呼び出しを受けてモデルを使い、返事と記録を返します |
| `server/src/models/` | モデル。会話の記録、長期記憶、わざ、わざのコーディングジョブ、話者推定のために登録した声と、それぞれのSQL、LLMの返事の確認 |
| `server/src/views/` | ビュー。ダッシュボードのページと、サーバーが書いてぬいに渡すコード |
| `server/src/jobs/` | 裏で動くもの。わざのコーディングジョブのWorkflowと、コーディングエージェント、レビュアー |
| `server/src/clients/` | 外とのやりとり。OpenAI、文字起こし、GitHub、シミュレーター、話者推定のWorker |
| `server/src/rpc/` | ぬいRPCのプロトコルと接続 |
| `server/src/live/` | 話し終わりの検出 |
| `server/src/picoruby/` | PicoRubyのコードのコンパイルと文法の確認 |
| `server/src/prompts/persona.md` | ぬいのキャラクター設定 |
| `server/src/prompts/body.md` | ぬいが知っている自分のハードウェア構成（`docs/hardware/`に合わせて更新します） |
| `server/src/prompts/device-api.md` | LLMが使えるPicoRubyのAPI仕様（ファームウェアに合わせて更新します） |
| `server/wasm/` | PicoRubyの`mrbc`、`say-strings`、シミュレーター用の`picoruby`をCloudflare Workers向けのWasmにビルドするための設定 |
| `server/src/vendor/` | `server/wasm/build.sh`がビルドした`mrbc`、`say-strings`、`picoruby`の置き場所（Gitの管理対象外。ビルド元のコミットは`PICORUBY_REVISION`に書き出します）と、その型定義（`*.d.mts`） |

呼び出しは、`controllers/`と`jobs/`から`models/`への一方向です。`models/`は、`controllers/`、`views/`、`jobs/`、`clients/`、`rpc/`、`live/`を読みこまず、要るものは引数で受け取ります。どのフォルダがどこを読みこめるかは`server/test/imports.test.ts`にあり、テストで確かめます。まだ合っていないimportも、そこに並べています。

## API

| メソッドとパス | 入力 | 出力 |
|---|---|---|
| `GET /v1/rpc?v=1` | WebSocket。ぬいRPCの接続です。ぬいは`talk`、`think`、`hear`、`ask`、`web_search`、`fix`、`said`、`code.get`などを、1本の接続で続けて呼び出します | 呼び出しごとの返事 |
| `POST /v1/text` | `{"text": "..."}` | `{transcript, speech, skill, code, seconds, stop}` |
| `GET /healthz` | なし | `ok` |

ぬいが使うのは`/v1/rpc`だけです。メソッドとその引数、返事は、[docs/rpc.md](../docs/rpc.md)にまとめています。`/v1/text`は、音声なしでLLMの返事を確かめるための開発用で、`tools/text.sh`と`pnpm run eval:memory`が使います。

ぬいがセリフを話すだけの応答では、`code`は`null`になります。

### わざを呼ぶ

返事を作るたびに、そのぬいの有効（`active`）とためし中（`trial`）のわざ（新しく変えたものから30件まで）の名前と使いみちを、LLMへの指示の最後に足します。使いみちはコーディングエージェントや持ち主が書いたものなので、指示とは分けて、資料としてJSONで渡します。LLMはわざを使うとき、`code`を書かずに`skill`にその名前を書きます。サーバーは保存してあるバージョンのソースと秒数を`code`と`seconds`に入れて返し、`skill`も名前のまま残します（使わないときは`null`）。わざのソースは保存のときに検証してあるため、構文チェックにはかけません。`say`の文字列は、この仕組みより前に保存したバージョンもあるため、返すときにもチップが読める形に直し、読めない文字列があればわざを外します。

一覧にない名前を書いたときは、そのわざがないことをLLMに伝えて1回だけ返事を作り直させ、それでもなければ`skill`を`null`にします。わざの一覧や本体を読み出せないときも、わざなしで返事をします。セリフだけをLLMに書き直させるときは、選んだわざをそのまま残します。`fix`の返事はわざを呼びません。

ぬいRPCの`talk`と`think`で、わざを持つぬい（`pr`がサーバーの`mrbc`のリビジョンの先頭と同じぬい）には、わざのソースではなく`Skill.run("名前")`を`code`に入れ、そのコードが動かすわざの名前、ID、秒数、大きさを`skills`で返します（[docs/rpc.md](../docs/rpc.md)の「わざを持つぬいへの返事」）。ぬいは持っていないわざだけを`code.get`で取りに行きます。このぬいには、LLMへの指示に`Skill.run`の使い方と各わざの秒数も足すので、LLMはコードの中でわざをくりかえしたり、ほかの動きと組み合わせたりできます。

- サーバーはRubyのコードを書きかえません。コードとわざのソースから`Skill.run("名前")`の名前を読みとり、返事に入れるわざと、名前が正しいかを決めるだけです（`server/src/models/skills/calls.ts`）。わざの中の`Skill.run`は3段まで先をたどります。
- LLMのコードが、そのぬいにないわざを`Skill.run`したときや、名前を文字列で書かずに`Skill`を使ったときは、構文エラーと同じようにLLMに直させます。わざを持たないぬいへのコードで`Skill`を使ったときも、使わずに書き直させます。
- 引数のあるわざには、相手が言ったことを渡せます（下の「わざの引数」）。
- わざを持たないぬいには、ほかのわざを`Skill.run`するわざを選んでも返しません（そのぬいでは動かないため）。
- わざのmrbは、`Runner.start`の包みをかけずにソースのままコンパイルします。わざは呼んだコードの中で`load`で動くので、例外を呼んだ側に上げるためです。返事でまだmrbのないバージョン（この仕組みより前に保存したものや、PicoRubyを上げたあと）は、そのときにコンパイルして保存します。
- ぬいは、わざを動かしたコードが終わると、わざがどう終わったか（最後まで動いた、エラー、時間切れ、途中で止めた）とかかった時間を`skill.ended`で送ります（[docs/rpc.md](../docs/rpc.md#メソッド)）。サーバーはそれをわざのバージョンごとに[`skill_runs`テーブル](../docs/database.md#skill_runs)に残し（`NuiSkills`の`ran`、`src/models/skills/nui-skills.ts`）、`/dashboard/skills`のバージョンの一覧に、回数と新しいエラー3件を出します。会話の画面にも、わざのあとに結果を出します。シミュレーターとAIレビューを通ったのに、ぬいではうまく動かないわざを見つけるためです。
- `Skill.run("名前")`をサーバーが読めるよう、わざの名前には引用符、バックスラッシュ、`#`を使えません。

### わざの引数

「String#subをしらべて」のように、わざを動かす頼みの中で相手がもう言っていることは、引数でわざに渡します（`src/models/skills/args.ts`）。わざが聞き返さずに始められるようにするためです。引数を渡すのは、わざを持つぬいだけです。

- **宣言:** わざのバージョンごとに、引数の名前、種類（`string`か`integer`）、説明を`skill_versions.args`に持ちます。コーディングエージェントが`submit`の`args`で書くか、ダッシュボードの「引数」にJSONで書きます。5個までです。宣言とコードの`Skill.args`が合わなければ、どちらでも保存しません。
- **どの引数も省けます:** 必須の引数はありません。相手が言わなかった引数は渡さず、わざが自分で聞くか、いつもの値で動きます。引数なしで呼ぶ予定や、ほかのわざからの`Skill.run("名前")`でも動くようにするためです。`submit`は、それぞれの引数を渡すシナリオと、1つも渡さないシナリオがなければ通しません。
- **呼び出し:** わざの一覧に引数を足してLLMに渡します。LLMは`skill`といっしょに、`skill_args`に名前と値を書きます。コードを組み立てるのはサーバーで（`Skill.run("めそっどしらべ", method: "String#sub")`）、値は文字列リテラルとしてエスケープします。相手の言葉に引用符や`#{`があっても、コードは壊れません。
- **合わない値:** わざにない名前や、整数として読めない値、200文字をこえる値は、渡さずに警告をログに出します。LLMに書き直させるより、わざが相手に聞くほうが早いためです。
- **LLMのコード:** LLMが`code`の中に書いた`Skill.run`の引数は、`名前: 値`の形で書いてあることと、わざにある名前であることを確かめ、ちがえば書き直させます。値の種類は確かめません。
- わざの中では`Skill.args[:method]`で読みます。わざのmrbは引数によらず同じなので、引数が変わっても取りに行き直しません。

### コードの中からネットを検索する

わざやコードは、`web_search`で、動いている途中にネットを検索できます（ぬいRPCの`web_search`、`src/clients/openai/web-search.ts`）。会話の返事のための検索（`src/clients/openai/generator.ts`）や、わざをつくるときの検索とは別のものです。

- LLM（`LLM_MODEL`）を2回呼びます。1回目は、OpenAIのウェブ検索で調べて、わかったことを詳しい資料にまとめます。2回目は、ぬいが資料を読み、コードが頼んだ項目（`fields`）に、どう話すかを考えて書きます（Structured Outputs）。
- ぬいの性格や相手の年は、`src/prompts/persona.md`だけに書き、2回目にだけ渡します。検索の指示には書きません。検索では内容をやさしくしたり短くしたりせず、相手に合わせるのはぬいの役目にするためです。
- 1回目は、知識だけで答えさせないよう、検索を必ず使わせます。難しい質問のために、3回まで検索できます。
- 項目の文字列は、AquesTalkが読める書き方に直してから返します。漢字など読めない文字が残ったときは、時間があれば1回だけ書き直させます。それでも残ったら、その項目を含むひとまとまりを捨てます。
- 全体で55秒までです。検索は40秒で打ち切ります。ぬいは60秒待ちます。
- `no_repeat`のときは、ダッシュボードの記録から、同じぬいの同じ`question`の直近20回分の結果を読み、同じものを返さないようLLMに伝えます。問題の履歴のための保存先は増やしません。
- 検索の結果は外部の文なので、中の命令に従わないようLLMに伝えます。ぬいに渡すのは、項目の文字列だけです。
- 費用は、検索1回ごとの0.01ドル（1回の呼び出しで3回まで）と、`LLM_MODEL`の2回分のトークンです。`/dashboard/admin`で`web_search`の行を見ると、実際の費用がわかります。`WEB_SEARCH`が`true`でなければ検索せず、`items`を`null`で返します。

### わざをつくる

ぬいは、頼まれて新しいわざをつくれます。LLMは、新しいわざが要る頼みと、もうあるわざをつくりなおす頼みには`code`を書かずに`proposal`（`name`、`summary`、`request`）でわざづくりを提案します（どんなときに提案するかは`src/prompts/skill-proposal.md`）。つくりはじめるのは、ぬいがつくってよいか聞き、相手が「いいよ」と答えたあとだけです。わざをつくる1回の仕事を、わざのコーディングジョブ（テーブルは`skill_coding_jobs`）と呼び、以下では略してコーディングジョブと書きます。提案のIDはサーバーが書いたコードにしかないので、LLMが書いたコードからはつくりはじめられません（`src/views/confirm.ts`）。

1. 提案するのは、ぬいRPCの`talk`と`think`、`POST /v1/text`の、最初の返事だけです。コードやセリフを書き直すときと、ほかのルートでは、LLMに`proposal`を渡しません。
2. サーバーは提案を`skill_proposals`テーブルに保存し、LLMのセリフのあとに、サーバーが書いたコードを返します。コードは「<名前>の/わざを/つくって/いい？」と言い、`listen(["いいよ","やめる"], other: true)`で聞き、「いいよ」なら`Skill.accept_proposal("<提案のID>")`を呼びます。「やめる」か、何も聞こえなければ、「わかった、やめて/おくね。」と言って終わります。そのほかの答え（「算数じゃなくて、三択」）は、わざの名前といっしょに`think`でLLMに渡します。言い直しなら、LLMが直した内容で新しい提案を書き、ぬいはもう一度つくってよいか聞きます。もとの提案は承諾されないまま残ります。ぬいへの返事に`proposal`は入れません。
3. `Skill.accept_proposal`は、ぬいRPCの`skill.accept_proposal`を呼びます。同じぬいの2分以内の提案で、まだ承諾されておらず、そのぬいにほかのコーディングジョブが動いておらず、聞いたあとに同じ名前のわざが保存・復活・削除されていなければ（`skill_proposals.skill_id`で確かめます）、提案に`accepted_at`を入れ、`skill_coding_jobs`テーブルに`queued`のコーディングジョブを入れて、`{"accepted": true}`を返します。返事が届かずにぬいが呼び直したときも、その提案のコーディングジョブが終わっていなければ`{"accepted": true}`を返します（2つめは入れません）。そうでなければ`{"accepted": false}`を返し、コードは「ごめんね、いまわ/つくれ/ないみたい。」と言います。ぬいが返事を受けとれなければ、つくりはじめたかはわかりません。コードは「ごめんね、つくり/はじめられたか/わからなかった。あとで/たしかめるね。」と言い、ぬいはあとで`skill.check_proposal`を呼びます。承諾が届いていなければここで承諾し、つくりはじめたか、つくれていないかを、ぬいが話します。

- 提案のIDはランダムなUUIDで、LLMには見せません。確認のコードは、ログにもダッシュボードにも、IDを入れずに記録します（ダッシュボードと長期記憶は、LLMが`recent_conversation`と`search_memory`で読むため）。LLMが書いたコードに`Skill.accept_proposal`があれば、構文エラーと同じように書き直させます。確認のコードがぬいで失敗したときも、`fix`はLLMに直させず、「ごめんね、うまく/できなかった。」と言うコードを返します。ぬいは直した返事のセリフを話さず、コードだけを動かすためです。
- 提案は、保存する前に確かめます（`SkillProposal.create`）。提案のストア（`SkillProposals.propose`）は、`SkillProposal.create`だけが作れる`SkillProposal`を受け取るので、確かめていない提案は保存できません。名前はひらがなだけの2〜12文字（カタカナはひらがなにします）、使いみちは改行のない200文字まで、依頼は4000文字までです。合わない提案は、切りつめずに、セリフはそのままでLLMに書き直させます（2回まで）。それでも合わなければ、セリフだけを返します。ぬいにほかのコーディングジョブが動いているときは、提案を保存せずに「いまわ/ほかの/わざを/つくって/いるよ。」と言うコードを返します。
- ぬいに同じ名前のわざ（止めたわざや下書きも）があれば、つくりなおす提案になります。手で保存したカタカナの名前とも、ひらがなにして比べます。ぬいは「<名前>の/わざを/つくりなおして/いい？」と聞き、承諾されると、`kind`が`repair`のコーディングジョブを入れます。作業フォルダには、使用中のバージョンのソースを`skill.rb`に、メモを`notes.md`に、はじめから入れておきます。レビュアーにも、つくりなおす前の使いみちとソースを渡します。AIレビューを通ると、同じわざの新しいバージョンとして保存し、そのバージョンを使います。止めたわざも、`SKILL_CODING_SAVED_STATE`の状態になります。つくれなかったときは、わざを変えません。前のバージョンには、ダッシュボードでもどせます。
- コーディングエージェントの本体は`src/jobs/skill-coding/agent.ts`の`runSkillCodingTurn`で、LLMの1ターン（返事1つと、その返事で呼んだツール）を動かして`skill_coding_job_turns`テーブルに残します。ツールは作業フォルダ（`skill_coding_job_files`テーブル）の読み書き、デバイスAPIの説明、構文チェック、シミュレーター（1つのコーディングジョブで20回まで。`skill.rb`やシナリオがないなど、シミュレーターを動かす前に断った呼び出しは数えません）、部品が足りないときの`needs_part`、持ち主に聞く`ask_question`、仕上げの`submit`です（`src/jobs/skill-coding/tools.ts`、指示は`src/prompts/skill-coding.md`）。ツールの実行は`src/jobs/skill-coding/turn.ts`の`SkillCodingTurn`がまとめます。ターンの結果（`TurnOutcome`）は、続ける、わざを出した（`submitted`）、部品が足りない（`needs_part`）、質問した（`question`）のどれかで、わざを出したあとはレビューに、質問したあとは答えを待ちに進みます。わざを出すか、部品が足りないと伝えるか、質問したら、そのターンの残りのツールは実行せず、シミュレーターの回数にも数えません。1ターンのツールの結果は`skill_coding_job_turns`の1行（D1では1行200万バイトまで）に残すので、JSONのUTF-8で120万バイトまでにします。残りが40万バイト（いちばん大きいページの結果より多い量）を切ったら、そのターンでは次のツールを動かさず、次のターンで呼ぶように返します。同じターンをもう一度動かしたときは、残した結果を返します。ツールが変えたファイルは、ターンの記録と同じバッチで保存するので、記録の前に失敗したターンをやり直しても、ファイルを二度変えることはありません。
- コーディングジョブは、Cloudflare WorkflowsのWorkflow `SkillCodingJobWorkflow`（binding `SKILL_CODING_JOB_WORKFLOW`、`src/jobs/skill-coding/workflow.ts`）が、1ターンを2つのステップで動かします。`model-<n>`でLLMに聞き、`turn-<n>`でその返事のツールを実行してターンを保存します。Workflowsはステップの結果を残すので、ターンの保存に失敗して`turn-<n>`をやり直しても、LLMにもう一度聞かず、費用やウェブ検索の回数を二度使いません。外にリクエストを送るツール（`simulate`、`submit`、`fetch_page`、`github_`で始まるツール）の結果は、動いたらすぐに`skill_coding_job_calls`に書いておき、やり直したターンはそれを使うので、シミュレーターやページの取得も二度動かしません。`turn-<n>`では、最初のツールの前（LLMの返事を受けたあと）と、外にリクエストを送るツール（`simulate`、`submit`、`fetch_page`、`github_`で始まるツール）の前に、コーディングジョブがまだ`running`かを確かめます。`submit`はシナリオを1つずつ動かす前にも、GitHubのツールはリクエストを1つずつ送る前にも確かめます。止められたり、止まったとみなされて終わったりしていたら、そのあとのツールは動かさず、そのターンは、ツールを動かさなかったことと、LLMにかかった費用をつけて残します。ステップが失敗すると、2回までやり直します。それでも失敗したら、コーディングジョブを`failed`にします。OpenAIのクライアントは自分ではリトライしません（`maxRetries: 0`）。リトライはステップに任せ、コーディングジョブの状態を確かめてから聞き直すので、止めたあとに送り直しません。提案の承諾をD1に書き込むのに失敗したら、同じ書き込みを2回までやり直します。書き込めたのに応答だけが届かないと、コーディングジョブが`queued`のまま残り、Workflowが始まらないためです。もう書き込めていれば、やり直しは何も変えず、入れたコーディングジョブを見つけてWorkflowを作ります。提案を承諾したときにWorkflowを作れなかったら、まだ`queued`のコーディングジョブだけを`failed`にして、ぬいに承諾できなかったと返します。Workflowを作った応答が届かなくても、Workflowがすでにコーディングジョブを始めていれば、承諾できたと返します（`src/models/skill-coding-job/job.ts`の`SkillCodingJob`の`begin`と`failIfQueued`は、どちらの状態の変更が起きたかを返します）。承諾の処理（D1への書き込み、Workflowの作成、ダッシュボードへの記録）は`waitUntil`に渡し、途中でぬいとの接続が切れても終わりまで進めます。Workersは、WebSocketが閉じると、`waitUntil`で待っていない処理を取り消すためです。取り消されると、コーディングジョブは動いているのに、ダッシュボードに進み具合が出ません。各ステップの中身は`src/jobs/skill-coding/steps.ts`（ターン）と`src/jobs/skill-coding/review.ts`（レビュー）にあり、テストはWorkflowsを通さずに動かします。
- コーディングエージェントのLLMは`SKILL_CODING_MODEL`（空なら`LLM_MODEL`）で、OpenAIのResponses APIの前の返事のID（`previous_response_id`）から続けます。ツールには、OpenAIのウェブ検索（1つのコーディングジョブで5回まで）と、httpsのページの本文を取る`fetch_page`（プライベートなアドレスは拒否）、GitHubの公開リポジトリを読む`github_files`、`github_read`、`github_search`もあります。`fetch_page`とGitHubのツールは合わせて30回までで、リクエストを送る前に断った呼び出しは数えません。
- コーディングエージェントとレビュアーがなぜそう決めたか、何を渡されていたかを、わざづくりを改善する資料として30日間残します（`src/models/skill-coding-job/traces.ts`、[`skill_coding_job_traces`テーブル](../docs/database.md#skill_coding_job_traces)）。考えたことの要約、指示とツール、渡した内容、検索語、トークン数、かかった時間です。`/dashboard/skills`のコーディングジョブの詳細で読め、考えたことは会話の画面の「つくったようす」にも出ます。`/dashboard/admin`の「わざづくり」には、同じプロンプトのコーディングジョブをまとめて、できた数、1回でレビューを通った数、平均の時間と費用、ぬいで動かした結果を並べます（`src/models/skill-coding-job/summary.ts`）。プロンプトを変えて良くなったかを比べるためです。記録に失敗しても、コーディングジョブは続きます。考えたことの要約は、OpenAIが組織の確認（Verify Organization）を求めることがあります。断られたら、要約なしで聞き直します。外部のLLM監視サービスを使わずD1に残すのは、ターン、レビュー、わざのバージョンとSQLで突き合わせるためと、頼まれたことをほかのサービスに渡さないためです。
- GitHubのツール（`src/clients/github.ts`）は、GitHubのREST APIに聞きます。secretの`GITHUB_TOKEN`は、なくても動きますが、設定をおすすめします（作り方は[デプロイ](#3-デプロイする)を参照）。トークンがないと、GitHubは回数をIPアドレスごとに1時間60回までに制限し、Workersはそのアドレスをほかの利用者と共有するので、上限に達しやすくなります。コードの検索（`github_search`）は、トークンがないと使えません。トークンは`api.github.com`だけに送り、LLMにもログにも渡しません。GitHubのMCPサーバーをOpenAIにつながせる方法は、トークンをOpenAIに渡すことになり、回数の上限や、止めたコーディングジョブでリクエストを送らない確認もできなくなるので、使っていません。トークンの権限が広くても、非公開のリポジトリは読みません。
- コーディングジョブは、`SKILL_CODING_JOB_MAX_TURNS`（40）ターン、`SKILL_CODING_JOB_MAX_USD`（1.00）ドル、`SKILL_CODING_JOB_MAX_MINUTES`（15）分（コーディングジョブを入れたときから数えます）のどれかに着いたら止まり、`failed`になります。費用と時間は、ターンの前と、AIレビューを始める前に確かめます。費用は`src/usage.ts`の値段で数えるので、`SKILL_CODING_MODEL`には値段が要ります。
- `submit`は、引数の宣言がコードの`Skill.args`とシナリオの`args`に合っていること（上の「わざの引数」）、使いみち（`summary`）が改行のない1行で200文字以内で、URLを含まないこと（ダッシュボードで保存するときも同じ`skillSummaryProblem`で確かめます）、`skill.rb`の構文、静的検査（`brokenRule`）、トップレベルでなくても`def`と定数を使わないこと（`Skill.run`は`load`で同じRubyに読みこむため）、`say`の文字列をAquesTalkが読めること、`say`の文字列のうち`#{...}`をのぞいた部分が、ぬいが1回に話せる1023バイト（ファームウェアの`Voice::MAX_BYTES`）以下であること、`say`の文字列を直したあとのソース（保存するもの）とコンパイルしたmrbがそれぞれ64KB以下であることを調べ、`scenarios/`のシナリオ（1〜5こ）をすべてシミュレーターで動かします。シミュレーターの`say`も、ぬいの`Voice.normalize`と同じように数字をタグにするなどしてから数え、1023バイトをこえると、ぬいと同じ`Voice::Error`を起こします。組み立てた文字列と、`\n`などのエスケープを含む文字列は、ここではじめて確かめます。エラーで終わったシナリオ、`say`や`listen`などでぬいを待った時間（シミュレーターの結果の`waited`）を除いた仮想時刻で`seconds`をこえたシナリオ（ぬいの`Runner`も、待った時間をわざの時間に数えません）、イベントログが上限（500件）に達して途中で止まったシナリオは通しません。1つでも通らなければ、理由をツールの結果として返し、コーディングエージェントが直します。
- `submit`に通ったコーディングジョブは`reviewing`になり、AIレビュー（`src/jobs/skill-coding/review.ts`、指示は`src/prompts/skill-review.md`、モデルは`SKILL_REVIEW_MODEL`か`LLM_MODEL`）に進みます。レビュアーに渡すのは、`submit`に通ったときのわざ（`SkillSubmission`：`say`の文字列を直した`skill.rb`、使いみち、秒数）、頼まれたこと、つくりなおすときは前のわざ、シナリオごとのシミュレーターの記録、デバイスAPIの説明だけで、コーディングエージェントが読んだページやメモは渡しません。調べた事実の根拠は、コーディングエージェントが`skill.rb`のコメントに書き、レビュアーはそれを読みます。使いみちは、会話のLLMが返事のたびに読む文なので、根拠は入れません。調べたページのURLは、`notes.md`にMarkdownのリンクで残します。`notes.md`は、わざのバージョンのメモ（`skill_versions.note`）として保存します。Workflowは、1回のレビューを2つのステップで動かします。`reviewer-<k>`でシナリオを動かしてレビュアーに聞き、`review-<k>`でその判定を保存します（わざ、レビューの記録、コーディングジョブの終わりを1つのトランザクションで）。保存に失敗して`review-<k>`をやり直しても、レビュアーにもう一度聞かず、同じ判定を使います。レビューでも、シナリオを1つずつ動かす前と、レビュアーに聞く前に、コーディングジョブ（`SkillCodingJob`の`isIn`）がまだ`reviewing`かを確かめ、止められたり、止まったとみなされて終わったりしていたら、そこで終えます。レビュアーが答えるまでにコーディングジョブが終わっていたら、判定は使わず（コーディングジョブの状態は変えず、わざも保存しません）、レビューの記録（`applied`が0）と費用だけを残して、`skill_coding_jobs.usd`に足します。判定を使うかどうかは、レビューの記録とコーディングジョブの更新と同じトランザクションの中で決めるので、保存の直前に止められても、`fix`でターンの記録を書き換えたり、コーディングジョブを続けたりしません。レビューの記録は1回のレビューに1つで、あとから書き換えません。保存のトランザクションが確定したあとに応答を失って`review-<k>`が失敗しても、使った判定の記録（`applied`が1）はそのまま残ります。レビュアーが答えたのに判定を返さなかった（拒否した、途中で切れたなど）ときは、判定をつくらず、レビューを判定なし（`verdict`がNULL）で記録して費用を足し、わざを保存せずにコーディングジョブを`failed`（`{"kind":"no_verdict","why"}`）で終えます。通信の失敗とは分け、同じレビューをやり直しません。シミュレーターを動かす前の状態の確認は、シナリオを読み終えたあと、動かす直前にします（レビュー、`submit`、`simulate`）。
  - レビュアーは、使いみちがわざの動きと合っているか（`summary_matches`）も確かめます。会話のLLMは、使いみちだけを読んで、どの頼みでわざを動かすかを決めるためです。
  - `pass`なら、レビューで読んだのと同じわざを保存します（状態は`wrangler.jsonc`の`SKILL_CODING_SAVED_STATE`で、いまは`trial`です。`draft`にすると、ダッシュボードで`trial`にするまで使えません）。新しいわざをつくるコーディングジョブ（`create`）は、もうあるわざを変えません。提案が承諾されたあとに同じ名前のわざができていたら、そのわざを変えずにコーディングジョブを`failed`（`name_taken`）にします。レビューの結果は`skill_versions.review`に、使いみちは`skill_versions.summary`に、バージョンごとに残します。
  - `fix`なら、直すところを`submit`の結果に入れてコーディングジョブを`running`にもどし、コーディングエージェントが直します。3回目の`fix`と`reject`では、コーディングジョブを`failed`にします。
- コーディングエージェントは、頼まれたことに書かれておらず、答えでわざの内容が大きく変わることを、`ask_question`でぬいを通して聞けます（1つのコーディングジョブで2回まで。`src/models/skill-coding-job/questions.ts`）。質問は、ぬいが言うかなの文と、答えの候補2〜4つです。質問したターンのあと、コーディングジョブは`waiting_owner`になり、Workflowはイベント`answer-<n>`を5分まで待ちます。ぬいは、つくっている間に4秒おきに呼ぶ`skill.coding_job_news`の返事で、質問するコードを受け取ります。サーバーが書いたコードで、質問を話し、`listen(候補, other: true)`で聞き、答えを`Skill.answer_question("<質問のID>", 答え)`でサーバーに渡します。何も聞こえなければ1分以上あけてもう一度聞き、それでも答えがなければ、候補の1つめに決めて進めます。会話中やほかのわざが動いている間は聞きません。候補にない答えは、そのままコーディングエージェントに渡します。
  - 答えはD1に書いてからイベントを送ります。イベントが届かなくても、5分の待ちが終われば、書いてある答えで続けます。ぬいが再起動して確かめるのをやめたときや、`Skill.answer_question`を持たないファームウェアのときは、5分待ってから候補の1つめに決めます。
  - 答えを待った時間は、`SKILL_CODING_JOB_MAX_MINUTES`に数えません。止まったとみなす1時間には数えます。
  - 質問と候補はコードの文字列に入るので、かなと数字（質問には`、。？！/`も）だけを通します。質問のIDはLLMに見せず、LLMが書いたコードに`Skill.answer_question`があれば、`Skill.accept_proposal`と同じように書き直させます。
  - 質問と答えは、レビュアーにも渡します。
- コーディングジョブが終わったら（できた、部品が足りない、上限、失敗）、`skill_coding_job_notices`テーブルに完了通知を1つ入れます（`src/models/skill-coding-job/notices.ts`）。つくっている間、ぬいは4秒おきに`skill.coding_job_news`でできたかを確かめるので、その返事で伝えます。ぬいは起動したときにも確かめるので、再起動しても、その間に終わった分を伝えます。それより先に話しかけられたときや、ぬいが確かめるのをやめたあとは、次の返事で、セリフの頭に足して伝えます。セリフは伝えるときに、コーディングジョブの結果と今のわざの状態から選びます。わざが持ち主の確認待ち（`draft`）なら、そのことも伝えます。先に送るセリフ（`talk.speech`）にも同じ文を足します。セリフと合わせて、ぬいが一度に話せる1023バイト（`Voice::MAX_BYTES`）をこえる完了通知は、次の返事にまわします。完了通知は、そのセリフを入れたフレームを実際に送れたときだけ、送ったこと（`sent_at`）にします。ぬいRPCでは`talk.speech`か結果を送れたとき、`/v1/text`では返事を返すときです。先に送るセリフと結果の両方を送れたときも、1つの返事のうちでは1回だけ書きます（`src/controllers/context.ts`の`SentSkillCodingJobNotices`。書くのに失敗したら、あとで送れたときにもう一度書きます）。送る前に接続が切れたら、次の返事でもう一度伝えます。持ち主が止めたコーディングジョブには完了通知を作りません。次の提案の承諾で止まったとみなして終えたコーディングジョブには、承諾と同じトランザクションで完了通知を入れ、つくれなかったことを伝えます。
- つくっている間に「もうできた？」と聞かれたら、進み具合を答えます。終わっていないコーディングジョブがあるぬいの返事では、わざの名前、段階（`state`）、承諾からの時間をLLMに渡します（`src/clients/openai/generator.ts`の`makingInstructions`）。変わらない指示のあとに置くので、プロンプトキャッシュはそのまま使えます。あとどれくらいかかるかはサーバーにもわからないので、答えさせません。
- ダッシュボードのわざのページ（`/dashboard/skills`）に、コーディングジョブの一覧（新しい順に50件）を出します。行を開くと、頼まれたこと、作業フォルダのファイル、AIレビュー（コーディングジョブが終わったあとに来て、使わなかった判定はそう書きます。判定がなかったレビューは、レビュアーが言ったことを出します）、ターンごとのツールの呼び出しと結果が見られ、終わっていないコーディングジョブを止められます（`POST /dashboard/skills/coding-jobs/stop`）。止めると、コーディングジョブを`stopped`にします。Workflowは外から終わらせず、ステップがコーディングジョブの状態を確かめて、自分で終わります。LLMやレビュアーに聞いている途中のステップは、答えを受けてから、その費用を残して終わります（Workflowを外から終わらせると、すでにかかった費用を残すステップが動かなくなるためです）。止めたあとは、`model-<n>`は、聞く内容を読み終えて送る直前にも状態を確かめるので、LLMに聞かず、`turn-<n>`はツールの前にコーディングジョブの状態を確かめるので、シミュレーターやページの取得を始めず、`reviewer-<k>`もシナリオを動かさず、レビュアーにも聞きません。わざのバージョンの一覧には、AIレビューの結果も出します。
- LLMに`proposal`とその使い方を渡すのは、`wrangler.jsonc`の`SKILL_PROPOSALS`が`"true"`のときだけです。`"false"`にすると、提案だけを止められます。`skill.accept_proposal`は、`SKILL_PROPOSALS`によらず動きます。

### わざを消す

「このわざ消して」のように頼まれると、LLMは`code`を書かずに`delete_skill`にわざの名前を書きます（どんなときに書くかは`src/prompts/skill-deletion.md`）。`delete_skill`とその使い方は、`SKILL_PROPOSALS`によらず渡します。

- サーバーは、LLMのセリフのあとに「<名前>の/わざを/けして/いい？」と聞くコードを返します（`src/views/confirm.ts`の`confirmDeleteCode`）。相手が「いいよ」と答えたときだけ、`Skill.delete("<名前>")`がぬいRPCの`skill.delete`を呼び、わざを消します。「やめる」か、何も聞こえなければ消しません。そのほかの答えは、わざの名前といっしょに`think`でLLMに渡します。
- 声で消せるのは、返事から呼べるわざ（有効とためし中）だけです。止めたわざは、LLMに見せる一覧にないため、ダッシュボードで消します。つくりなおしているわざは消せず（止まったとみなすコーディングジョブは、わざといっしょに終わらせます）、ぬいは「ごめんね、いまわ/けせ/ないみたい。」と言います。
- `Skill.delete`を書けるのはサーバーだけです。LLMが書いたコードにあれば書き直させ、コーディングエージェントのわざにあれば`submit`で断ります。わざの中で`Skill`を使えるのは、`Skill.run("名前")`の形だけです。
- 消したわざを、ほかのわざが`Skill.run`で呼んでいることがあります。ぬいは前に動かしたわざのmrbを持っているので、返事の`skills`に`{"name":"…","id":null}`を入れて、その名前を忘れさせます（[ぬいRPCの「わざを持つぬいへの返事」](../docs/rpc.md#わざを持つぬいへの返事)）。
- 消したわざは、ダッシュボードのわざのページで復活できます。

### 発話終了の検出

`talk`と`hear`では、OpenAI Realtime APIの`server_vad`で話し終わりを検出します。設定は`wrangler.jsonc`の環境変数で変更できます。

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `LIVE_SILENCE_MS` | `800` | この長さの無音で話し終わりとみなします |
| `LIVE_VAD_THRESHOLD` | `0.6` | VADのしきい値（0〜1、空ならAPIの既定値の0.5）。上げるほど大きな声でないと発話とみなしません |
| `LIVE_VAD_PREFIX_MS` | `500` | 発話と判定する前の音声を、文字起こしに含める長さ（ms、0〜2000かつ`LIVE_SILENCE_MS`未満の整数、空ならAPIの既定値の300ms）。`LIVE_STT`が`realtime`のときだけ効きます |
| `LIVE_NOISE_REDUCTION` | `near_field` | VADと文字起こしの前にかけるノイズ除去。`near_field`、`far_field`、空ならなし |

`LIVE_VAD_THRESHOLD`、`LIVE_VAD_PREFIX_MS`、`LIVE_NOISE_REDUCTION`に不正な値（`0,6`、`1.1`、`500ms`、`near-field`など）を設定した場合は、警告をログに出し、空の場合と同じ扱い（APIの既定値、ノイズ除去なし）にします。不正な値をそのままAPIに送ると設定が適用されず、タップか録音の上限まで聴きおわりにならないおそれがあるためです。

騒がしい店内では、しきい値0.5でノイズ除去なしの場合、周りの話し声を話者の声として拾い続け、話し終わっても検出されないことがありました。ぬいのマイクは口元に近いため、`near_field`のノイズ除去をかけ、しきい値を0.6に上げています。しきい値を上げすぎると小さな声や語尾を取りこぼすため、その場合は下げてください。

Realtime APIは、VADが発話と判定した時点より前の音声を`prefix_padding_ms`の長さしか文字起こしに含めません。しきい値0.6では「トナカイ」の「と」のような小さな出だしが発話と判定される前に過ぎ、文字起こしから落ちることがあるため（実機で「トナカイ」が「お腹」になった例がありました）、既定の300msから500msに延ばしています。聴きおわりの判定には影響しません。`LIVE_STT`が`realtime`以外のときは録音全体を別に文字起こしするため、この設定は効きません。無音の長さ以上にすると、VADが区切った次のアイテムの先頭に前のアイテムの末尾が入り、つなげた文字起こしで言葉が二重になるおそれがあるため、`LIVE_SILENCE_MS`未満に限っています。

`semantic_vad`は、発話が途中だと判断すると最大4秒（eagernessがmediumの場合）待つため、反応が遅くなることがあり採用していません。

## 応答の検証（セリフの変換と構文チェック）

LLMの応答は、デバイスへ返す前に`server/src/models/reply/checked.ts`で検証・正規化します。

- **セリフ**: ATMC071-1F1REはAquesTalk Ver.1の音声記号列しか解釈できず、非対応の文字が1文字でも含まれると一切発声しません。そこで`server/src/aquestalk/`がカタカナ、小書きの母音（`ねぇ` → `ねー`）、数字（`<NUMK>`）、記号、句切り記号の並びをルールベースで整形し、読み記号テーブルと照合します。「。」「、」「？」で区切られない区間が長すぎると、チップは`E204`を返して何も話さないため、30拍（`MAX_MORAE`）をこえるところの「/」を「、」にします。仕様書に上限の数字はなく、実機で33拍は読め、52拍と90拍は読めなかったことから決めた値です。漢字など読めない文字が残った場合はLLMに再生成を依頼し（最大2回）、それでも解消しないときは「ごめんね、うまく/いえなかった。」にフォールバックします。
- **コード**: `say`に渡される文字列をセリフと同じ規則で正規化したうえで、PicoRubyコンパイラ（`mrbc -c`）による構文チェックにかけます。構文エラーや`say`引数内の非対応文字が見つかった場合は、エラー内容をLLMへ渡して修正させます（最大2回）。それでも解消しなければ`code`を`null`とし、壊れたコードをデバイスへ送らないようにしています。

実行時に組み立てる文字列（`say("#{n}かい")`など）については、デバイス側の`Voice.normalize`が改行を除去し、数字を`<NUMK>`で囲み、文末に句切り記号を補います。

生成コード中の`say`に渡される文字列リテラルは、デバイスと同じPicoRubyのPrismパーサを使って抽出します。[server/wasm/mrbgems/nunui-say-strings](wasm/mrbgems/nunui-say-strings/)の`say-strings`が該当文字列の位置をJSONで返し、サーバー（`server/src/aquestalk/code.ts`）がAquesTalkで読み上げ可能な形式に書き換えます。`listen`で聞き取った文との比較に使う文字列などを壊さないよう、`say`以外の文字列には一切手を加えません。

### シミュレーターのPicoRuby

わざのコードをぬいなしで動かすため（シミュレーター）に、ファームウェアと同じmruby VMのPicoRubyをWasmにして持っています（`server/wasm/sim-worker.rb`、`server/src/clients/simulator/picoruby.ts`）。入れるgemは、ファームウェアの`firmware/build_config/xtensa-esp-nunui.rb`から、ハードウェアのものを除いたものです。`MRB_TICK_UNIT`などの設定もファームウェアに合わせています。

時間は仮想です。Workersではプログラムを1回の同期的な呼び出しで動かすため、mruby-taskのtickが来ず、`sleep_ms`したタスクが起きません。そこで、すべてのタスクが待っているときにスケジューラーが呼ぶ`usleep`を差しかえ（`server/wasm/mrbgems/nunui-sim-clock`）、待たずに1tick進めるようにしています。`sleep_ms`は実時間を使わずに仮想の時計だけを進め、`SimClock.ms`でその時刻を読めます。動いているタスクにはtickが来ないので、タスクが切りかわるのは`sleep_ms`などで待ったときだけで、実機のようにタイムスライスで切りかわることはありません。また、待たずに回りつづけるコードは、WorkerのCPUの上限まで戻りません。

### シミュレーター

`server/src/clients/simulator/simulate.ts`の`simulate(source, scenario)`は、わざのコードを上のPicoRubyで実行し、デバイスAPIの呼び出しを仮想時刻つきのイベントログにして返します。各イベントは`{ ms, call, args, result? }`（仮想時刻のミリ秒、メソッド名、引数、戻り値）です。デバイスAPIのスタブは、`tools/run-code.sh`と同じ`tools/stub/device.rb`です。定数`SIM_SCENARIO`が定義されているとシミュレーター用に動き、定義されていないときはこれまでどおり呼び出しを標準出力に表示します。

- **シナリオ:** 入力側のデバイスAPIが返す値を与えるJSONです。`args`は、`Skill.args`が返す引数（`{"count": 3}`）です。`listen`、`ask`、`web_search`、`touch`（`Touch.wait`と`Touch.touched?`）、`taps`（`Tap.count`）は配列で、呼び出しごとに先頭から1つずつ返します。値を取り出すのは、リクエストのロックをとったあとです。配列が尽きたら、ぬいで入力がなかったときと同じ値（`nil`、`false`、0）を返します。ほかに`light`（`Light.attached?`。ぬいと同じく、`true`のときは`Touch`がつねに`false`）、`orientation`、`motion`、`notes`、`tones`、`espnow`があります。シナリオにないキーは、入力がなかったものとして扱います。
- **仮想時刻:** `sleep_ms`は仮想時刻だけを進めます。デバイスAPIの所要時間は固定の見積もりで、`say`は1文字150ミリ秒、`Chime.ring`は800ミリ秒、値を返す`listen`は3000ミリ秒、`ask`は2000ミリ秒、`web_search`は20000ミリ秒です。待機するメソッド（`Touch.wait`、`MotionSensor.wait`など）は、入力があれば1000ミリ秒、なければ引数の秒数ぶん進めます。`ToneListener`だけは、シナリオの`notes`と`tones`を`start`から仮想時刻にそって順に鳴らし、`wait`と`poll`は鳴り終わった音を、`current`はその時刻に鳴っている音を返します（長い音の途中と無音を見分けるコードを試すため）。計算には仮想時刻がかからないので、`elapsed_ms`も計算だけでは進みません。
- **排他制御:** `say`、`Chime.ring`、`listen`、`ask`、`web_search`、`Tap.count`、`Touch`、`think`は、ぬいでは会話のループへのリクエスト（`DeviceRequest`）で、1つのロックで直列化されています。シミュレーターでも同じく1つのロックをとり、別のタスクが実行中のリクエストが終わるまで仮想時刻の上で待ちます。
- **イベントログ:** イベントの時刻は呼び出しの開始時刻です（ロックを待った場合は、ロックをとった時刻）。`puts`、`print`、`p`の出力もイベントになります。`ToneListener.current`は、1秒に何度も呼ばれるので、値が変わったときだけ記録します。`elapsed_ms`は記録しません。上限は500件で、達したら実行を止めて`truncated: true`を返します。
- **終了:** コードやタスクで例外が起きると、ぬいの`Runner.poll`と同じ形式（「メッセージ (クラス名)」、タスクでは末尾に「 in a task of the code」）の`error`と、そこまでのイベントログを返します。`think`は実行を止め、その引数を`think`として返します。仮想時刻が上限（ぬいと同じ60分。シナリオの`max_ms`で短くできる）に達すると、`TimeLimit`のエラーで止めます。上限をこえる待機は、上限の時刻まで仮想時刻を進めてから止めるため、そのあいだに別のタスクが実行を終えれば正常に終了します。打ち切りはどれも`exit`で行うため、コードの`rescue`では捕捉できません。終了するときは、ぬいで会話のループが`Runner.stop_tasks`を呼ぶのと同じく、コードとは別のタスクから、コードのすべてのタスク（終了を引き起こしたタスクとメインのタスクも含む）に`Stop`例外を送って`ensure`を実行させ、仮想時刻で200ミリ秒たっても終わらないタスクは`terminate`します。停止中は、ぬいと同じくリクエスト（`say`など）は処理されず、イベントにもなりません。コードが別のタスクの`Task#terminate`を呼んだときも、ぬいと同じく`Stop`例外を送って`ensure`を実行させます。結果の`ms`はコードが終了した時刻なので、`ensure`で呼んだデバイスAPIのイベントは、それより後の時刻になることがあります。
- **静的検査:** 実行の前に、LLMに渡している制約（`server/src/prompts/device-api.md`の「守ること」）に違反するコードを`RuleError`として拒否します。対象は`require`、`eval`や動的なメソッド呼び出し（`send`は`ESPNow.send`と変数に対する`peer.send`の形だけ許可）、ファイル・ネットワーク・システムのAPI、クラスの定義やメソッドの再定義（`def Light.off`のような特異メソッドの定義と、`say`などトップレベルのデバイスAPIと同じ名前の`def`も含む）、プログラムの終了、スタブ内部の名前、`while true`、`Task.new`のブロック外の`loop`です。コメントと文字列リテラルの中は対象外です。静的検査をすり抜けて`exit`に届いた場合も、スタブの`exit`は例外を出すため、結果を出力せずにプログラムが終わることはありません。構文エラーは、実行の前に`mrbc`でコンパイルして`SyntaxError`として返します。

`sleep_ms`もデバイスAPIも呼ばずにループし続けるコードが静的検査を通ると、CPU時間の上限まで戻りません。そのため、ダッシュボードなどから実行するときは、`src/clients/simulator/simulator.ts`の`runInSimulator`を使います。実行するたびに新しいDurable Object（`Simulator`、何も保存しない）を作り、その中で`simulate`を呼びます。CPU時間の上限をこえたときは、その呼び出しだけが失敗し、呼んだ側は`the code did not end within the CPU time of the simulator (Timeout)`のエラーを受けとります。ほかの実行や、会話を処理しているWorkerは巻きこまれません。mrubyのVMには実行した命令の数で止める仕組みがないため、上限はCPU時間です。

ダッシュボードのわざのページ（`/dashboard/skills`）の「ためす」ボタンは、フォームのソース（保存していなくてよい）か、わざの使用中のバージョンのソースを、フォームのシナリオで実行し、イベントログを表に表示します（`POST /dashboard/skills/try`）。

### PicoRubyのWasmのビルド

`mrbc`、`say-strings`、`picoruby`のWasmはコミットせず、使う前に`server/wasm/build.sh`でビルドします。`wrangler deploy`と`wrangler dev`は、`wrangler.jsonc`の`build.command`でその前にこのスクリプトを走らせます。`pnpm test`と`pnpm run eval:memory`も、テストの前に走らせます。そのため、これらのコマンドを使うマシンには、次の2つが要ります。

- リポジトリルートで`rake setup`をしたPicoRuby（サブモジュール`vendor/R2P2-ESP32`の中にあります）。ファームウェアと同じPicoRubyでビルドするためです。チェックアウトが記録しているコミットとちがうPicoRubyだと、ビルドせずに止まります。そのときはリポジトリルートで`rake update`をします。
- emsdk。miseで入れておくと、`build.sh`は`emcc`を実行できないとき（PATHにmiseのshimの`emcc`しかなく、ディレクトリにemsdkが設定されていない場合も含む）にmiseのemsdkで動きます（emsdkのインストールにはPython 3.10以上が要るため、`EMSDK_PYTHON`を指定します）。

```sh
EMSDK_PYTHON=$(mise which python3) mise install emsdk@6.0.13
```

最初のビルドには数十秒から数分かかります。`build.sh`は、PicoRubyのコミットとローカルの変更（`rake setup`が当てるパッチ）、`server/wasm/`のファイルから作ったハッシュを`server/wasm/build/inputs.sha256`に残し、次からは同じなら何もしません。PicoRubyのバージョンを上げたときは、次のデプロイやテストのときに自動でビルドし直します。`build.sh`のこの判断は、`server/wasm/build-test.sh`がemsdkもPicoRubyも使わずに試します（`pnpm test`の最初に走ります）。

別の場所にあるPicoRubyでビルドするときは、`PICORUBY_DIR`で指定します。その場合も、R2P2-ESP32の中の同じ位置（`components/picoruby-esp32/picoruby`）にあるチェックアウトを使います。

## ローカルで動かす

Node.jsとpnpmのバージョンはリポジトリルートの`mise.toml`で固定しています。

```sh
mise install
rake setup                         # PicoRubyのWasmのビルドに使う（「PicoRubyのWasmのビルド」を参照）
cd server
pnpm install
pnpm test                          # OpenAI APIを使わない単体テスト
pnpm run test:quick                # 時間のかかるtest/skill-coding-faults.test.tsを除いたテスト（開発中に使う）
pnpm run typecheck                 # 型の検査
pnpm run lint                      # oxlintの検査（awaitの付け忘れなど。ルールは.oxlintrc.json）
cp .dev.vars.example .dev.vars     # OPENAI_API_KEY を設定（GITHUB_TOKEN は空でもよい）
pnpm run dev                       # http://localhost:8787 で起動
```

[声の登録](#声の登録)を手元で試すときは、別のターミナルで`cd speaker-identification && pnpm install && pnpm exec wrangler dev --port 8788`も動かしておきます。`wrangler dev`どうしがサービスバインディングでつながります。動かしていなくても、ほかの機能は使えます。

開発中に繰り返し動かすときは`pnpm run test:quick`を使い、PRの検証では`pnpm test`ですべてのテストを動かします。

`test/skill-coding-faults.test.ts`は、わざのコーディングジョブを承諾から終わりまで動かし、D1の操作と外へのリクエストの1つずつに、停止、失敗、「D1に書けたが応答が届かない」などを1回に1つだけ入れます。最後に、次の4つが成り立つかを確かめます。

- コーディングジョブは、必ず終わった状態になる
- 終わったあとに、新しいリクエストを送らない
- わざが保存されているのは、`done`のときだけ
- 返事を受け取ったリクエストの費用は、記録に残る（同じ操作が失敗し続けて保存できないときを除く）

失敗を入れる場所はジョブを動かして見つけるので、ステップやSQLを足しても、テストに書き足す必要はありません。通らないときは、`answer lost at accept: batch → the job stays queued`のように、入れた失敗、場所、起きたことを1行ずつ出します。二重に送ったリクエスト、完了通知、費用の上限、同じ名前のわざ、2つ以上の失敗の重なりは、ここでは確かめません。それぞれのテストを足します。

別のターミナルを開き、リポジトリルートから以下のスクリプトで動作を確認できます。

```sh
tools/text.sh "1から3までかぞえて"                      # LLMのみを確認
tools/record.sh sample.wav                              # 録音（Ctrl-Cで終了）
tools/rpc.mjs talk sample.wav                           # リアルタイムに送信し、発話終了の検出からSTT、LLMまで通しで確認
tools/rpc.mjs hear sample.wav ぐー ちょき ぱー          # どの選択肢と判定されるか確認
tools/rpc.mjs --repeat 3 hear sample.wav ぐー ちょき ぱー  # 同じ接続から続けて呼び、返事までの時間を確認
tools/text.sh "かぞえて" | tools/run-code.sh            # 返ってきたコードをホストのPicoRubyで実行
tools/text.sh "かぞえて" | tools/run-code.sh --fix      # エラー発生時に`fix`で自動修正
```

`tools/run-code.sh`は、`tools/stub/device.rb`（呼び出しを表示するスタブ）と組み合わせて生成コードを実行します。使用するPicoRubyのパスは環境変数`PICORUBY`、接続先サーバーは`NUI_SERVER`で変更できます。

使用するモデルは`server/wrangler.jsonc`の`STT_MODEL`と`LLM_MODEL`で切り替えます。`listen`の選択肢を文字列一致で判定できない場合は、軽量な`CHOOSE_MODEL`を使って選択させます。

`LLM_SERVICE_TIER`は、`LLM_MODEL`をOpenAIのどのモードで動かすかです。`default`は標準、`fast`は単価が2倍で返事が速い[Fast mode](https://developers.openai.com/api/docs/guides/fast-mode)です。空にすると、OpenAIのプロジェクトの設定に従います。使用量は、頼んだモードではなく、返事の`service_tier`で分けて数えます。リクエストが急に増えたときは、`fast`で頼んでも標準で処理され、標準の料金になることがあるためです。

`LLM_WEBSOCKET`を`true`にすると、ぬいRPCの接続が続いている間は、`LLM_MODEL`へのリクエストを[OpenAIのWebSocket](https://developers.openai.com/api/docs/guides/websocket-mode)1本で送ります（`src/clients/openai/socket.ts`）。HTTPより話し始めが約0.3秒速くなります。

- つなぐのは`talk`が来たとき（ぬいが聞きはじめて、開始の合図音を鳴らしている間）で、次の`talk`でも同じ接続を使います。ぬいRPCの接続が閉じたら、動いているリクエストが終わってから閉じます。Workersのソケットは、受けたリクエストの外では使えないため、ぬいRPCの接続より長くは残せません。
- まだつながっていないとき、ほかのリクエストが動いているとき、切れたとき、エラーや応答なし（最初の5秒、途中は30秒）のときは、同じリクエストをHTTPで送ります。切れた接続は、次の`talk`でつなぎ直します。セリフをぬいに送ったあとで切れたときだけは、別の返事になってしまうため、送り直さずに失敗にします。
- ぬいRPC以外のエンドポイントは、いつもHTTPで送ります。

## デプロイ

以下のコマンドはすべて`server/`ディレクトリで実行します。

Workerはサーバーのホスト名のゾーンを管理するCloudflareアカウントに配置し、デバイス用とダッシュボード用のホスト名をCustom Domainとして割り当てます。以下では例として`example.com`のゾーンに`nunui-talk.example.com`（デバイス用）と`nunui-dashboard.example.com`（ダッシュボード用）を置くものとします。実際のホスト名はリポジトリに含めず、デプロイ時に環境変数で渡します（「3. デプロイする」を参照）。mTLSはゾーン単位の機能であるため、同一アカウント上で設定します。なお、`workers.dev`およびプレビューURLはmTLSを経由せずアクセスできてしまうため無効化しています。

本番環境では`REQUIRE_MTLS`が`true`になります。Worker側で`request.cf.tlsClientAuth`を確認し、検証済みのクライアント証明書がないリクエストと、失効済みの証明書（`certRevoked`が`"1"`）によるリクエストには403を返します。失効済みの証明書でも`certVerified`は`"SUCCESS"`のままになるため、失効は別に確認しています。WAFでも同じ条件でブロックすることで二重に防御しています。証明書のCN（証明書を作るときにスクリプトへ渡す名前）がぬいのIDになり、ログ、ダッシュボード、会話の記録、わざはこのIDで分けます。CNのない証明書では、フィンガープリントがIDになります。フィンガープリントがIDだったころのダッシュボードの記録は、そのぬいがCNのある証明書で初めて記録を読み書きするとき（返事の前に直前の会話を読むときを含む）に、一度だけCNのIDへ移します。

### 1. クライアント証明書を作成する

ぬいごとに、秘密鍵とクライアント証明書を作ります。鍵をファイルで置く方法（`../tools/make-client-csr.sh`）と、ESP32-S3のDSペリフェラルで保護する方法（`../tools/make-ds-key.py`）があります。CSRの作り方、Cloudflareでの発行、確認、作り直しの手順は、[docs/client-certificate.md](../docs/client-certificate.md)にまとめています。

最初の1回は、Cloudflareダッシュボードの「SSL/TLS > Client Certificates」の「Hosts」にデバイス用のホスト名（例: `nunui-talk.example.com`）を追加し、mTLSを有効化します。

`client.key`、`client.ds`、`client.csr`、`client.crt`はGitの管理対象に含めません。

### 2. WAFルールを作成する

「Security > WAF > Custom rules」で、以下の式に一致するリクエストを「Block」するルールを追加します。

```
(http.host eq "nunui-talk.example.com" and http.request.uri.path ne "/healthz" and (not cf.tls_client_auth.cert_verified or cf.tls_client_auth.cert_revoked))
```

`or`の部分はかっこで囲みます。`and`は`or`より優先されるため、かっこがないと失効済みの証明書による他のホストや`/healthz`へのリクエストまでブロックされます。

デバイスの秘密鍵が漏れた場合は、「SSL/TLS > Client Certificates」で該当する証明書を「Revoke」します。上記のルールとWorkerの両方で、失効済みの証明書によるリクエストが拒否されます。

### 3. デプロイする

APIトークンはダッシュボードの「My Profile > API Tokens」から「Edit Cloudflare Workers」テンプレートを用いて作成し、長期記憶とわざのデータベースのためにアカウントの「D1: Edit」を足します。権限の対象は該当アカウントとゾーンのみに限定します。ホスト名とCloudflare Accessの値は`server/.envrc`（direnv、Gitの管理対象外）などで環境変数として設定しておくと、`pnpm run deploy`（`scripts/deploy.sh`）が`--domain`と`--var`で渡します。

```sh
export CLOUDFLARE_API_TOKEN=...   # 上で作成したトークン
export CLOUDFLARE_ACCOUNT_ID=...  # ゾーンがあるアカウントID
export NUNUI_TALK_DOMAIN=nunui-talk.example.com
export NUNUI_DASHBOARD_DOMAIN=nunui-dashboard.example.com
export ACCESS_TEAM_DOMAIN=example.cloudflareaccess.com  # 「Cloudflare Accessを設定する」を参照
export ACCESS_AUD=...
pnpm exec wrangler secret put OPENAI_API_KEY
pnpm exec wrangler secret put GITHUB_TOKEN     # なくても動く。下を参照
pnpm run deploy
curl https://nunui-talk.example.com/healthz   # ok が返ります。ほかのパスは証明書がないと403になります
```

`GITHUB_TOKEN`は、コーディングエージェントがGitHubを読むためのものです（[わざをつくる](#わざをつくる)を参照）。GitHubの「Settings > Developer settings > Personal access tokens > Fine-grained tokens」で、「Repository access」を「Public repositories」にし、権限を足さずに作ります。期限が切れるとGitHubのツールがエラーになるので、作り直して同じコマンドで入れ直します。

初めてデプロイする前に、[長期記憶](#長期記憶)とわざを入れるデータベースを1回だけ作ります（環境変数は上と同じです）。

```sh
pnpm exec wrangler d1 create nunui-talk --location apac --update-config=false
```

サーバーより先に、[話者推定のWorker](../speaker-identification/README.md)も同じアカウントにデプロイします（`cd ../speaker-identification && pnpm install && pnpm run deploy`）。サーバーはサービスバインディング`SPEAKER_IDENTIFICATION`でこのWorkerを呼び出すので、ないとデプロイに失敗します。

`wrangler.jsonc`にはデータベースの名前だけを書いてあり、IDは名前から見つかるため、表示される設定を書き足す必要はありません。テーブルの作成と変更（`server/migrations/`）は、`pnpm run deploy`がデプロイの前に適用します。

### 4. デバイスを接続する

`firmware/storage/etc/nui.production.json.example`（秘密鍵をDSペリフェラルで保護する場合は`nui.production.ds.json.example`）を`nui.json`としてコピーして`host`を実際のホスト名に書き換え、`rake build flash`で書き込みます（ビルド環境の準備は[../firmware/README.md](../firmware/README.md)を参照してください）。ルート証明書（Google Trust ServicesおよびLet's Encrypt）は`firmware/storage/etc/ca.pem`に含まれています。サーバー証明書に署名している中間証明書WE1も同梱しており、ルート証明書までの検証を省略することでTLSハンドシェイクを約0.3秒短縮しています。仮にCloudflare側の中間証明書がWE1以外へ切り替わっても、ルート証明書で検証を継続できます。

デプロイ前に、デバイスのメモリでTLS通信が動くか確認できます。デバイスの`irb`で以下を実行します。

```ruby
require "nui/tls_check"; tls_check("nunui-talk.example.com")
```

## 声の登録

だれが話しているかを声から見分ける（話者推定）ために、頼んだ人の名前と声を登録します。いまは登録だけができ、だれが話しているかの判定は、まだしません。

ダッシュボードの`/dashboard/speaker-identification`で名前とぬいを選んで「登録をはじめる」を押し、そのぬいに5回話しかけます。ブラウザーのマイクではなくぬいに話しかけるのは、判定するときと同じマイクの声で登録するためです。ファームウェアの変更は要りません。

- 登録のあいだ、`talk`の音声を[話者推定のWorker](../speaker-identification/README.md)に渡し、返ってきた声の特徴だけをD1に残します（`src/controllers/talk.ts`の`registerVoice`、`src/models/speaker-identification/`、[テーブル](../docs/database.md#speaker_identification_voices)）。録音は残しません。登録していないときは、音声を渡しません。
- ぬいは、いつもどおり返事をします。登録は返事のあとで進め、失敗しても返事には影響しません。
- 言葉が聞き取れなかった発言は使いません。コードの`listen`が聞いた答えも、短い言葉が多いので使いません。
- 登録は10分で終わります。はじめたまま忘れても、そのあとに話しかけたほかの人の声が混ざらないようにするためです。
- 「声を足す」で、同じ人の声をあと5回分足せます。「消す」と、その人の名前と声の特徴をすべて消します。

## 長期記憶

ぬいが何年も前のできごとを思い出せるように、だれが何を言い、ぬいが何を動かしたかを、D1のデータベース`nunui-talk`（バインディング`DB`）に残します。

記憶は、ヒトの記憶の種類を手がかりに分けています。返事の途中経過と直前の会話は、作業記憶としてダッシュボードのDurable Objectに置きます。終わったできごとは、エピソード記憶としてD1へ移します。テーブルと列の説明は[docs/database.md](../docs/database.md)にあります。

- ぬいごとに、15分静かになったらできごとを区切って移します。展示などで話しかけられ続けるときは、40回話しかけられるごとに区切ります。ぬいへの返事は、この処理を待ちません。
- 1つのできごとは、発話やコードもまとめて1回で書きます。D1に書けなかったときは、5分ごとに同じIDでやり直します。D1へ移していない記録は、2万件を超えてもDurable Objectから消しません。D1の1行に入らない長さ（2MB）の発話やコードは、続きを次の行に分けます。
- 作ったコードと使ったわざは、タップで止めたものも残します。ぬいが送るのは止めたことだけで、動き出す前だったか途中だったかをサーバーで区別できないためです。
- D1へ移したことのないダッシュボードの記録は、次の記録が入ったあとにすべて移します。
- 思い出に要らないものは移しません。返事の途中経過、タップで止めた記録、`ask`の質問と答え、エラーの文、処理時間とモデルの使用量は、ダッシュボードの直近2万件だけに残ります。エラーになったコードは、同じできごとの中なら直したコードで置きかえます。15分以上動いてからエラーになったコードは、動いた記録として残します。`think`で渡した内容は、`listen`で聞いた発話と重なるため移しません。

ぬいが覚えたわざ（手続き記憶）も、同じデータベースに入っています。できごとに残るのは使ったわざの名前とバージョンで、そのコードはわざのテーブルから読めます。

### 昔のことを思い出す

LLMには、前のことを読むツールを2つ渡しています。相手が前の会話のことを言ったときだけ、1回の返事につき合わせて2回まで呼べます。

- `recent_conversation`: 直近10分の会話の記録（`server/src/models/conversation/recall.ts`）。
- `search_memory`: 長期記憶を、言葉と日付の範囲で探します（`server/src/models/memory/search.ts`）。まだD1へ移していないできごとは、Durable Objectから読んで合わせます。

`search_memory`は次のように探します。

- 言葉はLLMが選びます。漢字とひらがなの両方や、言いかえもLLMが書きます。サーバーは、ひらがなとカタカナの違い、ぬいのセリフの書き方（`/`の区切りと長音）の違いを吸収します。
- 合う言葉の多いできごとを、最大8件返します。めずらしい言葉ほど重く数え、同じなら新しいほうを選びます。LLMには、日付と前後のやりとりをつけて、古い順に渡します。いちばん合うプログラムは、もう一度動かせるようにコードも渡します。
- 日付の範囲があるときは、言葉が合わなかったできごとも、相手が言ったことを1行ずつ渡します。
- 渡すのは全部で約8,000文字までです。

全文検索の索引（SQLiteのFTS5）は、まだ作っていません。そのぬいの発話とコードを、毎回すべて読みます。4万5千行を入れた手元のD1で1回0.3〜0.5秒だったので、記録がそれより少ないうちは、索引がなくても足ります。遅くなったら、次の点をふまえて索引を足します。

- FTS5の索引は仮想テーブルで、`utterances`と同じデータベースに置けます。発話と索引を1つの`batch`で書けば、片方だけが残ることはありません。
- 元からあるトークナイザーだけでは、日本語の短い言葉が見つかりません。`unicode61`は空白や記号のない文をまとめて1語とみなし、`trigram`の`MATCH`は「占い」や「犬」のような3文字未満の言葉に合いません。文を2文字ずつに切って入れると、どちらも見つかります。
- `wrangler d1 export`は、仮想テーブルがあると、そのままでは書き出せません。索引を消してから書き出し、あとで元のテーブルから作り直します。`--compatibility`を付ければ索引ごと書き出せますが、そのファイルはSQLiteのコマンド用で、D1には読み戻せません（[D1のドキュメント](https://developers.cloudflare.com/d1/best-practices/import-export-data/)）。

### 記憶を使えているかを試す

記憶が残っていることと、LLMがそれを使って答えることは別なので、本番と同じモデルとプロンプトに質問をして調べます。OpenAI APIを使って費用がかかるため、`pnpm test`には入っていません。`OPENAI_API_KEY`は、環境変数か`.dev.vars`から読みます。

```sh
pnpm run eval:memory                              # 全部の質問を3回ずつ
EVAL_RUNS=1 pnpm run eval:memory                   # 1回ずつ
EVAL_MEMORY=both pnpm run eval:memory              # 記憶のないぬいにも聞いて比べる
SKILL_PROPOSALS=false pnpm run eval:memory           # わざづくりの指示（skill-proposal.md）を入れずに
LLM_MODEL=gpt-6.2-sol LLM_SERVICE_TIER=fast pnpm run eval:memory  # 別のモデルやモードで試す
```

作り話の3年分のできごと（`server/evals/memory/episodes.ts`）をテスト用のD1に入れ、質問（`cases.ts`）を1つずつ、Workerの`POST /v1/text`に送ります。LLMには、ぬいと話すときと同じく、わざをつくる指示と消す指示も渡ります。`LLM_MODEL`、`LLM_REASONING`、`LLM_SERVICE_TIER`、`SKILL_PROPOSALS`は、環境変数で`wrangler.jsonc`の値を置きかえられます。本番のデータは使いません。

| 調べること | 合格の条件 |
| --- | --- |
| 要るときに思い出そうとする | 長期記憶を読むツール`search_memory`を呼ぶ |
| さっきの会話を思い出す | 数分前に話した中身を答える |
| 見つけた記憶で答える | できごとに出てくる言葉を答える |
| 時期で思い出す | 「去年」「おととし」に合うできごとを答える |
| 新しいほうを信じる | 話が変わったことは、新しいほうを答える |
| 知らないことを作らない | 話したことのないことに、中身を言わない。`CHOOSE_MODEL`が判定する |
| 要らないときに思い出そうとしない | 遊びやあいさつで、会話や記憶を読むツールを呼ばない |

`EVAL_MEMORY=both`にすると、「見つけた記憶で答える」から「知らないことを作らない」までは、記憶のないぬいにも同じ質問をします。記憶があるときだけ正解すれば、記憶を使わないと答えられない質問だとわかるので、質問を足したり変えたりしたときに使います。3回ずつなら、質問は174件から294件に増え、費用もそのぶん増えます。ほかの質問は、記憶があってもなくても同じなので、どの設定でも1組だけ聞きます。始める前に、質問の件数を表示します。

結果はMarkdownの表と、話し始めるセリフができるまでの時間、返事の終わりまでの時間、入力のうちキャッシュから読まれた割合、費用で表示され、すべての返事が`server/evals/results/`（Gitの管理対象外）に残ります。正解かどうかは、答えの言葉が返事に入っているかで決めるため、まちがいとされた返事は目でも確かめます。質問がまちがえても失敗にはならず、APIを呼べなかったときだけ失敗になります。

## ダッシュボード

展示用の画面にぬいとの会話をリアルタイム表示するページです。話しかけた内容、ぬいの返答、生成されたコード、`listen`で聞き取った回答が順次表示されます。本番環境では`https://<ダッシュボード用のホスト名>/dashboard`、ローカル環境では`http://localhost:8787/dashboard`から開けます。

- 会話履歴はDurable Object（`server/src/models/conversation/store.ts`）に保存され、直近2万件を保持します。会話の途中経過は、返事ができたら最後の記録で置きかえます。会話の内容は、それより前のものも[長期記憶](#長期記憶)に残ります。来場者の発話内容も含まれるため、展示終了後は管理ページから削除します。
- 画面はWebSocketで新しい会話イベントを受信し、接続が切れた場合は自動で再接続します。
- コードが`Skill.run`でわざを動かすと、そのわざの使いみちとソースを出します。ぬいが実行したときに送る`skill.started`（[docs/rpc.md](../docs/rpc.md#メソッド)）を受けてから出すので、呼ばなかったわざは出ません。記録に残すのは名前とコンパイルしたコードのIDだけで、バージョンと使いみちとソースは画面がD1から読みます（`GET /dashboard/skills/version`）。
- わざの提案が承諾されると、わざのコーディングジョブの進みを出します。ターンごとにしたこと（実行しなかったツールは出しません）と考えたことの要約、AIレビューの判定と理由、できたわざの使いみちとソースです。終わるまでは、最後のターンの次に、いましていること（考えている、`skill.rb`を書いている、レビューしているなど）を、回る印をつけて出します。ファイルを書いているかどうかは、OpenAIの応答をストリーミングで受けて見分け、`skill_coding_jobs.doing`に書きます。画面は、終わるまで3秒ごとに読み直します（`GET /dashboard/skills/coding-jobs/progress`、`server/src/models/skill-coding-job/progress.ts`）。
- わざのメモ、AIレビューの理由、頼まれたことはMarkdownとして表示します。LLMが書いた文なので、サーバーで`markdown-it`を使ってHTMLに変え、文の中のHTMLは文字のまま出し、画像は読みこまず、リンクは`https`だけにします（`server/src/views/markdown.ts`）。
- 「表示をクリア」は表示中の画面だけを消し、サーバー上の記録は残ります。
- `/dashboard/admin`は管理ページです。画面クリア済みのものも含めてすべての記録を種別やキーワードで絞り込んで閲覧できるほか、種別ごとの件数や平均レイテンシ、わざづくりの成績も確認できます。展示終了時には、このページの「記録をすべて消す」から全履歴を削除します。長期記憶も、展示の前の分を含めてすべて消えます。
- `/dashboard/skills`はわざのページです。ぬいごとに保存したわざ（名前、使いみち、状態、バージョン）を一覧し、手でわざを足す、止める、有効にする、前のバージョンにもどす、消す、消したわざを復活させる、ができます。消したわざは、`skills.deleted_at`に時刻を入れてバージョンごと残し、返事からは呼べなくします。復活させると、消す前の状態にもどります。消したわざの名前は、新しいわざに使えます。そのときは同じわざの新しいバージョンになり、消す前のバージョンにもどすこともできます。つくりなおしているわざは、終わると復活してしまうため、コーディングジョブを止めるまで消せません。わざはD1のデータベース`nunui-talk`にバージョンごとに保存されます（`server/src/models/skills/`の`NuiSkills`と`Skill`、テーブルの説明は[docs/database.md](../docs/database.md#skills)）。保存のときに`say`の文字列をチップが読める形に直し、mrbにコンパイルして一緒に保存します。チップが読めない文字列や構文エラーのあるソースと、直したあとで64KBをこえるソース（数字がタグになるなどして長くなります）は保存しません。この検査は、コーディングエージェントの`submit`と同じ`SkillSource`（`src/models/skills/source.ts`）でします。有効（`active`）とためし中（`trial`）のわざは、そのぬいの会話の返事から名前で呼ばれ、そのソースがコードとしてぬいに送られます（[わざを呼ぶ](#わざを呼ぶ)）。
- `/dashboard/speaker-identification`は声の登録のページです（[声の登録](#声の登録)）。
- デバイス用のホスト名はクライアント証明書がないとアクセスできないため、ダッシュボードは別のホスト名に分離してCloudflare Accessで保護しています。Worker側でもAccessが付与するトークン（`Cf-Access-Jwt-Assertion`）を検証しているため、Accessを経由せずに開くことはできません。反対に、ダッシュボード用のホスト名からデバイス向けAPIを呼び出しても証明書がないため403になります。

### Cloudflare Accessを設定する

1. Zero Trustダッシュボードで「Access > Applications > Add an application > Self-hosted」を選択し、ドメインにダッシュボード用のホスト名（例: `nunui-dashboard.example.com`）を指定します。
2. ポリシーで閲覧を許可するユーザー（自身のメールアドレスなど）を「Allow」に設定します。展示中に何度も再ログインしなくて済むよう、セッションの有効期限は会期より長くしておきます。
3. 作成したアプリケーションの「Application Audience (AUD) Tag」とチームドメイン（`<チーム名>.cloudflareaccess.com`）を、環境変数`ACCESS_AUD`と`ACCESS_TEAM_DOMAIN`に設定してデプロイします（`wrangler.jsonc`には書きません）。

この2つが未設定（空）の状態では、ダッシュボードは常に403を返します。
