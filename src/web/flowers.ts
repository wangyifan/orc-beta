import { join } from "node:path";

/** The flowers of orc and the color next to each picture. A lead has one only if its domain file names it. */
export const FLOWERS = {
  poppy: "#ed4a3f",
  iris: "#6d3d9b",
  sunflower: "#fcc327",
  hydrangea: "#4b6cba",
  "tiger-lily": "#f57b25",
  dahlia: "#731c27",
  "water-lily": "#e58e9e",
  cosmos: "#bc337c",
  hellebore: "#8d9d32",
  passionflower: "#168385",
};

export type Flower = keyof typeof FLOWERS;

export const FLOWER_NAMES = Object.keys(FLOWERS) as Flower[];

// The same for src/web/ and dist/web/.
const PICTURES = join(import.meta.dirname, "../../web/flowers");

export function flowerPicture(flower: Flower): string {
  return join(PICTURES, `${flower}.webp`);
}

export function isFlower(name: string | undefined): name is Flower {
  return name !== undefined && Object.hasOwn(FLOWERS, name);
}
