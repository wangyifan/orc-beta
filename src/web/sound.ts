import type { Sound } from "./api.ts";
import { readOwnFile } from "./ownfile.ts";

/** The sound file of the user, or the reason why the page cannot have it. */
export type SoundFile = { content: Buffer; type: string } | { problem: string };

/** Reads a file of `web.sounds`. It never throws, because a wrong sound must not stop the page. */
export function readSound(sound: Sound, path: string): SoundFile {
  const refuse = (problem: string): SoundFile => ({ problem: `"web.sounds.${sound}" in config.yaml: ${problem}` });
  try {
    const content = readOwnFile(path);
    const type = soundTypeOf(content);
    if (type !== undefined) return { content, type };
    if (isAppleSound(content)) {
      return refuse(`${path} is an AIFF or CAF file, which not all browsers can play. Run "afconvert -f WAVE -d LEI16 in.caf out.wav" on macOS to convert it`);
    }
    return refuse(`${path} is not a WAV, MP3, M4A, AAC or OGG file`);
  } catch (error) {
    return refuse((error as Error).message);
  }
}

/** Finds the type from the content, because the name can say anything. */
function soundTypeOf(content: Uint8Array): string | undefined {
  const start = startOf(content);
  if (/^RIFF....WAVE/s.test(start)) return "audio/wav";
  if (start.startsWith("OggS")) return "audio/ogg";
  // Videos and HEIC images have the same first bytes with another brand.
  if (/^....ftyp(M4A|M4B|mp4|iso)/s.test(start)) return "audio/mp4";
  if (start.startsWith("ID3")) return "audio/mpeg";
  // A file without a header starts with a frame: 11 or 12 bits that are 1, and then the version and the layer.
  const [first = 0, second = 0] = content;
  if (first === 0xff && (second & 0xe6) === 0xe2) return "audio/mpeg";
  if (first === 0xff && (second & 0xf6) === 0xf0) return "audio/aac";
  return undefined;
}

function isAppleSound(content: Uint8Array): boolean {
  return /^(FORM....AIF[FC]|caff)/s.test(startOf(content));
}

function startOf(content: Uint8Array): string {
  return String.fromCharCode(...content.subarray(0, 12));
}
