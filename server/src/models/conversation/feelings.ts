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
  feelingsReading?: FeelingsReading;
}

// The numbers behind the feelings, to look back on. A probability is how sure the
// reading is of a choice, not how strong the feeling is.
export interface FeelingsReading {
  // Of the questions: numbers from other questions do not compare. 1 is the one
  // from before the numbers were kept.
  version: number;
  feeling: Partial<Record<Feeling, number>>;
  mood: Partial<Record<Mood, number>>;
  // From 1 (dark, tired) to 5 (bright, lively), or null when it was not told.
  brightness: number | null;
  energy: number | null;
}
