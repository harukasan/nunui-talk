// How the speaker seems to feel, and the mood that this puts the nui in. What
// they are called here is what the LLM and the dashboard read. How the nui
// talks in each mood is in persona.md.
export const FEELINGS = ["ふつう", "うれしい", "ふざけている", "つかれた", "しずんでいる", "こまっている", "おこっている"] as const;
export type Feeling = (typeof FEELINGS)[number];
export const MOODS = ["のんびり", "ごきげん", "はりきり", "ふざけ", "しんぱい"] as const;
export type Mood = (typeof MOODS)[number];

export interface Feelings {
  feeling: Feeling;
  mood: Mood;
}
