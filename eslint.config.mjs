import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.expo/**",
      "**/coverage/**",
      "**/expo-env.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["packages/sync-core/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "react",
                "react-*",
                "expo",
                "expo-*",
                "@nestjs/*",
                "@prisma/*",
                "prisma",
                "node:*",
                "apps/*",
                "**/apps/**",
              ],
              message:
                "packages/sync-core must stay pure without React Native, Expo, NestJS, DB, or Node built-in dependencies.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/mobile/src/domain/**/*.ts", "apps/mobile/src/domain/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "react",
                "react-native",
                "expo",
                "expo-*",
                "*/db/*",
                "**/db/**",
                "*/sync/*",
                "**/sync/**",
                "*/features/*",
                "**/features/**",
              ],
              message:
                "domain/ must stay pure and must not import React Native, Expo, DB, or sync.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "apps/mobile/app/**/*.ts",
      "apps/mobile/app/**/*.tsx",
      "apps/mobile/src/features/**/*.ts",
      "apps/mobile/src/features/**/*.tsx",
    ],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: "UI/features must never call fetch directly." },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "expo-sqlite",
                "*/db/client*",
                "**/db/client*",
                "*/db/records*",
                "**/db/records*",
              ],
              message:
                "UI/features must not access expo-sqlite, db/client, or db/records directly.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/*.js", "**/*.cjs", "**/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
);
