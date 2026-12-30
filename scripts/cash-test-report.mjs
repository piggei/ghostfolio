export const cashTestFiles = [
  'apps/api/src/app/account-balance/cash-management.integration.spec.ts',
  'apps/api/src/app/account-balance/daily-cash-persisted-reader.integration.spec.ts',
  'apps/api/src/services/import/portfolio-restore.integration.spec.ts',
  'apps/api/src/services/portfolio/calculator/roai/portfolio-calculator-cash-ledger-contract.spec.ts',
  'apps/api/src/services/portfolio/daily-nav-orchestrator.integration.spec.ts'
];

export const userSettingsTestFile =
  'apps/api/src/app/endpoints/users/user-spookyfolio-settings.integration.spec.ts';

export function assertUserSettingsReport(report) {
  assertCashTestReport(report, [userSettingsTestFile]);
  if (report.numPassedTests < 17) {
    throw new Error('All user settings tests must pass (minimum 17).');
  }
}

export function assertCashTestReport(report, expectedFiles) {
  if (
    report.success !== true ||
    report.numFailedTests !== 0 ||
    report.numPendingTests !== 0 ||
    report.numTodoTests !== 0 ||
    !Number.isSafeInteger(report.numTotalTests) ||
    report.numTotalTests < 1 ||
    report.numPassedTests !== report.numTotalTests ||
    report.numPendingTestSuites > 0
  ) {
    throw new Error('Cash suites must pass with no skipped tests.');
  }
  const results = report.testResults ?? [];
  if (results.length !== expectedFiles.length)
    throw new Error('Missing Cash test suites.');
  let assertions = 0;
  for (const file of expectedFiles) {
    const suite = results.find(({ name }) =>
      name.replaceAll('\\', '/').endsWith(file)
    );
    if (
      !suite ||
      suite.status !== 'passed' ||
      !suite.assertionResults?.length ||
      suite.assertionResults.some(({ status }) => status !== 'passed')
    ) {
      throw new Error(`Cash suite was missing, skipped or failed: ${file}`);
    }
    assertions += suite.assertionResults.length;
  }
  if (assertions !== report.numTotalTests) {
    throw new Error(
      'Cash report assertion count does not match the test total.'
    );
  }
}
