interface MrbcModule {
  FS: { writeFile(path: string, data: string): void; readFile(path: string): Uint8Array };
  callMain(args: string[]): number;
}
declare function createMrbc(options: Record<string, unknown>): Promise<MrbcModule>;
export default createMrbc;
