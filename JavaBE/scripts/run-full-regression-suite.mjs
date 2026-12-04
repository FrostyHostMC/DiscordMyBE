import { createServer } from 'vite';

const server = await createServer({
  configFile: 'vite.config.ts',
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

try {
  const { runRegressionSuite } = await server.ssrLoadModule('/src/utils/regressionSuite.ts');
  const report = await runRegressionSuite({
    modId: 'ci-regression',
    playableMode: false,
    onLog: (line) => console.log(line),
  });

  console.log(JSON.stringify({
    total: report.total,
    passed: report.passed,
    partial: report.partial,
    failed: report.failed,
    blockingDefects: report.fixtures.reduce(
      (sum, fixture) => sum + (fixture.blockingDefects ?? 0),
      0,
    ),
    gameplayCompatibility: report.gameplayCompatibility,
    summary: report.summary,
    failures: report.fixtures
      .filter((fixture) => fixture.status !== 'passed')
      .map((fixture) => ({
        id: fixture.id,
        label: fixture.label,
        status: fixture.status,
        findings: fixture.findings,
        assertions: fixture.assertions.filter((assertion) => !assertion.passed),
      })),
  }, null, 2));

  if (report.failed > 0 || report.partial > 0) {
    process.exitCode = 1;
  }
} finally {
  await server.close();
}
