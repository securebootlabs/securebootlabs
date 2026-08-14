import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const resourcesDirectory = join(process.cwd(), 'release', 'win-unpacked', 'resources');
const configuration = [
  'provider: github',
  'owner: securebootlabs',
  'repo: securebootlabs',
  'publisherName:',
  '  - SecureBootLabs',
  'updaterCacheDirName: usb-creator-updater',
  ''
].join('\n');

await mkdir(resourcesDirectory, { recursive: true });
await writeFile(join(resourcesDirectory, 'app-update.yml'), configuration, 'utf8');
