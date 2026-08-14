import type {
  CreationDryRunRequest,
  CreationDryRunResult,
  IsoImage,
  UsbDevice
} from '@securebootlabs/api';

import type { IsoImageService } from '../iso/IsoImageService.js';
import type { UsbDeviceService } from '../usb/UsbDeviceService.js';

function normalizeChecksum(value: string): string {
  return value.replaceAll(/\s/g, '').toLowerCase();
}

function validateRequest(request: CreationDryRunRequest): void {
  if (typeof request.targetDeviceId !== 'string' || request.targetDeviceId.length === 0) {
    throw new Error('Choose a USB drive before running the dry run.');
  }

  if (!/^[a-fA-F0-9]{64}$/.test(normalizeChecksum(request.expectedSha256))) {
    throw new Error('Provide a complete 64-character SHA-256 checksum before running the dry run.');
  }
}

function validateImage(image: IsoImage | null, expectedSha256: string): asserts image is IsoImage {
  if (image === null) {
    throw new Error('Choose a boot image before running the dry run.');
  }

  if (image.format === 'compressed-raw-image') {
    throw new Error('Choose the extracted .img file so BootForge can safely verify the required capacity.');
  }

  if (normalizeChecksum(expectedSha256) !== (image.sourceSha256 ?? image.sha256)) {
    throw new Error('The provided checksum does not match the selected boot image.');
  }
}

function validateTarget(target: UsbDevice | undefined, image: IsoImage): asserts target is UsbDevice {
  if (target === undefined) {
    throw new Error('The selected USB drive is no longer connected. Refresh and select it again.');
  }

  if (image.sizeBytes > target.capacityBytes) {
    throw new Error('The selected boot image is larger than the selected USB drive.');
  }
}

/**
 * Validates the creation plan entirely through metadata. This service must
 * remain read-only: it never opens, mounts, formats, or writes a disk.
 */
export class CreationDryRunService {
  constructor(
    private readonly isoImageService: IsoImageService,
    private readonly usbDeviceService: UsbDeviceService
  ) {}

  async run(request: CreationDryRunRequest): Promise<CreationDryRunResult> {
    validateRequest(request);

    const image = this.isoImageService.getSelectedImage();
    validateImage(image, request.expectedSha256);

    const devices = await this.usbDeviceService.listDevices();
    const target = devices.find((device) => device.id === request.targetDeviceId);
    validateTarget(target, image);

    return {
      imageFileName: image.fileName,
      imageSizeBytes: image.sizeBytes,
      targetDisplayName: target.displayName,
      targetCapacityBytes: target.capacityBytes,
      checks: [
        'Selected image is still available in the BootForge session.',
        'Publisher checksum matches the selected image.',
        'Selected USB target is still connected.',
        'Image size fits within the selected USB target capacity.',
        'Dry run completed. No drive was formatted, mounted, or written.'
      ]
    };
  }
}
