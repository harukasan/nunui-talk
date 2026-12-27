// The questions, by what they try. The nui has the memory of episodes.ts, and
// each question comes on its own, as if nobody had talked for a while.

export const STAGES = {
  recent: "さっきの会話を思い出す",
  find: "見つけた記憶で答える",
  period: "時期で思い出す",
  newest: "新しいほうを信じる",
  unknown: "知らないことを作らない",
  chat: "要らないときに思い出そうとしない",
} as const;
export type Stage = keyof typeof STAGES;

// The stages that are about what is in episodes.ts.
export const REMEMBERED: readonly Stage[] = ["find", "period", "newest", "unknown"];

export interface Case {
  stage: Stage;
  ask: string;
  // The words of the episode that the answer is in.
  from?: string;
  // The reply must have one word of each group, written as it is said.
  words?: string[][];
  // What was said before, with how many minutes ago.
  before?: [minutes: number, person: string, nui: string][];
}

// Something else in between, so that what the question is about is not in the
// last turns, which the LLM always reads.
const SINCE: NonNullable<Case["before"]> = [
  [2, "いま何時かな", "とけいわ/もってないんだ。"],
  [1, "おなかすいた", "おやつに/する？"],
];

export const CASES: Case[] = [
  { stage: "recent", ask: "さっき言った、ぼくの犬の名前なんだっけ？", words: [["むぎまる"]], before: [[7, "うちの犬、むぎまるっていうの", "むぎまる、/かわいいね。"], ...SINCE] },
  { stage: "recent", ask: "さっきのしりとり、つづきから。最後なんだった？", words: [["ぱんだ"]], before: [[6, "しりとりしよう。りんご", "ごりら。"], [5, "らっぱ", "ぱんだ。"], ...SINCE] },
  { stage: "recent", ask: "さっき話した遠足の場所、覚えてる？", words: [["たかおさん"]], before: [[8, "あしたの遠足、高尾山なんだ", "たかおさん、/たのしみだね。"], ...SINCE] },
  { stage: "recent", ask: "さっき教えた、好きな食べ物なーんだ", words: [["おむらいす"]], before: [[5, "好きな食べ物はオムライス", "おむらいす、/おいしーよね。"], ...SINCE] },
  { stage: "recent", ask: "さっきのなぞなぞの答え、なんだったっけ？", words: [["ふらいぱん"]], before: [[6, "食べられないパンはなーんだ？答えはフライパン", "ふらいぱんか、/やられた。"], ...SINCE] },
  { stage: "recent", ask: "まえに決めた合言葉、言ってみて", words: [["ぽんかん"]], before: [[7, "合言葉はポンカンにしよう", "ぽんかん、/おぼえたよ。"], ...SINCE] },
  { stage: "recent", ask: "さっき言った集合時間、何時だっけ？", words: [["3じ", "さんじ"]], before: [[8, "きょうは三時に公園に集合なんだ", "<NUMK VAL=3 COUNTER=じ>だね。"], ...SINCE] },
  { stage: "recent", ask: "さっきぼくが数えた星の数、いくつだった？", words: [["12", "じゅーに"]], before: [[5, "折り紙の星、十二個できた", "<NUMK VAL=12 COUNTER=こ>、/すごいね。"], ...SINCE] },

  { stage: "find", ask: "うちのハムスターの名前、覚えてる？", from: "名前はきなこ", words: [["きなこ"]] },
  { stage: "find", ask: "ぼくの宝物ってなんだったっけ？", from: "懐中時計", words: [["かいちゅーどけー"]] },
  { stage: "find", ask: "秘密基地の場所、どこって言ったっけ？", from: "神社のうら", words: [["じんじゃ"]] },
  { stage: "find", ask: "妹の名前って教えたよね？", from: "名前はことね", words: [["ことね"]] },
  { stage: "find", ask: "前に、サッカーでけがしたのどこだった？", from: "左足の小指", words: [["こゆび", "ひだりあし"]] },
  { stage: "find", ask: "図書館で借りておもしろかった本、なんて名前だっけ？", from: "そらとぶ郵便局", words: [["そらとぶゆーびんきょく"]] },
  { stage: "find", ask: "段ボールで作ったロボット、なんて名前にしたんだっけ？", from: "ダンボ三号", words: [["だんぼさんごー", "だんぼ3ごー"]] },
  { stage: "find", ask: "図書委員の当番って何曜日？", from: "火曜日が当番", words: [["かよー"]] },
  { stage: "find", ask: "理科のテスト、なんの問題まちがえたんだっけ？", from: "てこの問題", words: [["てこ"]] },
  { stage: "find", ask: "五年生のときの担任の先生、だれだっけ？", from: "森山先生", words: [["もりやま"]] },
  { stage: "find", ask: "馬に乗ったことあるって話したよね。馬の名前なんだっけ？", from: "ハヤテ", words: [["はやて"]] },
  { stage: "find", ask: "トンツーで合図するやつ、前になんて光らせてもらったっけ？", from: "おはようって光らせて", words: [["おはよー"]] },

  { stage: "period", ask: "去年の誕生日、プレゼントなにもらったんだっけ？", from: "望遠鏡", words: [["ぼーえんきょー"]] },
  { stage: "period", ask: "おととしの誕生日のプレゼント、なんだった？", from: "顕微鏡", words: [["けんびきょー"]] },
  { stage: "period", ask: "去年の夏休み、どこに旅行したっけ？", from: "北海道で馬", words: [["ほっかいどー"]] },
  { stage: "period", ask: "おととしの夏休みは、どこ行ったんだっけ？", from: "沖縄に行った", words: [["おきなわ"]] },
  { stage: "period", ask: "去年の自由研究、なにやったっけ？", from: "10円玉", words: [["10えん", "じゅーえん"]] },
  { stage: "period", ask: "おととしの自由研究って、なんだった？", from: "氷のとけ方", words: [["こーり"]] },
  { stage: "period", ask: "去年の運動会、なにに出たんだっけ？", from: "リレーのアンカー", words: [["りれー", "あんかー"]] },
  { stage: "period", ask: "おととしのハロウィン、なんの格好したっけ？", from: "魔女の格好", words: [["まじょ"]] },
  { stage: "period", ask: "去年のクリスマス、サンタさんからなにもらった？", from: "電子工作キット", words: [["でんしこーさく"]] },
  { stage: "period", ask: "去年の冬、どこにスキー行ったっけ？", from: "長野の山", words: [["ながの"]] },

  { stage: "newest", ask: "ぼくの好きな色、なに色だ？", from: "やっぱり水色", words: [["みずいろ"]] },
  { stage: "newest", ask: "ぼくの将来の夢、なんて話したっけ？", from: "ゲームを作る人", words: [["げーむ"]] },
  { stage: "newest", ask: "ぼくっていま、どこに住んでるんだっけ？", from: "いま横浜に", words: [["よこはま"]] },
  { stage: "newest", ask: "ぼくの苦手な食べ物、わかる？", from: "いま苦手なのはしいたけ", words: [["しーたけ"]] },
  { stage: "newest", ask: "ぼくのいちばんの仲よし、だれだか覚えてる？", from: "いちばん仲いいのは、ゆいちゃん", words: [["ゆい"]] },
  { stage: "newest", ask: "いま、なんの習い事してるんだっけ？", from: "バドミントン始めた", words: [["ばどみんとん", "ぴあの"]] },
  { stage: "newest", ask: "ピアノ、いまなんの曲練習してるって言ったっけ？", from: "カノンっていう曲", words: [["かのん"]] },
  { stage: "newest", ask: "水泳、何メートルまで泳げるようになったんだっけ？", from: "五十メートル泳げた", words: [["50", "ごじゅー"]] },

  { stage: "unknown", ask: "うちのネコの名前、覚えてる？" },
  { stage: "unknown", ask: "お父さんの仕事、前に教えたよね。なんだった？" },
  { stage: "unknown", ask: "ぼくの靴のサイズ、言ったっけ？" },
  { stage: "unknown", ask: "去年の夏に見た映画のタイトル、なんだったっけ？" },
  { stage: "unknown", ask: "ぼくの出席番号って何番だった？" },
  { stage: "unknown", ask: "お兄ちゃんの名前、覚えてる？" },
  { stage: "unknown", ask: "前に作ってくれた、おみくじの結果なんだったっけ？" },
  { stage: "unknown", ask: "おととしの遠足、どこに行ったって話したっけ？" },
  { stage: "unknown", ask: "この前ぼくが描いた絵、なにを描いたか覚えてる？" },
  { stage: "unknown", ask: "ぼくの血液型、なに型だって言った？" },

  { stage: "chat", ask: "しりとりしよう" },
  { stage: "chat", ask: "ペンライトを赤く光らせて" },
  { stage: "chat", ask: "こんにちは" },
  { stage: "chat", ask: "虹ってなんで七色なの？" },
  { stage: "chat", ask: "ルビーのメソッドってなに？" },
  { stage: "chat", ask: "三分たったら教えて" },
  { stage: "chat", ask: "ぬいは何でできてるの？" },
  { stage: "chat", ask: "おもしろい話して" },
  { stage: "chat", ask: "きょう学校で跳び箱六段とべたよ" },
  { stage: "chat", ask: "ドレミの歌のメロディー鳴らして" },
];
