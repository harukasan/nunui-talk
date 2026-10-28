interface SaysModule {
  FS: { writeFile(path: string, data: string): void };
  callMain(args: string[]): number;
}
declare function createSays(options: Record<string, unknown>): Promise<SaysModule>;
export default createSays;
