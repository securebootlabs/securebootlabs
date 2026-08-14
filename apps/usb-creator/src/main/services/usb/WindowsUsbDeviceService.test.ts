import { describe, expect, it } from 'vitest';

import { parseWindowsUsbDeviceInventory } from './WindowsUsbDeviceService.js';

describe('parseWindowsUsbDeviceInventory', () => {
  it('normalizes a Windows USB disk record into the renderer-safe contract', () => {
    const devices = parseWindowsUsbDeviceInventory(
      JSON.stringify({
        Id: 'USB\\VID_0781&PID_558A',
        DisplayName: 'SanDisk Ultra USB Device',
        Manufacturer: null,
        CapacityBytes: 68719476736,
        Filesystem: 'exFAT',
        PartitionScheme: 'GPT',
        IsBootable: true
      })
    );

    expect(devices).toEqual([
      {
        id: 'windows-usb-USB\\VID_0781&PID_558A',
        displayName: 'SanDisk Ultra USB Device',
        manufacturer: null,
        capacityBytes: 68719476736,
        filesystem: 'exFAT',
        partitionScheme: 'GPT',
        isBootable: true
      }
    ]);
  });

  it('discards malformed records and handles an empty inventory', () => {
    expect(parseWindowsUsbDeviceInventory('')).toEqual([]);
    expect(parseWindowsUsbDeviceInventory(JSON.stringify({ Id: 'missing-required-fields' }))).toEqual([]);
  });
});
