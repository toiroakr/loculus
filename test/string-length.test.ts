import assert from "node:assert/strict";
import { test } from "node:test";
import * as l from "../src/index.js";
import { codeUnits, codePoints, graphemes, displayWidth, utf8Bytes, utf16Bytes } from "../src/length.js";

test("length counters distinguish encoding, code points, graphemes and display columns", () => {
  for (const [value, expected] of [
    ["", [0, 0, 0, 0, 0, 0]],
    ["Aあｱ", [3, 3, 3, 4, 7, 6]],
    ["😀", [2, 1, 1, 2, 4, 4]],
    ["e\u0301", [2, 2, 1, 1, 3, 4]],
    ["👨‍👩‍👧‍👦", [11, 7, 1, 2, 25, 22]],
    ["🇯🇵", [4, 2, 1, 2, 8, 8]],
    ["\ud800", [1, 1, 1, 0, 3, 2]],
  ] as const) {
    assert.deepEqual([codeUnits, codePoints, graphemes, displayWidth, utf8Bytes, utf16Bytes].map(count => count(value)), expected, value);
  }
  assert.equal(displayWidth("\u001b[31mあ\u001b[0m"), 2);
  assert.equal(displayWidth("a\n\tb"), 2);
});

test("string bounds use the selected counter after trimming", () => {
  for (const [length, value, count] of [
    [codeUnits, "😀", 2], [codePoints, "😀", 1], [graphemes, "👨‍👩‍👧‍👦", 1],
    [displayWidth, "あ", 2], [utf8Bytes, "あ", 3], [utf16Bytes, "あ", 2],
  ] as const) {
    assert.equal(l.parse(l.string({ length, trim: true, min: count, max: count }), ` ${value} `), value);
    assert.ok(l.safeParse(l.string({ length, min: count + 1 }), value).issues);
    assert.ok(l.safeParse(l.string({ length, max: count - 1 }), value).issues);
  }
  assert.ok(l.safeParse(l.string({ max: 1 }), "😀").issues);
  let calls = 0;
  const length = (value: string) => { calls++; return value.replaceAll(" ", "").length; };
  assert.equal(l.parse(l.string({ length, min: 2, max: 2 }), "a b"), "a b");
  assert.equal(calls, 1);
  const optional = l.string({ length, optional: true });
  assert.equal(l.parse(optional, undefined), undefined);
  assert.equal(l.parse(optional, "anything"), "anything");
  assert.equal(calls, 1);
});

test("application defaults affect existing schemas and explicit counters take precedence", () => {
  const schema = l.object({ text: l.string({ max: 1 }), rows: l.array(l.string({ max: 1 })) });
  const explicit = l.string({ length: codeUnits, max: 1 });
  try {
    l.config({ stringLength: graphemes });
    l.config({});
    assert.deepEqual(l.parse(schema, { text: "👨‍👩‍👧‍👦", rows: ["e\u0301"] }), { text: "👨‍👩‍👧‍👦", rows: ["e\u0301"] });
    assert.ok(l.safeParse(explicit, "😀").issues);
    assert.equal(l.countString("e\u0301"), 1);
    l.config({ stringLength: utf8Bytes });
    assert.ok(l.safeParse(schema, { text: "あ", rows: [] }).issues);
    assert.equal(l.countString("あ"), 3);
    l.config({ stringLength: undefined });
    assert.equal(l.countString("😀"), 2);
    assert.ok(l.safeParse(schema, { text: "😀", rows: [] }).issues);
  } finally {
    l.config({ stringLength: undefined });
  }
});

test("invalid custom counts fail clearly and missing values bypass the counter", () => {
  for (const count of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => l.parse(l.string({ length: () => count, max: 1 }), "x"), RangeError);
  }
  const length = () => { throw new Error("counter called"); };
  assert.equal(l.parse(l.string({ length, max: 1, default: "guest" }), undefined), "guest");
  assert.equal(l.parse(l.string({ length, max: 1, nullable: true }), null), null);
  assert.ok(l.safeParse(l.string({ length, max: 1 }), 1).issues);
  assert.throws(() => l.config({ stringLength: "bad" as unknown as l.StringLength }), TypeError);
});

