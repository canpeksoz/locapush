import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '.claude/**', // agent worktrees: separate checkouts, linted in their own tree
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      // Only the Functions build output. This was '**/lib/**', which also
      // swallowed apps/panel/src/lib -- eslint silently skipped every file
      // there and reported success, which is worse than not running it.
      'functions/lib/**',
      'design/**',
      // Playwright output (gitignored), including the cold-load specs' preview build of the panel
      // (test-results/cold-load-preview-dist, e2e/support/cold-load.ts): emitted bytes, not source.
      'test-results/**',
      'packages/locapush_flutter/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Node scripts and build files: the repo's own tooling, run by node, not
    // bundled. Declared explicitly rather than pulling in the `globals` package
    // for six names.
    files: ['**/scripts/**/*.mjs', '**/build.mjs', '*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
        fetch: 'readonly',
      },
    },
  },
  {
    // The perf script measures inside a real page: the bodies it hands to
    // page.evaluate run in Chromium, not in node, so browser globals are
    // correct there and eslint has no way to tell the two contexts apart.
    files: ['scripts/perf-*.mjs'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        performance: 'readonly',
        requestAnimationFrame: 'readonly',
        MutationObserver: 'readonly',
      },
    },
  },
  {
    // A leading underscore marks a binding that exists for its position, not
    // its value: a placeholder parameter in a seam, or an ignored catch. The
    // rule is otherwise left at error, which is what caught two dead helpers.
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  prettierConfig,
);
