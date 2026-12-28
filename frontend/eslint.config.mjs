import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

/** Next.js's recommended rules (Core Web Vitals) plus its TypeScript rules. */
const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  {
    // Rules the existing code does not follow yet: warnings, so CI fails only on
    // real errors. Tighten them as the code is cleaned up.
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/static-components': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/purity': 'warn',
    },
  },
  {
    ignores: ['node_modules/**', '.next/**', 'out/**', 'build/**', 'next-env.d.ts', 'public/**'],
  },
];

export default eslintConfig;
