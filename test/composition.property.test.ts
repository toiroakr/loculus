import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import * as l from "../src/index.js";
import { jsonSchema } from "../src/json-schema.js";
import { codeUnits, graphemes, utf16Bytes } from "../src/length.js";

type Generated =
  string | number | boolean | Generated[] | { [key: string]: Generated };
interface Case {
  schema: l.Field<unknown, Generated, false>;
  input: unknown;
  output: unknown;
}
const leaf: fc.Arbitrary<Case> = fc.oneof(
  fc.integer().map((value) => ({
    schema: l.number({ integer: true }),
    input: String(value),
    output: value,
  })),
  fc.boolean().map((value) => ({
    schema: l.boolean(),
    input: String(value),
    output: value,
  })),
  fc
    .string()
    .map((value) => ({ schema: l.string(), input: value, output: value })),
);
const nested: (depth: number) => fc.Arbitrary<Case> = fc.memo((depth) => {
  if (depth <= 1) return leaf;
  const child = nested(depth - 1);
  return fc.oneof(
    leaf,
    child.map((value) => ({
      schema: l.array(value.schema),
      input: [value.input, value.input],
      output: [value.output, value.output],
    })),
    fc
      .dictionary(
        fc.oneof(fc.string({ maxLength: 12 }), fc.constant("__proto__")),
        child,
        { maxKeys: 4 },
      )
      .map((values) => ({
        schema: l.object(
          Object.fromEntries(
            Object.entries(values).map(([key, value]) => [key, value.schema]),
          ),
        ),
        input: Object.fromEntries(
          Object.entries(values).map(([key, value]) => [key, value.input]),
        ),
        output: Object.fromEntries(
          Object.entries(values)
            .filter(([key]) => key !== "__proto__")
            .map(([key, value]) => [key, value.output]),
        ),
      })),
  );
});

test("nested object and array coercion preserves structure and does not mutate input", () => {
  fc.assert(
    fc.property(nested(4), ({ schema, input, output }) => {
      const before = structuredClone(input);
      assert.deepEqual(l.parse(schema, input), output);
      assert.deepEqual(schema["~standard"].validate(input), { value: output });
      assert.deepEqual(input, before);
    }),
    { numRuns: 300 },
  );
});

test("unknown-key modes consistently reject, remove or preserve extra fields", () => {
  fc.assert(
    fc.property(
      fc.string(),
      fc.dictionary(
        fc.string().filter((key) => key !== "known"),
        fc.jsonValue(),
        { minKeys: 1, maxKeys: 8 },
      ),
      (known, extra) => {
        const input = { ...extra, known };
        assert.ok(l.safeParse(l.object({ known: l.string() }), input).issues);
        assert.deepEqual(
          l.parse(
            l.object({ known: l.string() }, { unknownKeys: "strip" }),
            input,
          ),
          { known },
        );
        assert.deepEqual(
          l.parse(
            l.object({ known: l.string() }, { unknownKeys: "passthrough" }),
            input,
          ),
          Object.fromEntries(
            Object.entries(input).filter(([key]) => key !== "__proto__"),
          ),
        );
      },
    ),
    { numRuns: 300 },
  );
});

test("discriminator coercion selects the correct branch and keeps nested issue paths", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 10000 }),
      fc.string(),
      (tag, value) => {
        const schema = l.discriminatedUnion("kind", [
          l.object({ kind: l.literal(tag), value: l.string() }),
          l.object({ kind: l.literal(tag + 1), value: l.number() }),
        ]);
        assert.deepEqual(l.parse(schema, { kind: String(tag), value }), {
          kind: tag,
          value,
        });
        const failure = l.safeParse(
          l.object({ items: l.array(l.object({ value: l.string() })) }),
          {
            items: [{ kind: String(tag), value: null }],
          },
        );
        assert.deepEqual(failure.issues?.[0]?.path, ["items", 0, "value"]);
      },
    ),
    { numRuns: 300 },
  );
});

test("transform and refine compose after coercion", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: -10000, max: 10000 }),
      fc.integer({ min: -10000, max: 10000 }),
      (value, offset) => {
        const schema = l.refine(
          l.transform(l.number({ integer: true }), (parsed) => parsed + offset),
          (parsed) => parsed >= 0,
          "Expected a nonnegative transformed value",
        );
        const result = l.safeParse(schema, String(value));
        if (value + offset >= 0)
          assert.deepEqual(result, { value: value + offset });
        else assert.ok(result.issues?.length);
      },
    ),
    { numRuns: 300 },
  );
});

test("kebab and camel unflattening agree on generated nested groups", () => {
  const word = fc
    .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), {
      minLength: 2,
      maxLength: 10,
    })
    .map((chars) => chars.join(""));
  fc.assert(
    fc.property(word, word, fc.string(), (group, field, value) => {
      const camel = group + field[0]!.toUpperCase() + field.slice(1);
      const expected = { [group]: { [field]: value } };
      for (const [style, key] of [
        ["kebab", `${group}-${field}`],
        ["camel", camel],
      ] as const) {
        const schema = l.unflatten(l.object({ [key]: l.string() }), {
          style,
          prefixes: [group],
        });
        assert.deepEqual(l.parse(schema, { [key]: value }), expected);
      }
    }),
    { numRuns: 300 },
  );
});

test("all remaining string length counters honor exact bounds", () => {
  const text = fc
    .array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 40 })
    .map((chars) => String.fromCharCode(...chars));
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  fc.assert(
    fc.property(text, (value) => {
      for (const [length, expected] of [
        [codeUnits, value.length],
        [utf16Bytes, value.length * 2],
        [graphemes, [...segmenter.segment(value)].length],
      ] as const) {
        assert.equal(length(value), expected);
        assert.equal(
          l.parse(l.string({ length, min: expected, max: expected }), value),
          value,
        );
        assert.ok(
          l.safeParse(l.string({ length, min: expected + 1 }), value).issues,
        );
      }
    }),
    { numRuns: 300 },
  );
});

test("JSON Schema preserves generated literal choices in both directions and drafts", () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.string(), { minLength: 1, maxLength: 10 }),
      (values) => {
        const schema = jsonSchema(l.literal(values as [string, ...string[]]))[
          "~standard"
        ].jsonSchema;
        for (const target of ["draft-07", "draft-2020-12"]) {
          for (const convert of [schema.input, schema.output]) {
            const result = convert({ target });
            if (values.length === 1) assert.equal(result.const, values[0]);
            else assert.deepEqual(result.enum, values);
          }
        }
      },
    ),
    { numRuns: 300 },
  );
});
