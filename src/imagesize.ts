export interface Size {
  width: number;
  height: number;
}

/** Reads the size of an image in pixels from the start of its content. Returns undefined if it is damaged. */
export function sizeOf(type: string, start: Buffer): Size | undefined {
  try {
    const size = SIZES[type]?.(start);
    return size && size.width > 0 && size.height > 0 ? size : undefined;
  } catch (error) {
    // The content ends before the size.
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

const SIZES: Record<string, (start: Buffer) => Size | undefined> = {
  "image/png": (start) => ({ width: start.readUInt32BE(16), height: start.readUInt32BE(20) }),
  "image/gif": (start) => ({ width: start.readUInt16LE(6), height: start.readUInt16LE(8) }),
  "image/webp": sizeOfWebp,
  "image/jpeg": sizeOfJpeg,
};

/** The three formats of WebP: lossy, lossless, and the one with more parts, such as an animation. */
function sizeOfWebp(start: Buffer): Size | undefined {
  switch (start.toString("latin1", 12, 16)) {
    case "VP8 ":
      return { width: start.readUInt16LE(26) & 0x3fff, height: start.readUInt16LE(28) & 0x3fff };
    case "VP8L": {
      const bits = start.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case "VP8X":
      return { width: start.readUIntLE(24, 3) + 1, height: start.readUIntLE(27, 3) + 1 };
    default:
      return undefined;
  }
}

/** The size is in the segment that starts the frame. Ignores a rotation in the EXIF data. */
function sizeOfJpeg(start: Buffer): Size | undefined {
  for (let at = 2; start.readUInt8(at) === 0xff; ) {
    const marker = start.readUInt8(at + 1);
    // C4, C8 and CC have the same first digit, and are tables.
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { width: start.readUInt16BE(at + 7), height: start.readUInt16BE(at + 5) };
    // A second FF is only a filler.
    at += marker === 0xff ? 1 : 2 + start.readUInt16BE(at + 2);
  }
  return undefined;
}
