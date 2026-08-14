import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { dialog, type BrowserWindow } from 'electron';

import type { BootImageFormat, ImageExtractionProgress, IsoImage } from '@securebootlabs/api';

import { inspectBootImage } from './BootImageInspector.js';

type SelectedIsoImage = IsoImage & { readonly filePath: string; readonly sourceFilePath?: string };
const maximumExtractedImageBytes = 256 * 1024 ** 3;

function getBootImageFormat(fileName: string): BootImageFormat | null {
  const normalizedName = fileName.toLowerCase();

  if (normalizedName.endsWith('.img.gz')) {
    return 'compressed-raw-image';
  }

  if (normalizedName.endsWith('.img')) {
    return 'raw-image';
  }

  if (normalizedName.endsWith('.iso')) {
    return 'iso';
  }

  return null;
}

async function calculateSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');

  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);

    stream.on('data', (chunk: string | Buffer) => {
      hash.update(chunk);
    });
    stream.once('end', resolve);
    stream.once('error', reject);
  });

  return hash.digest('hex');
}

export class IsoImageService {
  private selectedImage: SelectedIsoImage | null = null;
  private extractionDirectory: string | null = null;
  private extractionController: AbortController | null = null;

  getSelectedImage(): SelectedIsoImage | null {
    return this.selectedImage;
  }

  getSelectedLibrarySource(): { readonly filePath: string; readonly image: IsoImage } | null {
    const image = this.selectedImage;
    if (image === null) return null;
    return { filePath: image.sourceFilePath ?? image.filePath, image };
  }

  getSelectedImageSource(): { readonly filePath: string; readonly image: IsoImage } | null {
    const image = this.selectedImage;
    if (image === null) return null;
    return { filePath: image.filePath, image };
  }

  cancelExtraction(): void {
    this.extractionController?.abort();
  }

  async dispose(): Promise<void> {
    this.cancelExtraction();
    await this.removeExtractionDirectory();
  }

  private async removeExtractionDirectory(): Promise<void> {
    const directory = this.extractionDirectory;
    this.extractionDirectory = null;

    if (directory !== null) {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async selectImage(
    parentWindow: BrowserWindow,
    reportExtractionProgress: (progress: ImageExtractionProgress) => void
  ): Promise<IsoImage | null> {
    const selection = await dialog.showOpenDialog(parentWindow, {
      title: 'Select a boot image',
      buttonLabel: 'Select image',
      filters: [
        { extensions: ['iso', 'img'], name: 'ISO and raw disk images' },
        { extensions: ['gz'], name: 'Compressed disk images' }
      ],
      properties: ['openFile']
    });

    if (selection.canceled) {
      return null;
    }

    const [filePath] = selection.filePaths;

    if (filePath === undefined) {
      return null;
    }

    return this.selectImagePath(filePath, reportExtractionProgress);
  }

  async selectImagePath(
    filePath: string,
    reportExtractionProgress: (progress: ImageExtractionProgress) => void
  ): Promise<IsoImage> {
    const fileName = basename(filePath);
    const format = getBootImageFormat(fileName);

    if (format === null) {
      throw new Error('Choose an ISO (.iso), raw disk image (.img), or compressed disk image (.img.gz).');
    }

    const fileStats = await stat(filePath);

    if (!fileStats.isFile()) {
      throw new Error('The selected boot image path is not a file.');
    }

    await this.removeExtractionDirectory();
    this.selectedImage = null;
    let sourceSha256 = format === 'compressed-raw-image' ? '' : await calculateSha256(filePath);
    let image: SelectedIsoImage = {
      fileName,
      sizeBytes: fileStats.size,
      sha256: sourceSha256,
      format,
      filePath
    };

    if (format === 'compressed-raw-image') {
      const extractionDirectory = await mkdtemp(join(tmpdir(), 'bootforge-image-'));
      this.extractionDirectory = extractionDirectory;
      const extractedFileName = fileName.slice(0, -3);
      const extractedPath = join(extractionDirectory, extractedFileName);
      const controller = new AbortController();
      this.extractionController = controller;
      const source = createReadStream(filePath, { signal: controller.signal });
      const gunzip = createGunzip();
      const sourceHash = createHash('sha256');
      let compressedBytesRead = 0;
      let extractedBytes = 0;

      source.on('data', (chunk: string | Buffer) => {
        compressedBytesRead += Buffer.byteLength(chunk);
        sourceHash.update(chunk);
        reportExtractionProgress({ bytesProcessed: compressedBytesRead, totalBytes: fileStats.size });
      });
      gunzip.on('data', (chunk: string | Buffer) => {
        extractedBytes += Buffer.byteLength(chunk);

        if (extractedBytes > maximumExtractedImageBytes) {
          gunzip.destroy(new Error('The extracted image exceeds BootForge\'s 256 GB safety limit.'));
        }
      });

      try {
        await pipeline(source, gunzip, createWriteStream(extractedPath), { signal: controller.signal });
        sourceSha256 = sourceHash.digest('hex');
        const extractedStats = await stat(extractedPath);
        image = {
          fileName: extractedFileName,
          sizeBytes: extractedStats.size,
          sha256: await calculateSha256(extractedPath),
          format: 'raw-image',
          filePath: extractedPath,
          sourceFileName: fileName,
          sourceSha256,
          sourceFilePath: filePath
        };
      } catch (error) {
        await this.removeExtractionDirectory();

        if (controller.signal.aborted) {
          throw new Error('Compressed image extraction was cancelled.');
        }

        throw error;
      } finally {
        this.extractionController = null;
      }
    }

    this.selectedImage = image;
    const compatibility = await inspectBootImage(image.filePath, image.fileName, image.format);
    image = { ...image, compatibility };
    this.selectedImage = image;

    return {
      fileName: image.fileName,
      sizeBytes: image.sizeBytes,
      sha256: image.sha256,
      format: image.format,
      compatibility,
      ...(image.sourceFileName === undefined ? {} : { sourceFileName: image.sourceFileName }),
      ...(image.sourceSha256 === undefined ? {} : { sourceSha256: image.sourceSha256 })
    };
  }
}
