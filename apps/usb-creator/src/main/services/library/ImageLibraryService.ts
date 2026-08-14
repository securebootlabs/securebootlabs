import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { BootImageFormat, ImageExtractionProgress, ImageLibraryEntry, IsoImage } from '@securebootlabs/api';

import type { IsoImageService } from '../iso/IsoImageService.js';

interface StoredEntry extends ImageLibraryEntry {
  readonly filePath: string;
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function publicEntry(entry: StoredEntry): ImageLibraryEntry {
  const { filePath: _filePath, ...safe } = entry;
  return safe;
}

export class ImageLibraryService {
  private entries: StoredEntry[] | null = null;

  constructor(private readonly catalogPath: string, private readonly images: IsoImageService) {}

  private async load(): Promise<StoredEntry[]> {
    if (this.entries !== null) return this.entries;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.catalogPath, 'utf8'));
      this.entries = Array.isArray(parsed) ? (parsed as StoredEntry[]) : [];
    } catch {
      this.entries = [];
    }
    return this.entries;
  }

  private async save(entries: StoredEntry[]): Promise<void> {
    await mkdir(dirname(this.catalogPath), { recursive: true });
    const temporaryPath = `${this.catalogPath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(entries, null, 2), 'utf8');
    await rename(temporaryPath, this.catalogPath);
    this.entries = entries;
  }

  async list(): Promise<readonly ImageLibraryEntry[]> {
    return (await this.load()).map(publicEntry);
  }

  async addSelected(): Promise<ImageLibraryEntry> {
    const selected = this.images.getSelectedLibrarySource();
    if (selected === null || selected.image.compatibility === undefined) throw new Error('Choose and inspect an image before adding it to the library.');
    const entries = await this.load();
    const digest = selected.image.sourceSha256 ?? selected.image.sha256;
    const format: BootImageFormat = selected.image.sourceFileName === undefined ? selected.image.format : 'compressed-raw-image';
    const fileName = selected.image.sourceFileName ?? selected.image.fileName;
    const fileStats = await stat(selected.filePath);
    const now = new Date().toISOString();
    const existing = entries.find((entry) => entry.filePath === selected.filePath);
    const entry: StoredEntry = {
      id: existing?.id ?? randomUUID(), filePath: selected.filePath, fileName, sizeBytes: fileStats.size,
      sha256: digest, format, compatibility: selected.image.compatibility,
      addedAt: existing?.addedAt ?? now, lastVerifiedAt: now, status: 'verified'
    };
    await this.save([...entries.filter((item) => item.id !== entry.id), entry]);
    return publicEntry(entry);
  }

  async select(id: string, report: (progress: ImageExtractionProgress) => void): Promise<IsoImage> {
    const entry = (await this.load()).find((item) => item.id === id);
    if (entry === undefined) throw new Error('The selected library image no longer exists.');
    return this.images.selectImagePath(entry.filePath, report);
  }

  async reverify(id: string): Promise<ImageLibraryEntry> {
    const entries = await this.load();
    const entry = entries.find((item) => item.id === id);
    if (entry === undefined) throw new Error('The selected library image no longer exists.');
    let updated: StoredEntry;
    try {
      const fileStats = await stat(entry.filePath);
      const digest = await sha256(entry.filePath);
      updated = { ...entry, sizeBytes: fileStats.size, lastVerifiedAt: new Date().toISOString(), status: digest === entry.sha256 ? 'verified' : 'changed' };
    } catch {
      updated = { ...entry, lastVerifiedAt: new Date().toISOString(), status: 'missing' };
    }
    await this.save(entries.map((item) => item.id === id ? updated : item));
    return publicEntry(updated);
  }

  async remove(id: string): Promise<void> {
    const entries = await this.load();
    await this.save(entries.filter((entry) => entry.id !== id));
  }
}
