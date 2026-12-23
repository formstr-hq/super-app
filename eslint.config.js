import tseslint from "typescript-eslint";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import importPlugin from "eslint-plugin-import";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "upstream/**",
      "**/coverage/**",
      "**/*.tsbuildinfo",
      // Native app build output: Tauri's Rust target dir, Android's Gradle
      // build, and the web build Capacitor copies into the Android project.
      "packages/app/src-tauri/target/**",
      "packages/app/src-tauri/gen/**",
      "packages/app/android/app/build/**",
      "packages/app/android/app/src/main/assets/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      react,
      "react-hooks": reactHooks,
      import: importPlugin,
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "react/jsx-uses-react": "off",
      "react/react-in-jsx-scope": "off",
      "import/order": [
        "warn",
        {
          groups: ["builtin", "external", "internal", "parent", "sibling", "index"],
          "newlines-between": "always",
          alphabetize: { order: "asc", caseInsensitive: true },
        },
      ],
    },
    settings: { react: { version: "detect" } },
  },
  {
    files: ["**/*.test.ts", "**/*.test.tsx"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  // WIP files use @ts-nocheck pending their module implementations
  // (calendar invitations: weeks 5-6; AI action dispatcher: weeks 9-10).
  {
    files: [
      "packages/app/src/ai/actionDispatcher.ts",
      "packages/app/src/stores/invitationsStore.ts",
    ],
    rules: { "@typescript-eslint/ban-ts-comment": "off" },
  },
);
