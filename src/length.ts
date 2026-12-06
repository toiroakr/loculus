import stringWidth from "string-width";
import { lengthBounds, type LengthBounds, type StringLength } from "./config.js";

// Tagging the counters (instead of importing them into index.ts and comparing by identity) keeps
// string-width and Intl.Segmenter out of bundles that never import "loculus/length".
function bounded(count: StringLength, bounds: Omit<LengthBounds, "owner">): StringLength {
  return Object.defineProperty(count, lengthBounds, { value: { ...bounds, owner: count } });
}

export function codeUnits(value: string): number {
  return value.length;
}
export const codePoints = /* @__PURE__ */ bounded(function codePoints(value: string): number {
  let count = 0;
  for (const point of value) count++;
  return count;
}, { perUnitMin: 0, perUnitMax: 1, nonEmptyMin: 1 });
let segmenter: Intl.Segmenter | undefined;
export const graphemes = /* @__PURE__ */ bounded(function graphemes(value: string): number {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let count = 0;
  for (const segment of segmenter.segment(value)) count++;
  return count;
}, { perUnitMin: 0, perUnitMax: 1, nonEmptyMin: 1 });
let encoder: TextEncoder | undefined;
export const utf8Bytes = /* @__PURE__ */ bounded(function utf8Bytes(value: string): number {
  encoder ??= new TextEncoder();
  return encoder.encode(value).length;
}, { perUnitMin: 1, perUnitMax: 3, nonEmptyMin: 1 });
export function utf16Bytes(value: string): number {
  return value.length * 2;
}
export function displayWidth(value: string): number {
  return stringWidth(value);
}
