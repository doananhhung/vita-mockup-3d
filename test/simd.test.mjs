// The shipped Wasm must really use SIMD128 (set in .cargo/config.toml). Decodes every function
// body and counts 0xFD-prefixed instructions, so bytes inside immediates are never miscounted.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

function countSimdInstructions(bytes) {
  let p = 8;
  const leb = () => {
    let result = 0;
    let shift = 0;
    let b;
    do {
      b = bytes[p++];
      result += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return result;
  };
  const skip = (n) => {
    for (let i = 0; i < n; i++) leb();
  };
  let simd = 0;
  while (p < bytes.length) {
    const section = bytes[p++];
    const size = leb();
    const sectionEnd = p + size;
    if (section === 10) {
      for (let functions = leb(); functions > 0; functions--) {
        const bodySize = leb();
        const bodyEnd = p + bodySize;
        for (let locals = leb(); locals > 0; locals--) skip(2);
        while (p < bodyEnd) {
          const op = bytes[p++];
          if ([0x02, 0x03, 0x04, 0x0c, 0x0d, 0x10, 0x12, 0x3f, 0x40, 0x41, 0x42, 0xd0, 0xd2].includes(op)) skip(1);
          else if (op >= 0x20 && op <= 0x26) skip(1);
          else if ((op >= 0x28 && op <= 0x3e) || op === 0x11 || op === 0x13) skip(2);
          else if (op === 0x0e) skip(leb() + 1);
          else if (op === 0x1c) p += leb();
          else if (op === 0x43) p += 4;
          else if (op === 0x44) p += 8;
          else if (op === 0xfc) {
            const sub = leb();
            if (sub === 8 || sub === 10 || sub === 12 || sub === 14) skip(2);
            else if (sub >= 9) skip(1);
          } else if (op === 0xfd) {
            const sub = leb();
            simd++;
            if (sub <= 11 || sub === 92 || sub === 93) skip(2);
            else if (sub === 12 || sub === 13) p += 16;
            else if (sub >= 21 && sub <= 34) p += 1;
            else if (sub >= 84 && sub <= 91) {
              skip(2);
              p += 1;
            }
          } else if (!([0x00, 0x01, 0x05, 0x0b, 0x0f, 0x1a, 0x1b, 0xd1].includes(op) || (op >= 0x45 && op <= 0xc4))) {
            throw new Error(`unknown opcode 0x${op.toString(16)}`);
          }
        }
        assert.equal(p, bodyEnd, "function body decoded out of bounds");
      }
    }
    p = sectionEnd;
  }
  return simd;
}

test("the renderer Wasm contains SIMD128 instructions", async () => {
  const bytes = await readFile(new URL("../pkg/vita_mockup_wasm_bg.wasm", import.meta.url));
  assert.ok(countSimdInstructions(bytes) > 1000, "build pkg/ with target-feature=+simd128");
});
