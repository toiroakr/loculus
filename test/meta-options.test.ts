import { test } from "node:test";
import assert from "node:assert/strict";
import * as l from "../src/index.js";
import { codePoints } from "../src/length.js";

test("constraint options are exposed on meta with only the constrained keys", () => {
  assert.deepEqual(l.string({ min: 1, max: 9, trim: true }).meta.stringOptions, { min: 1, max: 9, trim: true });
  assert.deepEqual(l.string({ pattern: /a/, length: codePoints }).meta.stringOptions, { length: codePoints, pattern: /a/ });
  assert.deepEqual(l.number({ gte: 1, lt: 5, integer: true }).meta.numberOptions, { gte: 1, lt: 5, integer: true });
  assert.deepEqual(l.array(l.string(), { min: 1, wrapScalar: true }).meta.arrayOptions, { min: 1, wrapScalar: true });
  assert.equal(l.string().meta.stringOptions, undefined);
  assert.equal(l.string({ optional: true, error: "x" }).meta.stringOptions, undefined);
  assert.equal(l.number().meta.numberOptions, undefined);
  assert.equal(l.array(l.string()).meta.arrayOptions, undefined);
});

test("meta options keep the values given at construction even if the caller mutates its options", () => {
  const options = { min: 1 } as { min: number; max?: number };
  const schema = l.string(options);
  options.min = 5;
  options.max = 7;
  assert.deepEqual(schema.meta.stringOptions, { min: 1 });
  const bounds = { gte: 1 } as { gte: number; lte?: number };
  const number = l.number(bounds);
  bounds.lte = 3;
  assert.deepEqual(number.meta.numberOptions, { gte: 1 });
});

test("meta options are stable, enumerable, and survive wrappers and spreading", () => {
  const schema = l.string({ min: 2 });
  assert.equal(schema.meta.stringOptions, schema.meta.stringOptions);
  assert.ok(Object.keys(schema.meta).includes("stringOptions"));
  assert.deepEqual({ ...schema.meta }.stringOptions, { min: 2 });
  assert.deepEqual(l.refine(schema, () => true, "no").meta.stringOptions, { min: 2 });
  assert.deepEqual(l.transform(l.number({ gt: 0 }), value => value + 1).meta.numberOptions, { gt: 0 });
});
