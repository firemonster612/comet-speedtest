import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["typescript", "react"],
  rules: {
    "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    "typescript/no-explicit-any": "error",
    "react-hooks/exhaustive-deps": "error",
  },
});
