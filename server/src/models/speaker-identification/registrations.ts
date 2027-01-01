import { allPeople, type Person } from "./people";

// How many utterances a registration takes.
export const REGISTRATION_UTTERANCES = 5;
// A registration that is left ends after this, so that it does not take the
// voice of whoever talks to the nui later.
export const REGISTRATION_MS = 10 * 60 * 1000;

// A registration that goes on, for the dashboard.
export interface Registration {
  // "" for a nui without a client certificate.
  nuiId: string;
  personId: number;
  name: string;
  // How many utterances were kept, of how many, and how many were too short.
  kept: number;
  needed: number;
  tooShort: number;
  // Whether the nui began to say the sentences to repeat.
  repeating: boolean;
}

type RegistrationRow = Omit<Registration, "needed" | "repeating"> & { repeatingAt: number | null };

// The registrations that go on: the nui says sentences, and what repeats them
// is kept as the voice of the person. A nui has one at a time.
export class Registrations {
  constructor(private readonly db: D1Database) {}

  async all(): Promise<Registration[]> {
    return (await this.withPeople()).registrations;
  }

  // Also everyone who is registered, as they were at the same time: an
  // utterance kept in between would count only in one of them.
  async withPeople(): Promise<{ registrations: Registration[]; people: Person[] }> {
    const going = this.db
      .prepare(
        `SELECT r.nui_id AS nuiId, r.person_id AS personId, p.name, r.kept, r.too_short AS tooShort, r.repeating_at AS repeatingAt
         FROM speaker_identification_registrations r JOIN speaker_identification_people p ON p.id = r.person_id
         WHERE r.started_at > ? ORDER BY r.started_at`,
      )
      .bind(Date.now() - REGISTRATION_MS);
    const [registrations, people] = await this.db.batch([going, allPeople(this.db)]);
    return {
      registrations: (registrations.results as RegistrationRow[]).map(({ repeatingAt, ...r }) => ({
        ...r,
        needed: REGISTRATION_UTTERANCES,
        repeating: repeatingAt !== null,
      })),
      people: people.results as Person[],
    };
  }

  // Starts one for the person, in place of the one that goes on at the nui.
  // False when there is no such person.
  async start(nuiId: string, personId: number): Promise<boolean> {
    const { meta } = await this.db
      .prepare(
        `INSERT INTO speaker_identification_registrations (nui_id, person_id, started_at)
         SELECT ?, id, ? FROM speaker_identification_people WHERE id = ?
         ON CONFLICT (nui_id) DO UPDATE SET person_id = excluded.person_id, started_at = excluded.started_at, repeating_at = NULL, kept = 0, too_short = 0`,
      )
      .bind(nuiId, Date.now(), personId)
      .run();
    return meta.changes > 0;
  }

  // Ends the one at the nui. The voices that it kept stay.
  async stop(nuiId: string): Promise<void> {
    await this.db.prepare("DELETE FROM speaker_identification_registrations WHERE nui_id = ?").bind(nuiId).run();
  }

  // Whether one goes on at the nui.
  async open(nuiId: string | null): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 FROM speaker_identification_registrations WHERE nui_id = ? AND started_at > ?")
      .bind(nuiId ?? "", Date.now() - REGISTRATION_MS)
      .first();
    return row !== null;
  }

  // The nui begins to say the sentences. Returns how many were kept before, and
  // how many voices the person has with them, or null when no registration goes on.
  async startRepeating(nuiId: string | null): Promise<{ kept: number; voices: number } | null> {
    const now = Date.now();
    return await this.db
      .prepare(
        `UPDATE speaker_identification_registrations SET repeating_at = ? WHERE nui_id = ? AND started_at > ?
         RETURNING kept, (SELECT COUNT(*) FROM speaker_identification_voices v
           WHERE v.person_id = speaker_identification_registrations.person_id) AS voices`,
      )
      .bind(now, nuiId ?? "", now - REGISTRATION_MS)
      .first<{ kept: number; voices: number }>();
  }

  // Whether an utterance that began then repeats a sentence. One before the
  // nui began to say them answers another code.
  async takes(nuiId: string | null, began: number): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT 1 FROM speaker_identification_registrations WHERE ${TAKES}`)
      .bind(...takesParams(nuiId, began))
      .first();
    return row !== null;
  }

  // Keeps the voice in an utterance, or counts it as too short when there is
  // none. The registration ends with the last one that it needs. False when it
  // had ended since.
  async take(nuiId: string | null, began: number, voice: Float32Array | null): Promise<boolean> {
    const params = takesParams(nuiId, began);
    if (voice === null) {
      const { meta } = await this.db
        .prepare(`UPDATE speaker_identification_registrations SET too_short = too_short + 1 WHERE ${TAKES}`)
        .bind(...params)
        .run();
      return meta.changes > 0;
    }
    // A batch is one transaction, so two utterances at the same time do not
    // make one too many.
    const [kept] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO speaker_identification_voices (person_id, voice, at)
           SELECT person_id, ?, ? FROM speaker_identification_registrations WHERE ${TAKES}`,
        )
        .bind(voice.slice().buffer, Date.now(), ...params),
      this.db.prepare(`UPDATE speaker_identification_registrations SET kept = kept + 1 WHERE ${TAKES}`).bind(...params),
      this.db
        .prepare("DELETE FROM speaker_identification_registrations WHERE nui_id = ? AND kept >= ?")
        .bind(nuiId ?? "", REGISTRATION_UTTERANCES),
    ]);
    return kept.meta.changes > 0;
  }
}

// The registration at a nui that takes an utterance, by when it began.
const TAKES = "nui_id = ? AND repeating_at <= ? AND started_at > ?";
const takesParams = (nuiId: string | null, began: number) => [nuiId ?? "", began, began - REGISTRATION_MS] as const;
