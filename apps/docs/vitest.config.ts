import { fileURLToPath } from "node:url";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { defineConfig } from "vitest/config";
import { SOURCE_MACRO_OPTIONS } from "./lib/source-macro.mjs";

export default defineConfig({
  plugins: [fumadocsMdx(SOURCE_MACRO_OPTIONS)],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(new URL("node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    testTimeout: 60_000,
    server: {
      deps: {
        inline: ["fumadocs-core", "fumadocs-mdx", "@verbatra/sdk", "@verbatra/ui"],
      },
    },
    include: [
      "lib/**/*.test.ts",
      "lib/**/*.test.tsx",
      "components/**/*.test.tsx",
      "app/**/*.test.ts",
      "app/**/*.test.tsx",
      "proxy.test.ts",
      "instrumentation.test.ts",
      "proxy.cookies.test.ts",
      "proxy.csp.test.ts",
      "proxy.pageview.test.ts",
      "next.config.test.ts",
      "scripts/playground/**/*.test.ts",
    ],
  },
});
