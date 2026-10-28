interface SayStringsModule {
  FS: { writeFile(path: string, data: string): void };
  callMain(args: string[]): number;
}
declare function createSayStrings(options: Record<string, unknown>): Promise<SayStringsModule>;
export default createSayStrings;
