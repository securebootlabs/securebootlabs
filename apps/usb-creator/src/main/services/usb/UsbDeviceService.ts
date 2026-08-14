import type { UsbDevice } from '@securebootlabs/api';

export interface UsbDeviceService {
  listDevices(): Promise<readonly UsbDevice[]>;
}
