import fs from "fs";
import path from "path";
import crypto from "crypto";
import { AppError } from "../errors/AppError";

export interface StoredFile {
  fileName: string;
  filePath: string;
  mimeType: string;
  size: number;
}

export interface FileData {
  fileData: Buffer;
  mimeType: string;
  fileName: string;
}

/**
 * StorageService provides abstraction for file storage.
 * Current implementation uses local filesystem in the uploads/ directory.
 * Can be replaced with cloud storage (S3, Azure, Supabase, etc.) later.
 */
export class StorageService {
  private uploadsDir: string;

  constructor(uploadsDir: string = "uploads") {
    this.uploadsDir = uploadsDir;
    this.ensureDirectoryExists(this.uploadsDir);
  }

  getInspectionTempDirectory(): string {
    const tempDir = path.resolve(this.uploadsDir, "tmp", "inspection-photos");
    this.ensureDirectoryExists(tempDir);
    return tempDir;
  }

  private resolveTemporaryFilePath(filePath: string): string {
    const tempDir = this.getInspectionTempDirectory();
    const realPath = path.resolve(filePath);
    const relativePath = path.relative(tempDir, realPath);
    if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new AppError("Invalid temporary upload path", 400);
    }
    return realPath;
  }

  async cleanupTemporaryFiles(filePaths: string[]): Promise<void> {
    await Promise.all(filePaths.map(async (filePath) => {
      const realPath = this.resolveTemporaryFilePath(filePath);
      try {
        await fs.promises.unlink(realPath);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
        console.error("[StorageService] Temporary upload cleanup failed", error);
        throw new AppError("Failed to clean temporary upload file", 500);
      }
    }));
  }

  async cleanupStaleTemporaryFiles(maxAgeMs: number): Promise<void> {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      throw new AppError("Invalid temporary upload cleanup age", 500);
    }

    const tempDir = this.getInspectionTempDirectory();
    const cutoff = Date.now() - maxAgeMs;
    const entries = await fs.promises.readdir(tempDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const filePath = path.join(tempDir, entry.name);
      const stats = await fs.promises.stat(filePath);
      if (stats.mtimeMs < cutoff) {
        await this.cleanupTemporaryFiles([filePath]);
      }
    }
  }

  /**
   * Store an uploaded file safely
   */
  async storeFile(
    tempFilePath: string,
    mimeType: string,
    _originalFileName: string,
    subdirectory: string,
  ): Promise<StoredFile> {
    const realTempFilePath = this.resolveTemporaryFilePath(tempFilePath);
    let moved = false;
    try {
      const sourceStats = await fs.promises.stat(realTempFilePath);
      if (!sourceStats.isFile() || sourceStats.size === 0) {
        throw new AppError("Uploaded file is empty", 400);
      }

      const uploadsRoot = path.resolve(this.uploadsDir);
      const realTargetDir = path.resolve(uploadsRoot, subdirectory);
      const relativeTargetDir = path.relative(uploadsRoot, realTargetDir);
      if (
        relativeTargetDir === ".." ||
        relativeTargetDir.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeTargetDir)
      ) {
        throw new AppError("Invalid file path", 400);
      }
      this.ensureDirectoryExists(realTargetDir);

      const uniqueFileName = `${crypto.randomBytes(16).toString("hex")}.${this.getExtensionFromMimeType(mimeType)}`;
      const realFilePath = path.join(realTargetDir, uniqueFileName);
      const targetStats = await fs.promises.stat(realTargetDir);
      if (sourceStats.dev !== targetStats.dev) {
        throw new AppError("Temporary and final upload directories must share a filesystem", 500);
      }

      await fs.promises.rename(realTempFilePath, realFilePath);
      moved = true;
      return {
        fileName: uniqueFileName,
        filePath: realFilePath,
        mimeType,
        size: sourceStats.size,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      console.error("[StorageService] Failed to store uploaded file", error);
      throw new AppError("Failed to store file", 500);
    } finally {
      if (!moved) {
        await this.cleanupTemporaryFiles([realTempFilePath]);
      }
    }
  }

  /**
   * Retrieve a stored file by path (must be verified to be safe first)
   */
  async retrieveFile(filePath: string): Promise<FileData> {
    // Prevent path traversal: ensure the resolved path is within uploads
    const realPath = path.resolve(filePath);
    const realUploadsDir = path.resolve(this.uploadsDir);

    if (!realPath.startsWith(realUploadsDir)) {
      throw new AppError("Unauthorized file access", 403);
    }

    try {
      if (!fs.existsSync(realPath)) {
        throw new AppError("File not found", 404);
      }

      const fileData = fs.readFileSync(realPath);
      const mimeType = this.getMimeTypeFromExtension(path.extname(realPath));
      const fileName = path.basename(realPath);

      return { fileData, mimeType, fileName };
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(
        `Failed to retrieve file: ${error instanceof Error ? error.message : "unknown error"}`,
        500,
      );
    }
  }

  /**
   * Delete a stored file
   */
  async deleteFile(filePath: string): Promise<void> {
    const realPath = path.resolve(filePath);
    const realUploadsDir = path.resolve(this.uploadsDir);

    if (!realPath.startsWith(realUploadsDir)) {
      throw new AppError("Unauthorized file access", 403);
    }

    try {
      if (fs.existsSync(realPath)) {
        fs.unlinkSync(realPath);
      }
    } catch (error) {
      throw new AppError(
        `Failed to delete file: ${error instanceof Error ? error.message : "unknown error"}`,
        500,
      );
    }
  }

  private getExtensionFromMimeType(mimeType: string): string {
    const mimeToExt: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    };
    return mimeToExt[mimeType] || "bin";
  }

  private getMimeTypeFromExtension(ext: string): string {
    const extToMime: Record<string, string> = {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
    };
    return extToMime[ext.toLowerCase()] || "application/octet-stream";
  }

  private ensureDirectoryExists(dir: string): void {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

// Export singleton instance
export const storageService = new StorageService();
