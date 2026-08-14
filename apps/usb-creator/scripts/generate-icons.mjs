import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pngToIco from 'png-to-ico';

const appRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const source = join(appRoot, 'resources', 'securebootlabs-logo.png');
const icon = await pngToIco(source);

await Promise.all([
  writeFile(join(appRoot, 'resources', 'securebootlabs.ico'), icon),
  writeFile(join(appRoot, 'resources', 'bootforge.ico'), icon)
]);
