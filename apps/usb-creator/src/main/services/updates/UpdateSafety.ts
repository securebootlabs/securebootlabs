import type { ApplicationUpdateStatus } from '@securebootlabs/api';

export function getUpdateInstallBlockReason(
  phase: ApplicationUpdateStatus['phase'],
  operationActive: boolean
): string | null {
  if (phase !== 'downloaded') return 'Download an update before installing it.';
  if (operationActive) return 'Finish or cancel the active USB or image operation before installing the update.';
  return null;
}
