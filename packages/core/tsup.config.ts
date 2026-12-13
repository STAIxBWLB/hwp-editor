import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

// One run per format (see the build script). `marked` ships ES modules only, so the CommonJS
// build has to contain it: Node before 22.12 cannot `require` an ES module.
export default defineConfig(({ format }) => {
  const cjs = format === "cjs" || (Array.isArray(format) && format.includes("cjs"));
  return {
    entry: ["src/index.ts"],
    dts: true,
    sourcemap: true,
    clean: !cjs,
    target: "esnext",
    noExternal: cjs ? ["marked"] : [],
    banner: cjs ? { js: `/*!\nBundled: marked\n${readFileSync("node_modules/marked/LICENSE", "utf8")}*/` } : {},
  };
});
