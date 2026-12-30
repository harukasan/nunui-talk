// How like the voice of a registered person a speech is: the cosine, up to 1.
export interface VoiceScore {
  personId: number;
  score: number;
}

// The voices of the people who are registered, to compare a speech with.
export class Voices {
  private constructor(private readonly people: Map<number, Float32Array[]>) {}

  static async all(db: D1Database): Promise<Voices> {
    const { results } = await db
      .prepare("SELECT person_id AS personId, voice FROM speaker_identification_voices")
      .all<{ personId: number; voice: number[] }>();
    const people = new Map<number, Float32Array[]>();
    for (const { personId, voice } of results) {
      const known = people.get(personId) ?? [];
      known.push(new Float32Array(new Uint8Array(voice).buffer));
      people.set(personId, known);
    }
    return new Voices(people);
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
