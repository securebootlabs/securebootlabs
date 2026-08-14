const { access } = require('node:fs/promises');
const { join } = require('node:path');

const rcedit = require('rcedit');

const appRoot = join(__dirname, '..');
const executable = join(appRoot, 'release', 'win-unpacked', 'BootForge.exe');
const icon = join(appRoot, 'resources', 'securebootlabs.ico');

async function main() {
  await Promise.all([access(executable), access(icon)]);
  await rcedit(executable, { icon });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
