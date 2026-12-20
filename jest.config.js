module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.ts'],
  testTimeout: 20000,
  // Tests and Cloud Functions must share one firebase-admin instance.
  moduleNameMapper: {
    '^firebase-admin$': '<rootDir>/functions/node_modules/firebase-admin',
    '^firebase-admin/storage$': '<rootDir>/functions/node_modules/firebase-admin/lib/storage',
  },
};
