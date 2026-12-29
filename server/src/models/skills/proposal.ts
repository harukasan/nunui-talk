import { z } from "zod";
import { toHiragana } from "../../aquestalk/normalize";

// What the LLM writes to offer a new skill. The server keeps it only as a
// SkillProposal, which SkillProposal.create makes after it checked it.
export const SkillProposalInput = z.object({
  name: z.string().describe("つくるわざの名前。ひらがなだけの短いことば（2〜12文字）。空白や記号は入れない"),
  summary: z.string().describe("わざの使いみちを1行で（「みらくるらいとの音にあわせて光る」）"),
  request: z
    .string()
    .describe("つくる人への詳しい説明。相手が頼んだこと、いつ何をするか、光・音・セリフ、どうなったら終わるか、を書く"),
});
export type SkillProposalInput = z.infer<typeof SkillProposalInput>;

// The fewest and the most characters of a name, and the most of a summary and
// a request.
const MIN_NAME = 2;
const MAX_NAME = 12;
const MAX_SUMMARY = 200;
const MAX_REQUEST = 4000;

// A checked proposal, which holds what the coding job needs: a name that the
// chip says and Skill.run("名前") calls, the use of the skill in one line, and
// the whole request, which is never cut. Only create makes one, so that what
// asks for a SkillProposal gets one that was checked, and not an object with
// the same fields.
export class SkillProposal {
  // Sets it apart from other objects of its fields; no field at run time.
  // oxlint-disable-next-line no-unused-private-class-members
  declare private readonly checked: true;

  private constructor(
    readonly name: string,
    readonly summary: string,
    readonly request: string,
  ) {}

  // The proposal that the LLM offered, checked and with its name in hiragana
  // (katakana becomes hiragana), or what is wrong with it, for the LLM to
  // write it again (Generator.fixProposal).
  static create(input: SkillProposalInput): SkillProposal | { problems: string[] } {
    const name = toHiragana(input.name.trim());
    const summary = input.summary.trim();
    const request = input.request.trim();
    const problems: string[] = [];
    const nameLength = [...name].length;
    if (!/^[ぁ-ゖー]+$/.test(name) || nameLength < MIN_NAME || nameLength > MAX_NAME) {
      problems.push(`name「${input.name}」: ひらがなだけで、${MIN_NAME}〜${MAX_NAME}文字にしてください`);
    }
    if (summary === "" || /[\r\n]/.test(summary) || [...summary].length > MAX_SUMMARY) {
      problems.push(`summary: 改行のない1行で、${MAX_SUMMARY}文字までにしてください`);
    }
    if (request === "" || [...request].length > MAX_REQUEST) {
      problems.push(`request: ${MAX_REQUEST}文字までにしてください。どうなったら終わるかも含めて、短くまとめてください`);
    }
    return problems.length > 0 ? { problems } : new SkillProposal(name, summary, request);
  }
}
