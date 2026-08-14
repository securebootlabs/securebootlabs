import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const packageMetadata = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const isPrerelease = String(packageMetadata.version).includes('-');
const environment = { ...process.env };
if (isPrerelease) environment.EP_PRE_RELEASE = 'true';

const cli = require.resolve('electron-builder/out/cli/cli.js');
const result = spawnSync(process.execPath, [
  cli,
  '--win',
  '--x64',
  '--config.win.signAndEditExecutable=true',
  '--config.win.forceCodeSigning=true',
  '--publish',
  'always'
], { env: environment, stdio: 'inherit' });

if (result.error !== undefined) throw result.error;
process.exitCode = result.status ?? 1;
