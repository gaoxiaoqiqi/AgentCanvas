// The canvases of the example have to be sound: they are what people see first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, createMemorySource } from "../src/core/index.ts";
import * as festival from "../examples/demo/festival.ts";
import { types } from "../examples/demo/types.ts";
import * as weekend from "../examples/demo/weekend.ts";

for (const [name, { start }] of Object.entries({ festival, weekend })) {
  test(`示例 ${name}：打得开，没有重叠，每种布局都排得开，只剩故意留的问题`, async () => {
    const canvas = createCanvas({ source: createMemorySource({ document: start() }), types });
    const problems = async () => (await canvas.check()).filter(({ code }) => !["edge_crosses_node", "isolated_node"].includes(code)).map(({ code, ids }) => `${code} ${ids.join()}`);
    const meant = name === "festival" ? ["no_owner craft"] : [];
    assert.deepEqual(await problems(), meant);
    for (const layout of ["down", "grid", "right"] as const) {
      const result = await canvas.submit({ actor: { kind: "user", id: "u" }, ops: [{ op: "arrange", all: true, layout }] });
      assert.ok(result.ok);
      assert.deepEqual(await problems(), meant, layout);
    }
  });
}
