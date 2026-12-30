import { REGISTRATION_UTTERANCES } from "../models/speaker-identification/registrations";

// What the nui says for the person to repeat: about two seconds each, and easy
// for a child to say after hearing it once. One word would be too short to
// tell the voice.
export const SENTENCES = [
  "きょーわ/いい/てんきだね。",
  "あしたわ/こーえんで/あそぼーね。",
  "おいしい/ごはんを/たべたいな。",
  "ぬいと/いっしょに/うたおーよ。",
  "おほしさまが/きらきら/ひかってるよ。",
];

export const REPEAT_AFTER_ME = "こえを/おぼえるね。ぬいの/あとに/つずけて/いってね。";
export const AGAIN = "もーいっかい/いってね。";
export const REPEATED = "ぜんぶ/いえたね。ありがとー。";
export const NOT_REPEATED = "ごめんね、うまく/きこえなかった。また/こえを/かけてね。";

// How often a sentence is said before the nui gives up.
export const REPEAT_TRIES = 3;
// About how long repeatCode runs, besides say and listen.
export const REPEAT_SECONDS = 5;

// The code that says the sentences that are left when `kept` were, and listens
// after each. listen is nil also when the server did not keep the voice.
export function repeatCode(kept: number): string {
  const left = Array.from({ length: REGISTRATION_UTTERANCES - kept }, (_, i) => SENTENCES[(kept + i) % SENTENCES.length]);
  return [
    `sentences = ${JSON.stringify(left)}`,
    "done = 0",
    "tries = 0",
    `while done < sentences.size && tries < ${REPEAT_TRIES}`,
    `  say("${AGAIN}") if tries > 0`,
    "  say(sentences[done])",
    "  if listen",
    "    done += 1",
    "    tries = 0",
    "  else",
    "    tries += 1",
    "  end",
    "end",
    "if done == sentences.size",
    `  say("${REPEATED}")`,
    "else",
    `  say("${NOT_REPEATED}")`,
    "end",
  ].join("\n");
}
