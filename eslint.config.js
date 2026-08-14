// ============================================================================
// SecureBootLabs
// ESLint Flat Configuration
// ============================================================================

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/out/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/.vite/**',
      'apps/usb-creator/scripts/**',
      '**/*.min.js'
    ]
  },

  js.configs.recommended,

  ...tseslint.configs.strictTypeChecked,

  {
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],

    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',

      globals: {
        ...globals.node,
        ...globals.browser
      },

      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    },

    rules: {
      // Possible Errors
      'no-console': 'warn',
      'no-debugger': 'error',

      // Best Practices
      'eqeqeq': ['error', 'always'],
      'curly': ['error', 'all'],

      // Variables
      'no-var': 'error',
      'prefer-const': 'error',

      // TypeScript
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports'
        }
      ],

      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ],

      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',

      // Formatting delegated to Prettier
    }
  },

  eslintConfigPrettier
);
