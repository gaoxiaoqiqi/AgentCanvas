// Prints failures in full and passes as a count, for quick runs: node test/run.mjs [files]
import { run } from "node:test";
import { globSync } from "node:fs";

const files = process.argv.length > 2 ? process.argv.slice(2) : globSync("test/*.test.ts");
let passed = 0;
let failed = 0;
const started = Date.now();
run({ files, concurrency: 3 })
  .on("test:pass", (test) => { if (test.details.type !== "suite") passed++; })
  .on("test:fail", (test) => {
    failed++;
    const { error } = test.details;
    console.log(`\nFAIL ${test.name}\n${error.cause?.stack ?? error.message}`);
  })
  .on("test:stderr", ({ message }) => process.stderr.write(message))
  .on("end", () => {
    console.log(`${passed} passed, ${failed} failed, ${((Date.now() - started) / 1000).toFixed(1)} s`);
    process.exitCode = failed > 0 ? 1 : 0;
  })
  .resume();
