interface PicorubyModule {
  FS: { writeFile(path: string, data: string): void; readFile(path: string): Uint8Array };
  callMain(args: string[]): number;
}
declare function createPicoruby(options: Record<string, unknown>): Promise<PicorubyModule>;
export default createPicoruby;
