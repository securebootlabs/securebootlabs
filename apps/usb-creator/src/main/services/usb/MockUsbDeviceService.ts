import type { UsbDevice } from '@securebootlabs/api';

import type { UsbDeviceService } from './UsbDeviceService.js';

const mockDevices: readonly UsbDevice[] = [
  {
    id: 'mock-sandisk-ultra-64gb',
    displayName: 'SanDisk Ultra USB Device',
    manufacturer: 'SanDisk',
    capacityBytes: 64 * 1024 ** 3,
    filesystem: 'exFAT',
    partitionScheme: 'GPT',
    isBootable: true
  },
  {
    id: 'mock-kingston-datatraveler-32gb',
    displayName: 'Kingston DataTraveler',
    manufacturer: 'Kingston',
    capacityBytes: 32 * 1024 ** 3,
    filesystem: 'FAT32',
    partitionScheme: 'MBR',
    isBootable: false
  }
];

/**
 * Development-only source of deterministic inventory data.
 * It will be replaced by a Windows read-only device enumerator.
 */
export class MockUsbDeviceService implements UsbDeviceService {
  listDevices(): Promise<readonly UsbDevice[]> {
    return Promise.resolve(mockDevices);
  }
}
