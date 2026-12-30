// A person whose voice is registered, for the dashboard.
export interface Person {
  id: number;
  name: string;
  // How many utterances the voice is known from.
  voices: number;
  createdAt: number;
  // 1 for the owner of the nuis, whom they call マスター.
  owner: 0 | 1;
}

// Reads the people, with others in a batch.
export const allPeople = (db: D1Database) =>
  db.prepare(
    `SELECT p.id, p.name, COUNT(v.id) AS voices, p.created_at AS createdAt, p.owner FROM speaker_identification_people p
     LEFT JOIN speaker_identification_voices v ON v.person_id = p.id GROUP BY p.id ORDER BY p.id`,
  );

// The people whose voices the nuis remember. All the nuis know the same people.
export class People {
  constructor(private readonly db: D1Database) {}

  async all(): Promise<Person[]> {
    return (await allPeople(this.db).all<Person>()).results;
  }

  // Adds a person without a voice yet, and returns the id, or null when there
  // is one of that name.
  async add(name: string): Promise<number | null> {
    const row = await this.db
      .prepare("INSERT INTO speaker_identification_people (name, created_at) VALUES (?, ?) ON CONFLICT (name) DO NOTHING RETURNING id")
      .bind(name, Date.now())
      .first<{ id: number }>();
    return row?.id ?? null;
  }

  // Makes the person the owner in place of another, or nobody with null. False
  // when there is no such person.
  async setOwner(id: number | null): Promise<boolean> {
    if (id !== null) {
      const found = await this.db.prepare("SELECT 1 FROM speaker_identification_people WHERE id = ?").bind(id).first();
      if (found === null) return false;
    }
    // IS, as nobody is = NULL.
    await this.db.prepare("UPDATE speaker_identification_people SET owner = (id IS ?)").bind(id).run();
    return true;
  }

  // Deletes a person with the voice, and ends their registration. False when
  // there is no such person.
  async delete(id: number): Promise<boolean> {
    // RETURNING, as the count of changes has the rows that the foreign keys delete.
    const row = await this.db.prepare("DELETE FROM speaker_identification_people WHERE id = ? RETURNING id").bind(id).first();
    return row !== null;
  }
}
