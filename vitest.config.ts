import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/*.test.ts", "src/modules/**/test/**/*.test.{ts,tsx}"] } });
