// Bundles the container start-up step (create database → migrate → seed) into
// one self-contained ESM file, so the runtime image needs neither tsx nor the
// node_modules that Next's standalone output leaves out (drizzle's migrator).
//
//   node deploy/container/build-bootstrap.mjs <outfile>
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));

export async function buildBootstrap(outfile) {
  await build({
    entryPoints: [path.join(here, "bootstrap-cli.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    tsconfig: path.join(here, "../../tsconfig.json"),
    // Bundled CommonJS dependencies may still call require() for builtins.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: "warning",
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outfile = process.argv[2];
  if (!outfile) {
    console.error("usage: node deploy/container/build-bootstrap.mjs <outfile>");
    process.exit(2);
  }
  await buildBootstrap(path.resolve(outfile));
}
