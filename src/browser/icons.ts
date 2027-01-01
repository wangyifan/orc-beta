/** The icons of the page. All have a box of 16 px and the same stroke, and they take the color of the text. */
const PATHS = {
  back: "M10 3 5 8l5 5",
  blocked: "M2 6v4h2l3.5 3V3L4 6zM12 4.75v3.75M12 11.2v.05",
  clock: "M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0zM8 4.75V8l2.25 1.5",
  close: "m4 4 8 8M12 4l-8 8",
  down: "M8 3v10M3.5 8.5 8 13l4.5-4.5",
  message: "M3 3.5h10v7.25H7.75L5 13.25v-2.5H3z",
  minimap: "M1.75 2.75h12.5v10.5H1.75zM10.5 2.75v10.5M4.25 6h3.75M4.25 8h3.75M4.25 10h2",
  minimapOff: "M5 2.75h9.25V12M11 13.25H1.75V4M10.5 2.75v5.5M1.75 1.75l12.5 12.5",
  moon: "M13.25 9.75A5.75 5.75 0 0 1 6.25 2.75a5.75 5.75 0 1 0 7 7z",
  more: "M3 7.75v.5M8 7.75v.5M13 7.75v.5",
  mute: "M2 6v4h2l3.5 3V3L4 6zM10.5 6.25 14 9.75M14 6.25l-3.5 3.5",
  plus: "M8 3v10M3 8h10",
  reply: "M6 3 2.5 6.5 6 10M2.5 6.5H10a3.5 3.5 0 0 1 0 7H7",
  right: "M3 8h10M8.5 3.5 13 8l-4.5 4.5",
  sound: "M2 6v4h2l3.5 3V3L4 6zM10 6a3 3 0 0 1 0 4M12 4a5.7 5.7 0 0 1 0 8",
  sun: "M10.75 8a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0zM8 1.75v1M8 13.25v1M1.75 8h1M13.25 8h1M3.6 3.6l.7.7M11.7 11.7l.7.7M3.6 12.4l.7-.7M11.7 4.3l.7-.7",
  up: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
};

const SVG = "http://www.w3.org/2000/svg";

/** An icon says nothing to a screen reader, so its button needs a text or a label. */
export function icon(name: keyof typeof PATHS): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
