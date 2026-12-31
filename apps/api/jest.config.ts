/* eslint-disable */

// Run tests in UTC for deterministic date-based calculations. Set TEST_TZ to
// run them with the instance in another time zone.
process.env.TZ = process.env.TEST_TZ ?? 'UTC';

export default {
  displayName: 'api',

  globals: {},
  transform: {
    // NestJS contains only ES modules from version 12
    'node_modules/@nestjs/.+\\.js    '^.+\\.[tj]s$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.spec.json'
      }
    ]
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../coverage/apps/api',
  testEnvironment: 'node',
  testPathIgnorePatterns: [
    '/node_modules/',
    '/etf-composition/.*\\.live\\.spec\\.ts$',
    '/etf-composition/.*\\.snapshot\\.spec\\.ts$'
  ],
  // Transform ESM dependencies used by Cheerio in the API test runner.
  transformIgnorePatterns: [
    'node_modules/(?!(@nestjs|envalid|lodash-es|cheerio|cheerio-select|domutils|domhandler|dom-serializer|domelementtype|htmlparser2|css-select|css-what|entities|parse5[^/]*|boolbase|nth-check)/)'
  ],
  preset: '../../jest.preset.js'
};
: '<rootDir>/jest-esm-transformer.js',
    '^.+\\.[tj]s$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.spec.json'
      }
    ]
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../coverage/apps/api',
  testEnvironment: 'node',
  testPathIgnorePatterns: [
    '/node_modules/',
    '/etf-composition/.*\\.live\\.spec\\.ts$',
    '/etf-composition/.*\\.snapshot\\.spec\\.ts$'
  ],
  // Transform ESM dependencies used by Cheerio in the API test runner.
  transformIgnorePatterns: [
    'node_modules/(?!(envalid|lodash-es|cheerio|cheerio-select|domutils|domhandler|dom-serializer|domelementtype|htmlparser2|css-select|css-what|entities|parse5[^/]*|boolbase|nth-check)/)'
  ],
  preset: '../../jest.preset.js'
};
