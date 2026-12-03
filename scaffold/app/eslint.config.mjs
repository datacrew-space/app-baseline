import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  { settings: { next: { rootDir: ["web/", "host/"] } } },
  globalIgnores(["**/node_modules/**", "**/.next/**", "packages/*/dist/**", "vendor/**", "screenshots/**", "web/next-env.d.ts", "host/next-env.d.ts"]),
]);
