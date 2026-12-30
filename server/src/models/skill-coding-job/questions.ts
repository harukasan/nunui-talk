import { SkillCodingJob } from "./job";
import type { SkillCodingJobQuestion } from "./values";

// What the coding agent asks the one who wanted the skill (the tool
// ask_question), while its job waits (state waiting_owner). The nui gets the
// question as a code of the server when it asks how the job goes on
// (skill.coding_job_news of ぬいRPC). The code says it, listens, and gives the
// answer back by the id of the question with Skill.answer_question
// (skill.answer_question), and the job goes on. When nobody answers, the agent
// goes on with its first choice.

// How often the nui asks a question, and how long after the first time it asks
// again: it was not heard, or a tap or a talk came first.
export const MAX_ASKS = 2;
export const ASK_AGAIN_MS = 60_000;
// How long the job waits for the answer. Besides the two times of asking, a
// talk or a code on the nui may come first.
export const ANSWER_TIMEOUT = "5 minutes";

// About how long questionCode runs, besides say and listen.
export const QUESTION_SECONDS = 5;

// The type of the event that tells the Workflow of the job that the question of
// turn n was answered. Each question has its own, so that an answer that comes
// late does not end the wait for the next.
export const answerEvent = (n: number) => `answer-${n}`;

// Whether a code calls Skill.answer_question, which only the code of the server
// may.
export function usesAnswerQuestion(code: string): boolean {
  return /\banswer_question\b/.test(code);
}

// The code that asks. ask_question let only kana, digits and a few signs into
// the question and the choices, so that they cannot end their Ruby strings.
export function questionCode(name: string, { id, question, choices, asked }: SkillCodingJobQuestion): string {
  const last = asked + 1 >= MAX_ASKS;
  return [
    `say("${name}の/わざの/ことで、${asked > 0 ? "もういちど/" : ""}おしえてね。${question}")`,
    `answer = listen(${JSON.stringify(choices)}, other: true)`,
    "if answer.nil?",
    ...(last
      ? [`  Skill.answer_question("${id}", nil)`, `  say("じゃあ、${choices[0]}で/つくるね。")`]
      : ['  say("また/あとで/きくね。")']),
    `elsif Skill.answer_question("${id}", answer)`,
    '  say("わかった、ありがとう。つづきを/つくるね。")',
    "else",
    '  say("ごめんね、もう/きめて/つくって/いるよ。")',
    "end",
  ].join("\n");
}

// The questions of the coding jobs, as the nuis ask them. Tests pass a fake.
export interface SkillCodingJobQuestions {
  // The question that the nui asks now, with the name of the skill, or null
  // when there is none, or it was asked just before or often enough.
  next(nuiId: string | null): Promise<{ name: string; question: SkillCodingJobQuestion } | null>;
  // Counts that the nui was given the question.
  asked(id: string): Promise<void>;
  // Keeps the answer to a question of the nui, null when nobody answered, and
  // lets the job go on. False when the job does not wait for it any more.
  answer(nuiId: string | null, id: string, answer: string | null): Promise<boolean>;
}

// goOn tells what runs the job (the Workflow) that the question of turn n was
// answered. When that fails, the job goes on once the time for the answer is
// over, with the answer that was kept.
export function storedSkillCodingJobQuestions(
  db: D1Database,
  now: () => number = Date.now,
  goOn: (skillCodingJobId: string, n: number) => Promise<void> = async () => {},
): SkillCodingJobQuestions {
  return {
    next: (nuiId) => SkillCodingJob.questionToAsk(db, nuiId ?? "", { asks: MAX_ASKS, before: now() - ASK_AGAIN_MS }),
    asked: (id) => SkillCodingJob.questionAsked(db, id, now()),
    async answer(nuiId, id, answer) {
      const answered = await SkillCodingJob.answerQuestion(db, nuiId ?? "", id, answer, now());
      if (!answered) return false;
      try {
        await goOn(answered.skillCodingJobId, answered.n);
      } catch (e) {
        console.warn({ skillCodingJobId: answered.skillCodingJobId, answerEvent: e instanceof Error ? e.message : String(e) });
      }
      return true;
    },
  };
}
