// How like the voice of a registered person a speech is: the cosine, up to 1.
export interface VoiceScore {
  personId: number;
  score: number;
}

// The score from which a speech is the owner's. Below it the nui talks as to
// anybody: taking another person for the owner is worse than not knowing them.
// How it was measured is in server/README.md.
export const OWNER_SCORE = 0.45;

// The score that a speech needs by itself when it is the owner's only together
// with the wake word. Without it, whoever talks after the owner has called the
// nui would be taken for the owner.
export const OWNER_SCORE_WITH_WAKE_WORD = 0.35;

// The person who said a talk, by its scores and whether the nui took it for the
// owner's, or null when the voice was not known or not compared. The owner comes
// first in the scores too when it took the wake word to know them.
export function personWhoSaid({ voiceScores, fromOwner }: { voiceScores?: VoiceScore[] | null; fromOwner?: boolean }): number | null {
  const best = voiceScores?.[0];
  return best && (fromOwner || best.score >= OWNER_SCORE) ? best.personId : null;
}

// The voices of the people who are registered, to compare a speech with.
export class Voices {
  private constructor(
    private readonly people: Map<number, Float32Array[]>,
    private readonly ownerId: number | null,
  ) {}

  static async all(db: D1Database): Promise<Voices> {
    const { results } = await db
      .prepare(
        `SELECT v.person_id AS personId, v.voice, p.owner FROM speaker_identification_voices v
         JOIN speaker_identification_people p ON p.id = v.person_id`,
      )
      .all<{ personId: number; voice: number[]; owner: number }>();
    const people = new Map<number, Float32Array[]>();
    for (const { personId, voice } of results) {
      const known = people.get(personId) ?? [];
      known.push(new Float32Array(new Uint8Array(voice).buffer));
      people.set(personId, known);
    }
    return new Voices(people, results.find((r) => r.owner)?.personId ?? null);
  }

  get none(): boolean {
    return this.people.size === 0;
  }

  // How like each person the voice is, the most like first. A person is the
  // mean of the utterances that were registered.
  compare(voice: Float32Array): VoiceScore[] {
    const said = unit(voice);
    return [...this.people]
      .map(([personId, known]) => ({ personId, score: dot(said, unit(sum(known.map(unit)))) }))
      .sort((a, b) => b.score - a.score);
  }

  // Whether the scores that compare gave are of somebody who is registered.
  fromKnown([best]: VoiceScore[]): boolean {
    return best !== undefined && best.score >= OWNER_SCORE;
  }

  // Whether the scores that compare gave are of the owner: nobody else is more
  // like it.
  fromOwner(scores: VoiceScore[]): boolean {
    return this.ownerFirst(scores, OWNER_SCORE);
  }

  // Whether the speech is the owner's if it is together with the wake word.
  nearlyFromOwner(scores: VoiceScore[]): boolean {
    return this.ownerFirst(scores, OWNER_SCORE_WITH_WAKE_WORD);
  }

  private ownerFirst([best]: VoiceScore[], from: number): boolean {
    return best !== undefined && best.personId === this.ownerId && best.score >= from;
  }
}

function dot(a: Float32Array, b: Float32Array): number {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}

function unit(v: Float32Array): Float32Array {
  const length = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / length);
}

function sum(vectors: Float32Array[]): Float32Array {
  const total = new Float32Array(vectors[0].length);
  for (const v of vectors) for (let i = 0; i < v.length; i++) total[i] += v[i];
  return total;
}
