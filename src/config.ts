import type { ErrorCustomization } from "./index.js";

export type StringLength = (value: string) => number;
// Symbol rather than a string key so that user-supplied counters can never collide with it.
export const lengthBounds: unique symbol = Symbol("loculus.lengthBounds");
export interface LengthBounds {
  readonly perUnitMin: number;
  readonly perUnitMax: number;
  readonly nonEmptyMin: number;
}
export interface Config {
  readonly stringLength?: StringLength | undefined;
  readonly customError?: ErrorCustomization | undefined;
}
export let configuration: Config = {};
export function config(options?: Config): Readonly<Config> {
  if (options !== undefined) {
    const next = { ...configuration, ...options };
    if (next.stringLength !== undefined && typeof next.stringLength !== "function")
      throw new TypeError("Expected stringLength to be a function");
    if (next.customError !== undefined && typeof next.customError !== "function" && typeof next.customError !== "string")
      throw new TypeError("Expected customError to be a string or a function");
    configuration = next;
  }
  return configuration;
}
