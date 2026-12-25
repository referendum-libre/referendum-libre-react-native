module.exports = {
  preset: 'jest-expo',
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@sentry/react-native|native-base|react-native-svg|@noble/.*|@iden3/.*|@li0ard/.*)',
  ],
  // @iden3/js-crypto has no react-native export condition; jest-expo's resolver
  // can't pick a build, so point it at the CJS node build (Metro uses the
  // browser ESM build — see metro.config.js).
  moduleNameMapper: {
    '^@iden3/js-crypto$': '<rootDir>/node_modules/@iden3/js-crypto/dist/node/cjs/index.cjs',
  },
  setupFilesAfterEnv: ['@testing-library/jest-native/extend-expect'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  testPathIgnorePatterns: ['/node_modules/', '/ios/', '/android/', '/\\.claude/'],
  collectCoverageFrom: [
    'app/**/*.{ts,tsx}',
    'components/**/*.{ts,tsx}',
    'hooks/**/*.{ts,tsx}',
    'utils/**/*.{ts,tsx}',
    '!**/*.d.ts',
  ],
};
