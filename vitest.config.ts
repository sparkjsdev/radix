import { defineConfig } from "vitest/config";

export default defineConfig({
  // The package's exports point at dist/: tsconfig.json's paths load src/ instead
  resolve: { tsconfigPaths: true },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/unit/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
