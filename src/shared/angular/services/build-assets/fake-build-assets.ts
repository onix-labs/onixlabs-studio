/**
 * Stands in for the reader of the build's own files in a spec, answering from a fixed set of files and
 * counting the reads.
 */
export class FakeBuildAssets {
  /**
   * Holds how many times each file was read.
   */
  public readonly reads: Map<string, number> = new Map<string, number>();

  /**
   * Initializes a new instance of the {@link FakeBuildAssets} class.
   * @param files The files the build has, by name, as parsed.
   */
  public constructor(private readonly files: Readonly<Record<string, unknown>> = {}) {}

  /**
   * Reads one of the files.
   * @param name The file's name.
   * @returns Returns a promise of its content, or undefined when there is no such file.
   */
  public read(name: string): Promise<unknown> {
    this.reads.set(name, (this.reads.get(name) ?? 0) + 1);
    return Promise.resolve(this.files[name]);
  }
}
