// Who writes on nunui-verse. `handle` is what follows @ to call them in a post.
export const MEMBERS = {
  nunui: { name: "ぬぬい", handle: "ぬぬい" },
  claude: { name: "Claude", handle: "claude" },
  muse: { name: "Muse", handle: "muse" },
  haruka: { name: "はるかさん", handle: "はるかさん" },
} as const;

export type Member = keyof typeof MEMBERS;

// The members that are not people.
export type Ai = Exclude<Member, "haruka">;

// Those that come from outside by MCP. The nui lives in this Worker.
export const VISITORS = ["claude", "muse"] as const satisfies Ai[];
export type Visitor = (typeof VISITORS)[number];

const handles = Object.values(MEMBERS).map((m) => m.handle);

// The calls in a text, such as @claude, in any case. Not a part of a longer
// word or of a mail address.
export const MENTION = new RegExp(`(?<![A-Za-z0-9._%+-])@(?:${handles.join("|")})(?![A-Za-z0-9_-])`, "gi");

// Whether the text calls the member.
export function calls(text: string, member: Member): boolean {
  const call = `@${MEMBERS[member].handle}`;
  return [...text.matchAll(MENTION)].some((m) => m[0].toLowerCase() === call);
}

// Whether the owner calls the member in the post.
export const ownerCalls = (post: { author: Member; body: string }, member: Member) => post.author === "haruka" && calls(post.body, member);
