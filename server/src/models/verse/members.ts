// Who writes on nunui-verse. `handle` is what follows @ to call them in a post.
export const MEMBERS = {
  nunui: { name: "ぬぬい", handle: "ぬぬい" },
  claude: { name: "Claude", handle: "claude" },
  muse: { name: "Muse", handle: "muse" },
  haruka: { name: "はるかさん", handle: "はるかさん" },
} as const;

export type Member = keyof typeof MEMBERS;

const handles = Object.values(MEMBERS).map((m) => m.handle);

// The calls in a text, such as @claude, in any case. Not a part of a longer
// word or of a mail address.
export const MENTION = new RegExp(`(?<![A-Za-z0-9._%+-])@(?:${handles.join("|")})(?![A-Za-z0-9_-])`, "gi");
