import { describe, expect, it } from 'vitest';

import { MockUsbDeviceService } from './MockUsbDeviceService.js';

describe('MockUsbDeviceService', () => {
  it('returns read-only inventory records for removable USB devices', async () => {
    const devices = await new MockUsbDeviceService().listDevices();

    expect(devices).toHaveLength(2);
    expect(devices[0]).toMatchObject({
      displayName: 'SanDisk Ultra USB Device',
      filesystem: 'exFAT',
      isBootable: true
    });
  });
});
