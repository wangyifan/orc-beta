import { join } from "node:path";

/**
 * The pictures of orc that only the user chooses, and the color next to each one. A lead has one only if its domain file
 * names it. The key of a set is its directory in `web/`.
 */
export const EXTRA_PICTURES = {
  flowers: {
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
    anemone: "#303745",
    rose: "#f99c65",
    cornflower: "#3347c9",
    daffodil: "#f8db68",
    pansy: "#b15723",
  },
  birds: {
    cardinal: "#dc3628",
    kingfisher: "#288da1",
    oriole: "#fbbd09",
    owl: "#c7955c",
    flamingo: "#ef8494",
    toucan: "#fc810c",
    peacock: "#1c41af",
    hummingbird: "#128846",
    hoopoe: "#de7935",
    starling: "#823c94",
    macaw: "#156eb8",
    crane: "#c53531",
    "mandarin-duck": "#df6e36",
    raven: "#2f3449",
    shoebill: "#666e85",
  },
};

/** A picture that orc ships, with the color next to it. */
export interface Shipped {
  name: string;
  path: string;
  color: string;
}

// The same for src/web/ and dist/web/.
const WEB = join(import.meta.dirname, "../../web");

export function findExtraPicture(name: string | undefined): Shipped | undefined {
  if (name === undefined) return undefined;
  for (const [set, colors] of Object.entries<Record<string, string>>(EXTRA_PICTURES)) {
    if (Object.hasOwn(colors, name)) return { name, path: join(WEB, set, `${name}.webp`), color: colors[name]! };
  }
  return undefined;
}
