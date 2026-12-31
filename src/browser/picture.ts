/**
 * Decides when an avatar shows its picture. The letters stay until the picture is there, and they come back if it
 * cannot load. It has no DOM, so that a test can run it.
 */
export class Picture<T> {
  private readonly load: (version: string) => T | Promise<T>;
  private readonly show: (picture: T | undefined) => void;
  private version: string | undefined;

  /** `load` returns the picture itself if the browser has it already. `show` gets undefined for the letters. */
  constructor(load: (version: string) => T | Promise<T>, show: (picture: T | undefined) => void) {
    this.load = load;
    this.show = show;
  }

  /** The same version changes nothing. Before a new version is there, the old picture stays. */
  update(version: string | undefined): void {
    if (version === this.version) return;
    this.version = version;
    const picture = version === undefined ? undefined : this.load(version);
    if (!(picture instanceof Promise)) return this.show(picture);
    const showIfCurrent = (loaded?: T) => {
      if (version === this.version) this.show(loaded);
    };
    picture.then(showIfCurrent, () => showIfCurrent());
  }
}
