// The AquesTalk phonetic symbols that the ATMC071-1F1RE reads. It has
// AquesTalk Ver.1 without the alphanumeric tag, so this is the Ver.1 part of
// https://www.a-quest.com/archive/manual/siyo_onseikigou.pdf.

// The syllables of the reading symbol table (§5), without the ones Version 2.0
// added. The table's layout does not tell all of those apart, so these are
// left out too until the device has read them: くぁ くぃ くぇ くぉ, ぐぁ ぐぃ
// ぐぇ ぐぉ, すぃ, ずぃ, てぃ, とぅ, てゅ, でゅ, ふゅ.
const SYLLABLES = `
あ い う え お
か き く け こ さ し す せ そ た ち つ て と な に ぬ ね の
は ひ ふ へ ほ ふぁ ふぃ ふぇ ふぉ ま み む め も
や ゆ いぇ よ つぁ つぃ つぇ つぉ
ら り る れ ろ
わ を うぃ うぇ うぉ
が ぎ ぐ げ ご ざ じ ず ぜ ぞ
だ で ど でぃ どぅ
ば び ぶ べ ぼ
ぱ ぴ ぷ ぺ ぽ ん っ ー
きゃ きゅ きぇ きょ しゃ しゅ しぇ しょ ちゃ ちゅ ちぇ ちょ
にゃ にゅ にぇ にょ ひゃ ひゅ ひぇ ひょ みゃ みゅ みぇ みょ
りゃ りゅ りぇ りょ ぎゃ ぎゅ ぎぇ ぎょ じゃ じゅ じぇ じょ
びゃ びゅ びぇ びょ ぴゃ ぴゅ ぴぇ ぴょ
`;
export const SYLLABLE = new Set(SYLLABLES.split(/\s+/).filter((s) => s !== ""));

// The delimiters of accent phrases (§3.5), with how strongly each one ends a
// phrase, to keep the strongest of several in a row.
export const DELIMITERS = new Map([
  ["？", 4],
  ["。", 3],
  ["、", 2],
  [",", 2],
  [";", 1],
  ["/", 1],
  ["+", 1],
]);

// The delimiters that can end the kana (§2.5).
export const ENDINGS = new Set(["。", "？", "、"]);

export const ACCENT = "'";

// The number tags (§3.6). NUM reads digit by digit, and NUMK as a number,
// optionally with a counter in kana. The inside is at most 255 bytes.
export const TAG = /^<(?:NUM VAL=[0-9.-]+|NUMK VAL=[0-9]+(?:\.[0-9]+)?(?: COUNTER=[ぁ-ゖー']+)?)>$/;
export const TAG_MAX_BYTES = 255;

// The vowel of each kana, such as to write a small vowel that makes no
// syllable. ぢ and づ are here for the choices of listen, which compare kana
// that AquesTalk does not read.
const ROWS: Record<string, string> = {
  あ: "あかさたなはまやらわがざだばぱぁゃゎ",
  い: "いきしちにひみりぎじぢびぴぃ",
  う: "うくすつぬふむゆるぐずづぶぷぅゅ",
  え: "えけせてねへめれげぜでべぺぇ",
  お: "おこそとのほもよろをごぞどぼぽぉょ",
};
export const VOWEL = new Map<string, string>();
for (const [vowel, kana] of Object.entries(ROWS)) {
  for (const k of kana) VOWEL.set(k, vowel);
}
