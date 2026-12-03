// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'android/*', 'coverage/*'],
  },
  {
    rules: {
      // Aspas e apóstrofos em texto JSX são normais no React Native (não há HTML para escapar).
      'react/no-unescaped-entities': 'off',
      // Regras do React Compiler: o código anterior a elas ainda não segue todas. Por enquanto só avisam
      // (pendência em docs/fase-5.md); código novo deve segui-las.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/use-memo': 'warn',
    },
  },
  {
    // Testes carregam módulos de novo (jest.isolateModules / resetModules) com require.
    files: ['__tests__/**', 'jest.setup.ts'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
]);
