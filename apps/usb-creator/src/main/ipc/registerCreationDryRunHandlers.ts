import { ipcMain } from 'electron';

import type { CreationDryRunRequest } from '@securebootlabs/api';

import type { CreationDryRunService } from '../services/creation/CreationDryRunService.js';

export function registerCreationDryRunHandlers(service: CreationDryRunService): void {
  ipcMain.handle('creation-plan:dry-run', (_event, request: CreationDryRunRequest) => service.run(request));
}
