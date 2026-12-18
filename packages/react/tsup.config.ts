import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  // Keep the catalogue local even in an installed package. Only the selected
  // pages and originals load, without requiring a host-specific asset route.
  splitting: true,
  noExternal: [/^@hwp-editor\/core\/catalog\//],
  loader: { ".hwpx": "base64", ".png": "dataurl", ".jpg": "dataurl" },
  dts: true,
  sourcemap: true,
  clean: true,
  target: "esnext",
  external: ["react", "react-dom", "react/jsx-runtime", "@hwp-editor/core"],
});
