// Shows the example in a browser on this computer. Run: npm run example [-- --port=5180]
import { fileURLToPath } from "node:url";
import { context } from "esbuild";

const port = Number(process.argv.find((a) => a.startsWith("--port="))?.slice(7) ?? 5180);
const folder = fileURLToPath(new URL("demo/", import.meta.url));
const build = await context({
  entryPoints: [`${folder}main.tsx`], bundle: true, format: "esm", jsx: "automatic", target: "chrome120", sourcemap: "inline",
  outfile: `${folder}main.js`, write: false, define: { "process.env.NODE_ENV": '"production"' },
});
await build.serve({ host: "127.0.0.1", port, servedir: folder });
console.log(`http://127.0.0.1:${port}/`);
