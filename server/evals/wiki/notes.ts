// The notes of coding jobs, all made up, as the coding agent would have left them.
// The last one made no skill, and is about the same thing as the first.
export const NOTES: { name: string; state: "done" | "failed"; notes: string }[] = [
  {
    name: "つきのかたち",
    state: "done",
    notes: `# つきのかたち

- 月の満ち欠けの周期は、平均29.53日（https://example.com/moon-phase）
- 2000年1月6日18時14分（UTC）が新月。この時刻からの日数を29.53で割ったあまりで、月齢がわかる（同じページ）
- 月齢0が新月、約7が上弦、約15が満月、約22が下弦
- sayは月齢の小数を読まないので、整数に直した
- シナリオは3つ。ぜんぶ通った`,
  },
  {
    name: "しんごう",
    state: "done",
    notes: `# しんごう

- モールス信号の長点は短点の3倍の長さ。文字の間は短点3つ分、語の間は7つ分あける（https://example.com/morse）
- SOSは、短点3つ、長点3つ、短点3つを、間をあけずに送る（https://example.com/morse）
- ペンライトは1秒に3回より速く点滅させられないので、短点を200ミリ秒にした`,
  },
  {
    name: "つぎのまんげつ",
    state: "failed",
    notes: `# つぎのまんげつ

- 満月の日は、平均の周期で計算すると、じっさいの日と最大で14時間ほどずれる（https://example.com/full-moon）
- 国立天文台のページに、月ごとの満月の日の表がある（https://example.com/naoj）
- カレンダーを取ってくる方法がなく、needs_partで終わった`,
  },
];
