import { codeId, compileMrb, PICORUBY_REVISION } from "../../picoruby/compile";

// The compiled code of a source, by the id that a nui asks for it.
export class SkillCode {
  readonly picoruby = PICORUBY_REVISION;

  private constructor(
    readonly id: string,
    readonly bytes: Uint8Array,
  ) {}

  // The code of a source as the server compiles it now, or why it does not compile.
  static async compile(source: string): Promise<SkillCode | { error: string }> {
    const compiled = await compileMrb(source);
    return compiled.ok ? new SkillCode(compiled.id, compiled.bytes) : { error: compiled.error };
  }

  // The id that the code of a source has, without compiling it.
  static idOf(source: string): Promise<string> {
    return codeId(source);
  }
}

// A compiled code as it was kept with a version.
export interface StoredCode {
  id: string;
  picoruby: string;
  versionId: number;
  bytes: Uint8Array;
  seconds: number;
}
