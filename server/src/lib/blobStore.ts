import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

// Pluggable blob storage. Only this interface is coupled to the rest of the
// app, so an S3/GCS implementation is a drop-in replacement (see ADR-002 §8).
export interface BlobStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

// Local-disk store. Keys are opaque (attachment UUIDs); a two-char shard prefix
// keeps directories from growing unbounded.
class LocalBlobStore implements BlobStore {
  constructor(private readonly baseDir: string) {}

  private pathFor(key: string): string {
    const safe = key.replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(this.baseDir, safe.slice(0, 2), safe);
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const file = this.pathFor(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.pathFor(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

export const blobStore: BlobStore = new LocalBlobStore(config.storageDir);
