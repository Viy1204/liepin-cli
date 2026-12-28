import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

function compiledTests(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...compiledTests(file));
    else if (entry.isFile() && /\.test\.[cm]?js$/.test(entry.name)) files.push(file);
  }
  return files;
}

const tests = compiledTests('dist').sort();
if (!tests.length) throw new Error('No compiled tests in dist. Run npm run build first.');
const child = spawn(process.execPath, ['--test', 'scripts/check-comments.test.mjs', ...tests], {
  stdio: 'inherit',
  windowsHide: true,
});
child.on('close', code => { process.exitCode = code ?? 1; });
