import type { GitHub } from "../src/skills/coding/github";
import { normalizeCodeKana } from "../src/aquestalk/code";

export const bytesOf = (text: string) => new TextEncoder().encode(text).length;

// A source of the given size whose say string grows when it is rewritten for
// the chip, and by how many bytes.
export async function growingSource(bytes: number): Promise<{ source: string; growth: number }> {
  const head = 'say("1")\n#';
  const growth = bytesOf((await normalizeCodeKana(head)).code) - bytesOf(head);
  return { source: head + "x".repeat(bytes - bytesOf(head)), growth };
}

// GitHub for the coding agent, which has nothing.
export const noGitHub = (): GitHub => ({ files: async () => "", read: async () => "", search: async () => "" });
