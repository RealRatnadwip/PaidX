import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dashboardDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(dashboardDir, '..');
const unitDir = path.join(repoRoot, 'test', 'unit');

const nodePathEntries = [
  path.join(dashboardDir, 'node_modules'),
  path.join(repoRoot, 'mcp-server', 'node_modules'),
];
if (process.env.NODE_PATH) {
  nodePathEntries.push(process.env.NODE_PATH);
}

function resolveTsxCli() {
  const candidates = [
    path.join(dashboardDir, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    path.join(repoRoot, 'mcp-server', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
  ];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'tsx', 'dist', 'cli.mjs'));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  try {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const globalRoot = execFileSync(npmBin, ['root', '-g'], { encoding: 'utf8' }).trim();
    const globalTsx = path.join(globalRoot, 'tsx', 'dist', 'cli.mjs');
    if (fs.existsSync(globalTsx)) {
      return globalTsx;
    }
  } catch {
    // Ignore global lookup failure
  }
  throw new Error('Could not locate tsx CLI. Install tsx locally or globally.');
}

const tsxCli = resolveTsxCli();

const cliTargets = process.argv.slice(2);
const testFiles =
  cliTargets.length > 0
    ? cliTargets
    : fs
        .readdirSync(unitDir)
        .filter((f) => f.endsWith('.test.ts'))
        .sort()
        .map((f) => path.join('..', 'test', 'unit', f));

const res = spawnSync(
  process.execPath,
  [tsxCli, '--tsconfig', 'tsconfig.json', '-C', 'react-server', '--test', '--test-force-exit', ...testFiles],
  {
    cwd: dashboardDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_PATH: nodePathEntries.join(path.delimiter),
    },
  }
);

process.exit(res.status ?? 1);
