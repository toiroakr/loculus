import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import * as l from "../src/index.js";
import { codePoints, utf8Bytes } from "../src/length.js";

const segment = fc.oneof(
  fc.string({ maxLength: 12 }).filter((key) => !key.includes(".")),
  fc.constantFrom("__proto__", "constructor", "prototype", "toString", ""),
);

function flatten(
  value: Record<string, unknown>,
  prefix: string[] = [],
): [string, unknown][] {
  return Object.entries(value).flatMap(([key, child]) => {
    const path = [...prefix, key];
    return child !== null && typeof child === "object"
      ? flatten(child as Record<string, unknown>, path)
      : [[path.join("."), child] as [string, unknown]];
  });
}

test("unflatten round-trips dotted string fields including prototype-like names", () => {
  fc.assert(
    fc.property(
      fc.dictionary(
        fc
          .array(segment, { minLength: 3, maxLength: 3 })
          .map((path) => path.join(".")),
        fc.string(),
        { maxKeys: 15 },
      ),
      (input) => {
        const shape = Object.fromEntries(
          Object.keys(input).map((key) => [key, l.string()]),
        );
        const output = l.parse(l.unflatten(l.object(shape)), input);
        assert.deepEqual(
          Object.fromEntries(flatten(output)),
          Object.fromEntries(Object.entries(input)),
        );
        assert.equal(Object.getPrototypeOf(output), Object.prototype);
      },
    ),
    { numRuns: 300 },
  );
});

test("numeric string validation agrees with integer bounds", () => {
  fc.assert(
    fc.property(fc.integer(), fc.integer(), fc.integer(), (value, a, b) => {
      const lower = Math.min(a, b);
      const upper = Math.max(a, b);
      const result = l.safeParse(
        l.number({ integer: true, gte: lower, lte: upper }),
        String(value),
      );
      if (value >= lower && value <= upper) {
        assert.deepEqual(result, { value });
      } else {
        assert.ok(result.issues?.length);
      }
    }),
    { numRuns: 300 },
  );
});

test("string bounds respect code points and UTF-8 bytes for arbitrary UTF-16 input", () => {
  const text = fc
    .array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 60 })
    .map((units) => String.fromCharCode(...units));
  fc.assert(
    fc.property(text, (value) => {
      for (const [length, size] of [
        [codePoints, Array.from(value).length],
        [utf8Bytes, Buffer.byteLength(value)],
      ] as const) {
        assert.equal(
          l.parse(l.string({ length, min: size, max: size }), value),
          value,
        );
        assert.ok(
          l.safeParse(l.string({ length, min: size + 1 }), value).issues,
        );
        if (size > 0)
          assert.ok(
            l.safeParse(l.string({ length, max: size - 1 }), value).issues,
          );
      }
    }),
    { numRuns: 300 },
  );
});

test("array numeric conversion preserves element values and order", () => {
  fc.assert(
    fc.property(fc.array(fc.integer(), { maxLength: 50 }), (values) => {
      assert.deepEqual(
        l.parse(l.array(l.number({ integer: true })), values.map(String)),
        values,
      );
    }),
    { numRuns: 300 },
  );
});
