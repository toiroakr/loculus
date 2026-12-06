import { test } from "node:test";
import assert from "node:assert/strict";
import * as l from "../src/index.js";

// Reference semantics: declared keys are read with `in`, so inherited values count, and unknown keys come from for...in, which includes inherited enumerable keys. Membership in the declared shape is an own-property lookup.
function reference(keys: string[], mode: "strict" | "passthrough" | "strip", raw: Record<string, unknown>) {
  const shape = Object.fromEntries(keys.map((key) => [key, true]));
  const output: Record<string, unknown> = {};
  for (const key of keys) if (key !== "__proto__" && key in raw) output[key] = raw[key];
  let unknown: string | undefined;
  if (mode === "strict") {
    for (const key in raw) if (!Object.hasOwn(shape, key)) { unknown = key; break; }
  } else if (mode === "passthrough") {
    for (const key in raw)
      if (key !== "__proto__" && !Object.hasOwn(shape, key))
        Object.defineProperty(output, key, { value: raw[key], enumerable: true, writable: true, configurable: true });
  }
  return unknown === undefined
    ? { value: output }
    : { issues: [{ message: `Unknown key: ${unknown}`, code: "unrecognized_key", path: [unknown] }] };
}

function inputs(keys: string[]): Record<string, unknown>[] {
  const base = Object.fromEntries(keys.map((key) => [key, 1]));
  const proto = { inherited: 1, [keys[0]!]: 99 };
  const withProto = Object.create(proto) as Record<string, unknown>;
  Object.assign(withProto, base);
  const ownProto = JSON.parse('{"__proto__":{"x":1}}') as Record<string, unknown>;
  Object.assign(ownProto, base);
  return [
    base,
    { ...base, extra: 2 },
    { extra: 2, ...base },
    { ...base, extra1: 2, extra2: 3 },
    { extra2: 3, ...base, extra1: 2 },
    { ...base, [`${keys[0]}x`]: 1 },
    { ...base, constructor: 1, toString: 2, hasOwnProperty: 3 },
    withProto,
    Object.assign(Object.create({ inherited: 1 }), base),
    ownProto,
    {},
  ];
}

for (const count of [0, 1, 5, 8, 9, 12, 20]) {
  for (const mode of ["strict", "passthrough", "strip"] as const) {
    test(`runtime ${mode} unknown keys with ${count} keys match own-property lookup`, () => {
      const keys = Array.from({ length: count }, (_, i) => `k${i}`);
      const schema = l.object(Object.fromEntries(keys.map((key) => [key, l.number({ optional: true })])), { unknownKeys: mode });
      for (const input of keys.length ? inputs(keys) : [{}, { extra: 1 }, Object.create({ inherited: 1 })]) {
        const actual = schema["~standard"].validate(input);
        const expected = reference(keys, mode, input);
        assert.deepEqual(actual, expected);
        if ("value" in actual && mode === "passthrough")
          assert.deepEqual(Object.keys(actual.value as object), Object.keys((expected as { value: object }).value));
      }
    });
  }
}

test("strict reports the first unknown key in for-in order, including inherited ones", () => {
  const schema = l.object({ a: l.number() });
  const child = Object.create({ inheritedFirst: 1 }) as Record<string, unknown>;
  child.a = 1;
  child.own = 2;
  assert.deepEqual(schema["~standard"].validate(child).issues?.map((issue) => issue.path), [["own"]]);
  assert.deepEqual(schema["~standard"].validate({ z: 1, y: 2, a: 1 }).issues?.map((issue) => issue.path), [["z"]]);
});

test("a declared __proto__ field is a known key in strict mode but never copied", () => {
  const schema = l.object({ ["__proto__"]: l.string({ optional: true }), a: l.number({ optional: true }) });
  const input = JSON.parse('{"__proto__":"x","a":1}') as unknown;
  assert.deepEqual(schema["~standard"].validate(input), { value: { a: 1 } });
  const undeclared = l.object({ a: l.number({ optional: true }) });
  assert.deepEqual(undeclared["~standard"].validate(input).issues?.map((issue) => issue.path), [["__proto__"]]);
});

test("passthrough drops an own __proto__ and keeps a key that was already written to output", () => {
  const schema = l.object({ a: l.number({ optional: true }) }, { unknownKeys: "passthrough" });
  const input = JSON.parse('{"__proto__":{"polluted":1},"extra":2}') as unknown;
  const result = schema["~standard"].validate(input) as { value: Record<string, unknown> };
  assert.deepEqual(result.value, { extra: 2 });
  assert.equal(Object.getPrototypeOf(result.value), Object.prototype);
});

test("strip ignores unknown keys at every size", () => {
  for (const count of [5, 8, 9, 12]) {
    const keys = Array.from({ length: count }, (_, i) => `k${i}`);
    const schema = l.object(Object.fromEntries(keys.map((key) => [key, l.number()])), { unknownKeys: "strip" });
    const input = { ...Object.fromEntries(keys.map((key) => [key, 1])), extra: 2 };
    assert.deepEqual(schema["~standard"].validate(input), { value: Object.fromEntries(keys.map((key) => [key, 1])) });
  }
});
