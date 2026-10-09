import js from '@eslint/js'
import unusedImports from 'eslint-plugin-unused-imports'
import tseslint from 'typescript-eslint'

const unusedVarsOptions = {
  argsIgnorePattern: '^_',
  caughtErrorsIgnorePattern: '^_|^err(or)?$',
  varsIgnorePattern: '^_',
}

export default [
  { ignores: ['node_modules/**', 'dist/**', 'src/generated/**', 'db/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        console: 'readonly',
        process: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        global: 'readonly',
        module: 'readonly',
        require: 'readonly',
        exports: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        setImmediate: 'readonly',
        clearImmediate: 'readonly',
        fetch: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', unusedVarsOptions],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-console': 'off',
      'prefer-const': 'error',
      'no-var': 'error',
      'object-shorthand': 'error',
      'prefer-arrow-callback': 'error',
      'arrow-spacing': 'error',
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
      'no-useless-rename': 'error',
      'rest-spread-spacing': 'error',
      'template-curly-spacing': 'error',
    },
  },
  {
    files: ['**/*.ts'],
    // `@typescript-eslint/no-unused-vars` has no fixer, so an unused import can only ever be
    // reported. `unused-imports` splits it in two: a fixable import half that `eslint --fix`
    // (pre-commit) deletes on its own, and a var half keeping the same options, report-only.
    plugins: { 'unused-imports': unusedImports },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': ['error', unusedVarsOptions],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['**/*.{test,spec}.{js,ts}'],
    languageOptions: {
      globals: {
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        expect: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
        vi: 'readonly',
      },
    },
    rules: {
      // Mocks and raw wire payloads: `any` is the honest type there.
      '@typescript-eslint/no-explicit-any': 'off',
      // Prettier breaks a supertest chain as `request(app)\n[method](path)`, which this rule
      // reads as a mistaken ASI — a false alarm the formatter itself keeps putting back.
      'no-unexpected-multiline': 'off',
    },
  },
]