test("string length defaults compose with error configuration", () => {
  const previous = l.config();
  const schema = l.string({ max: 1 });
  try {
    l.config({ stringLength: graphemes, customError: issue => `Limit: ${issue.max}` });
    assert.equal(l.parse(schema, "👨‍👩‍👧‍👦"), "👨‍👩‍👧‍👦");
    assert.equal(l.safeParse(schema, "ab").issues?.[0]?.message, "Limit: 1");
    l.config({ customError: undefined });
    assert.equal(l.parse(schema, "👨‍👩‍👧‍👦"), "👨‍👩‍👧‍👦");
    l.config({ stringLength: undefined });
    assert.equal(l.config().stringLength, undefined);
    assert.ok(l.safeParse(schema, "😀").issues);
  } finally {
    l.config({ stringLength: previous.stringLength, customError: previous.customError });
  }
});

test("built-in counters skip counting when the code unit length already decides the bound", () => {
  const prototype = Intl.Segmenter.prototype;
  const segment = prototype.segment;
  let segments = 0;
  prototype.segment = function (this: Intl.Segmenter, value: string) { segments++; return segment.call(this, value); };
  try {
    const field = (min?: number, max?: number) => l.string({ length: graphemes, min, max });
    assert.equal(l.parse(field(undefined, 20), "hello"), "hello");
    assert.equal(l.parse(field(1, 20), "hello"), "hello");
    assert.ok(l.safeParse(field(6), "hello").issues);
    assert.equal(segments, 0);
    assert.equal(l.parse(field(5, 5), "hello"), "hello");
    assert.equal(segments, 1);
  } finally {
    prototype.segment = segment;
  }
});

test("codePoints and utf8Bytes also skip counting when the code unit length already decides the bound", () => {
  const encode = TextEncoder.prototype.encode;
  const iterator = String.prototype[Symbol.iterator];
  let encodes = 0;
  let iterations = 0;
  TextEncoder.prototype.encode = function (this: TextEncoder, value?: string) { encodes++; return encode.call(this, value); };
  String.prototype[Symbol.iterator] = function (this: string) { iterations++; return iterator.call(this); };
  try {
    const bytes = (min?: number, max?: number) => l.string({ length: utf8Bytes, min, max });
    const points = (min?: number, max?: number) => l.string({ length: codePoints, min, max });
    assert.equal(l.parse(bytes(1, 20), "hello"), "hello");
    assert.ok(l.safeParse(bytes(16), "hello").issues);
    assert.ok(l.safeParse(bytes(undefined, 4), "hello").issues);
    assert.equal(encodes, 0);
    assert.equal(l.parse(points(1, 20), "hello"), "hello");
    assert.ok(l.safeParse(points(6), "hello").issues);
    assert.equal(iterations, 0);
    assert.equal(l.parse(bytes(5, 5), "hello"), "hello");
    assert.equal(encodes, 1);
    assert.equal(l.parse(points(5, 5), "hello"), "hello");
    assert.equal(iterations, 1);
  } finally {
    TextEncoder.prototype.encode = encode;
    String.prototype[Symbol.iterator] = iterator;
  }
});

test("a counter that only inherits the bounds of a built-in counter is always counted", () => {
  const custom = Object.setPrototypeOf((value: string) => value.length * 10, graphemes) as typeof graphemes;
  assert.ok(l.safeParse(l.string({ length: custom, max: 5 }), "ab").issues);
  assert.equal(l.parse(l.string({ length: custom, min: 20 }), "ab"), "ab");
});

function randomString(random: () => number): string {
  const parts = ["a", "Z", "\u3042", "\uff71", "😀", "é", "́", "👨‍👩‍👧‍👦", "‍", "🇯🇵", "\ud800", "\udc00", " ", "\n", "\u001b[31m"];
  let value = "";
  for (let i = Math.floor(random() * 8); i > 0; i--) value += parts[Math.floor(random() * parts.length)];
  return value;
}

test("shortcut counters give the same results as the same counters without bounds", () => {
  let seed = 12345;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const plain = (count: (value: string) => number) => (value: string) => count(value);
  for (const count of [codePoints, graphemes, utf8Bytes, utf16Bytes, codeUnits, displayWidth]) {
    const copy = plain(count);
    for (let i = 0; i < 3000; i++) {
      const value = randomString(random);
      const pick = () => random() < 0.3 ? undefined : Math.floor(random() * 30) - 2;
      const [min, max] = [pick(), pick()];
      const trim = random() < 0.3;
      assert.deepEqual(
        l.safeParse(l.string({ length: count, min, max, trim }), value),
        l.safeParse(l.string({ length: copy, min, max, trim }), value),
        `${count.name} ${JSON.stringify(value)} min=${min} max=${max} trim=${trim}`,
      );
    }
  }
});
