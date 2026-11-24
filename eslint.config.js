import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/drizzle/**', 'docs/**'] },
  ...tseslint.configs.strict,
  {
    rules: {
      // Das Nachfeld-Ausrufezeichen ist bei geprüften Zugriffen (z. B. req.user nach requireRole) gewollt
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Mit „_“ beginnende Namen sind absichtlich ungenutzt (z. B. beim Weglassen von Feldern per Destrukturierung)
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  { files: ['web/src/**/*.{ts,tsx}'], plugins: { 'react-hooks': reactHooks }, rules: { ...reactHooks.configs.recommended.rules } },
  // Tests dürfen für Hilfsobjekte (z. B. simulierte Server) lockerer typisiert sein
  { files: ['server/test/**/*.ts'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
);
