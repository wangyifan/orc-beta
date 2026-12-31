import type { ErrorResult, Sound } from "../web/api.ts";
import { follow } from "./rings.ts";

interface Note {
  /** Seconds after the start of the sound. */
  at: number;
  frequency: number;
  volume: number;
  length: number;
}

/** The sounds of orc. Two notes that rise ask for an answer. One low and softer note says that a turn is done. */
const NOTES: Record<Sound, Note[]> = {
  question: [
    { at: 0, frequency: 659.26, volume: 0.13, length: 0.2 },
    { at: 0.13, frequency: 987.77, volume: 0.13, length: 0.32 },
  ],
  done: [{ at: 0, frequency: 440, volume: 0.09, length: 0.4 }],
};

const ATTACK_S = 0.008;
/** The output has a delay, for example with Bluetooth. Without this pause, the end of a sound could be cut off. */
const PAUSE_S = 0.4;
const FADE_S = 0.04;
/** A sound that comes later than this has lost its meaning. */
const MAX_DELAY_MS = 2_000;

interface Ring {
  /** Resolves when the sound is over. */
  ended: Promise<void>;
  /** Fades the sound out. A sudden stop would click. */
  stop(): void;
}

/** Plays a sound of orc, or the file of the user for it. Also works with an OfflineAudioContext. */
export function ring(context: BaseAudioContext, sound: Sound, file?: AudioBuffer): Ring {
  const output = new GainNode(context);
  output.connect(context.destination);
  const start = context.currentTime + 0.02;
  const end = file ? playFile(output, file, start) : Math.max(...NOTES[sound].map((note) => playNote(output, note, start)));
  const silence = new ConstantSourceNode(context, { offset: 0 });
  silence.connect(context.destination);
  silence.start();
  silence.stop(end + PAUSE_S);
  return {
    ended: new Promise((resolve) => silence.addEventListener("ended", () => resolve())),
    stop: () => output.gain.setTargetAtTime(0, context.currentTime, FADE_S / 5),
  };
}

/** Returns the time of the end. */
function playFile(output: AudioNode, buffer: AudioBuffer, start: number): number {
  const source = new AudioBufferSourceNode(output.context, { buffer });
  source.connect(output);
  source.start(start);
  return start + buffer.duration;
}

/** Returns the time of the end. */
function playNote(output: AudioNode, { at, frequency, volume, length }: Note, start: number): number {
  const [from, to] = [start + at, start + at + length];
  const gain = new GainNode(output.context, { gain: 0 });
  gain.gain.setValueAtTime(0, from);
  gain.gain.linearRampToValueAtTime(volume, from + ATTACK_S);
  gain.gain.exponentialRampToValueAtTime(volume / 1000, to);
  const oscillator = new OscillatorNode(output.context, { type: "sine", frequency });
  oscillator.connect(gain).connect(output);
  oscillator.start(from);
  oscillator.stop(to);
  return to;
}

/** The audio of the page. The browser blocks it until the user has clicked or pressed a key in the page. */
export class Speaker {
  isBlocked = true;
  /** Says for each sound why the page does not play the file of the user. */
  readonly problems = new Map<Sound, string>();
  private context: AudioContext | undefined;
  /** The sound files of the user, as far as there are any. The page loads them once. */
  private files: Record<Sound, Promise<AudioBuffer | undefined>> | undefined;
  /** The sound that plays now, or that waits for the browser. */
  private playing: { sound: Sound; ring?: Ring } | undefined;
  /** True if a "done" waits for the end of a question. */
  private isDoneNext = false;
  private readonly changed: () => void;

  /** `changed` runs when the sound is not blocked any more, and when there is a problem. */
  constructor(changed: () => void) {
    this.changed = changed;
  }

  /** Call it again in each click or key until the sound is not blocked any more. */
  async start(): Promise<void> {
    if (!this.isBlocked || !(await this.wake())) return;
    if (this.isBlocked) {
      this.isBlocked = false;
      this.changed();
    }
    this.rest();
  }

  async play(sound: Sound): Promise<void> {
    const next = follow(this.playing?.sound, sound);
    if (next === "wait") this.isDoneNext = true;
    if (next !== "play") return;
    this.playing?.ring?.stop();
    const present: typeof this.playing = { sound };
    this.playing = present;
    const asked = Date.now();
    const context = await this.wake();
    const file = await this.files?.[sound];
    // A question or the user can have stopped it in the meantime.
    if (this.playing !== present) return this.rest();
    if (context && Date.now() - asked < MAX_DELAY_MS) {
      present.ring = ring(context, sound, file);
      await present.ring.ended;
      if (this.playing !== present) return this.rest();
    }
    this.playing = undefined;
    if (this.isDoneNext) {
      this.isDoneNext = false;
      void this.play("done");
    }
    this.rest();
  }

  stop(): void {
    this.playing?.ring?.stop();
    this.playing = undefined;
    this.isDoneNext = false;
  }

  /** Waits as long as the browser blocks the sound. */
  private wake(): Promise<AudioContext | undefined> {
    const context = (this.context ??= new AudioContext());
    this.files ??= { question: this.load(context, "question"), done: this.load(context, "done") };
    return context.resume().then(
      () => context,
      () => undefined,
    );
  }

  private async load(context: AudioContext, sound: Sound): Promise<AudioBuffer | undefined> {
    try {
      const response = await fetch(`/api/sound?name=${sound}`);
      if (response.status === 204) return undefined;
      if (!response.ok) throw new Error(((await response.json()) as ErrorResult).error);
      const content = await response.arrayBuffer();
      return await context.decodeAudioData(content).catch(() => {
        throw new Error(`This browser cannot play the file of "web.sounds.${sound}" in config.yaml`);
      });
    } catch (error) {
      this.problems.set(sound, (error as Error).message);
      this.changed();
      return undefined;
    }
  }

  /** An audio context that runs keeps the audio device busy, also without a sound. */
  private rest(): void {
    if (this.playing === undefined) void this.context?.suspend();
  }
}
