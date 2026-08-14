import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rename, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';

import { dialog, type BrowserWindow } from 'electron';

import type { TrustedDownloadProgress, TrustedDownloadRequest, TrustedDownloadResult, TrustedPublisher } from '@securebootlabs/api';

import type { ImageLibraryService } from './ImageLibraryService.js';
import type { IsoImageService } from '../iso/IsoImageService.js';

export const trustedPublishers: readonly TrustedPublisher[] = [
  { id: 'batocera', name: 'Batocera', allowedHosts: ['mirrors.o2switch.fr'], downloadPage: 'https://batocera.org/download' },
  { id: 'ubuntu', name: 'Ubuntu', allowedHosts: ['releases.ubuntu.com', 'cdimage.ubuntu.com'], downloadPage: 'https://releases.ubuntu.com/' },
  { id: 'fedora', name: 'Fedora', allowedHosts: ['download.fedoraproject.org', 'dl.fedoraproject.org'], downloadPage: 'https://fedoraproject.org/workstation/download/' }
];

function publisherFor(id: string): TrustedPublisher {
  const publisher = trustedPublishers.find((item) => item.id === id);
  if (publisher === undefined) throw new Error('Choose a trusted image publisher.');
  return publisher;
}

function validateUrl(value: string, publisher: TrustedPublisher): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !publisher.allowedHosts.includes(url.hostname.toLowerCase())) {
    throw new Error(`The download URL must use HTTPS on an approved ${publisher.name} host.`);
  }
  return url;
}

async function responseFor(url: URL, publisher: TrustedPublisher, start: number, signal: AbortSignal, redirects = 0): Promise<IncomingMessage> {
  if (redirects > 5) throw new Error('The publisher download redirected too many times.');
  return new Promise((resolve, reject) => {
    const request = get(url, { headers: start > 0 ? { Range: `bytes=${String(start)}-` } : {}, signal }, (response) => {
      if (response.statusCode !== undefined && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location !== undefined) {
        response.resume();
        try {
          const redirected = validateUrl(new URL(response.headers.location, url).toString(), publisher);
          void responseFor(redirected, publisher, start, signal, redirects + 1).then(resolve, reject);
        } catch (error) { reject(error instanceof Error ? error : new Error('The publisher redirect was invalid.')); }
      } else resolve(response);
    });
    request.once('error', reject);
  });
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export class TrustedDownloadService {
  private controller: AbortController | null = null;
  constructor(private readonly images: IsoImageService, private readonly library: ImageLibraryService) {}
  cancel(): void { this.controller?.abort(); }

  async download(parent: BrowserWindow, request: TrustedDownloadRequest, report: (progress: TrustedDownloadProgress) => void): Promise<TrustedDownloadResult | null> {
    if (this.controller !== null) throw new Error('An image download is already running.');
    const publisher = publisherFor(request.publisherId);
    const url = validateUrl(request.url, publisher);
    const checksum = request.expectedSha256.replaceAll(/\s/g, '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(checksum)) throw new Error('Provide the publisher\'s complete SHA-256 checksum.');
    const suggestedName = basename(decodeURIComponent(url.pathname));
    if (!/\.(iso|img|img\.gz)$/i.test(suggestedName)) throw new Error('The trusted URL must point to an ISO, IMG, or IMG.GZ file.');
    const selection = await dialog.showSaveDialog(parent, { title: 'Save trusted boot image', defaultPath: suggestedName, buttonLabel: 'Download image' });
    if (selection.canceled || selection.filePath === '') return null;
    const finalPath = selection.filePath;
    const partialPath = `${finalPath}.part`;
    const existing = await stat(partialPath).then((value) => value.size).catch(() => 0);
    const controller = new AbortController();
    this.controller = controller;
    try {
      const response = await responseFor(url, publisher, existing, controller.signal);
      if (response.statusCode !== 200 && response.statusCode !== 206) throw new Error(`Publisher server returned HTTP ${String(response.statusCode ?? 'unknown')}.`);
      const append = response.statusCode === 206 && existing > 0;
      let received = append ? existing : 0;
      const responseLength = Number(response.headers['content-length']);
      const totalBytes = Number.isFinite(responseLength) ? received + responseLength : null;
      response.on('data', (chunk: Buffer) => { received += chunk.length; report({ bytesReceived: received, totalBytes }); });
      await pipeline(response, createWriteStream(partialPath, { flags: append ? 'a' : 'w' }), { signal: controller.signal });
      const digest = await fileSha256(partialPath);
      if (digest !== checksum) throw new Error('The downloaded image does not match the publisher SHA-256. The .part file was retained for inspection.');
      await rename(partialPath, finalPath);
      await this.images.selectImagePath(finalPath, () => undefined);
      const libraryEntry = await this.library.addSelected();
      return { fileName: basename(finalPath), sha256: digest, libraryEntry };
    } finally { this.controller = null; }
  }
}
