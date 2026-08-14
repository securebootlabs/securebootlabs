import { describe, expect, it } from 'vitest';

import type { UsbDevice } from '@securebootlabs/api';

import { getRestoreDiskIndex, validateRestoreRequest } from './RestoreUsbService.js';

const target: UsbDevice = {
  id: 'windows-usb-disk-7',
  displayName: 'SanDisk Ultra',
  manufacturer: 'SanDisk',
  capacityBytes: 32_000_000_000,
  filesystem: null,
  partitionScheme: null,
  isBootable: true
};

describe('restore USB guards', () => {
  it('accepts only a physical Windows USB disk id', () => {
    expect(getRestoreDiskIndex(target.id)).toBe('7');
    expect(() => getRestoreDiskIndex('windows-usb-volume-E:')).toThrow(/physical disk/);
  });

  it('requires the exact selected drive confirmation', () => {
    expect(() => {
      validateRestoreRequest(
        { targetDeviceId: target.id, finalConfirmation: `RESTORE ${target.displayName}` },
        target
      );
    }).not.toThrow();
    expect(() => {
      validateRestoreRequest(
        { targetDeviceId: target.id, finalConfirmation: '  restore   sandisk ultra  ' },
        target
      );
    }).not.toThrow();
    expect(() => {
      validateRestoreRequest({ targetDeviceId: target.id, finalConfirmation: 'RESTORE another drive' }, target);
    }).toThrow(/confirmation/);
  });

  it('rejects a target that disappeared before restore', () => {
    expect(() => {
      validateRestoreRequest(
        { targetDeviceId: target.id, finalConfirmation: `RESTORE ${target.displayName}` },
        undefined
      );
    }).toThrow(/no longer connected/);
  });
});
