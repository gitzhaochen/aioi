import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

const config = [
  {
    ignores: [
      'node_modules/**',
      '.next/**',
      'cdk.out/**',
      'build/**',
      'coverage/**',
      'lambda/**',
      'infra/cdk.out/**',
      'next-env.d.ts',
    ],
  },
  ...nextVitals,
  ...nextTypescript,
];

export default config;
