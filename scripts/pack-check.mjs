// Packs the library, installs it into an empty project and uses it there, types included.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const npm = (args, cwd) => execFileSync(process.execPath, [npmCli, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const work = mkdtempSync(join(tmpdir(), "agentcanvas-pack-"));
try {
  npm(["run", "build"], root);
  const [packed] = JSON.parse(npm(["pack", "--json", "--pack-destination", work], root));
  const project = mkdtempSync(join(work, "project-"));
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "empty", private: true, type: "module" }));
  npm(["install", "--no-audit", "--no-fund", "--offline", join(work, packed.filename)], project);

  const installed = readdirSync(join(project, "node_modules")).filter((name) => !name.startsWith("."));
  if (installed.join() !== "agentcanvas") throw new Error(`unexpected packages: ${installed}`);
  const manifest = JSON.parse(readFileSync(join(project, "node_modules/agentcanvas/package.json"), "utf8"));
  for (const key of ["dependencies", "optionalDependencies"]) {
    if (Object.keys(manifest[key] ?? {}).length > 0) throw new Error(`${key} is not empty`);
  }
  // Only the view needs React, so whoever uses `core` alone must not be made to install it.
  const peers = Object.keys(manifest.peerDependencies ?? {});
  if (peers.join() !== "react,react-dom" || !peers.every((name) => manifest.peerDependenciesMeta?.[name]?.optional)) {
    throw new Error(`unexpected peer dependencies: ${peers}`);
  }
  for (const file of readdirSync(join(project, "node_modules/agentcanvas/dist/core"))) {
    if (/from "(?!\.)/.test(readFileSync(join(project, "node_modules/agentcanvas/dist/core", file), "utf8"))) {
      throw new Error(`core/${file} imports something from outside`);
    }
  }

  const program = `
import { createCanvas, createDocument, createMemorySource, defineNode } from "agentcanvas/core";
import type { Problem } from "agentcanvas/core";
const card = defineNode<{ text?: string }>({
  type: "card", title: "Card", schema: { type: "object", properties: { text: { type: "string" } } },
  describe: (data) => data.text ?? "", summary: () => ({}), size: { default: { w: 200, h: 100 } },
});
const source = createMemorySource({ document: createDocument({ id: "d", title: "t" }) });
const canvas = createCanvas({ source, types: [card] });
const result = await canvas.submit({ actor: { kind: "agent", id: "a" }, base: 0, ops: [{ op: "addNode", type: "card", data: { text: "hello" } }] });
if (!result.ok) throw new Error(result.errors[0]?.message);
const problems: Problem[] = result.problems;
const reading = await canvas.read({ kind: "overview" });
if (!reading.text.includes("hello") || problems.length !== 0) throw new Error(reading.text);
`;
  writeFileSync(join(project, "use.ts"), program);
  // A consumer with neither DOM nor Node types, checking the library's own declarations too.
  writeFileSync(join(project, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", lib: ["ES2023"], types: [], module: "NodeNext", strict: true, skipLibCheck: false, outDir: "out" },
    include: ["use.ts"],
  }));
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", project], { stdio: "inherit" });
  execFileSync(process.execPath, [join(project, "out/use.js")], { cwd: project, stdio: "inherit" });
  console.log(`ok: ${packed.filename}, ${packed.files.length} files, ${(packed.size / 1024).toFixed(0)} KB packed, no runtime dependencies`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
