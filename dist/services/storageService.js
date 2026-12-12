"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.storageService = exports.StorageService = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const AppError_1 = require("../errors/AppError");
/**
 * StorageService provides abstraction for file storage.
 * Current implementation uses local filesystem in the uploads/ directory.
 * Can be replaced with cloud storage (S3, Azure, Supabase, etc.) later.
 */
class StorageService {
    constructor(uploadsDir = "uploads") {
        this.uploadsDir = uploadsDir;
        this.ensureDirectoryExists(this.uploadsDir);
    }
    getInspectionTempDirectory() {
        const tempDir = path_1.default.resolve(this.uploadsDir, "tmp", "inspection-photos");
        this.ensureDirectoryExists(tempDir);
        return tempDir;
    }
    resolveTemporaryFilePath(filePath) {
        const tempDir = this.getInspectionTempDirectory();
        const realPath = path_1.default.resolve(filePath);
        const relativePath = path_1.default.relative(tempDir, realPath);
        if (!relativePath || relativePath.startsWith("..") || path_1.default.isAbsolute(relativePath)) {
            throw new AppError_1.AppError("Invalid temporary upload path", 400);
        }
        return realPath;
    }
    async cleanupTemporaryFiles(filePaths) {
        await Promise.all(filePaths.map(async (filePath) => {
            const realPath = this.resolveTemporaryFilePath(filePath);
            try {
                await fs_1.default.promises.unlink(realPath);
            }
            catch (error) {
                if (error instanceof Error && "code" in error && error.code === "ENOENT")
                    return;
                console.error("[StorageService] Temporary upload cleanup failed", error);
                throw new AppError_1.AppError("Failed to clean temporary upload file", 500);
            }
        }));
    }
    async cleanupStaleTemporaryFiles(maxAgeMs) {
        if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
            throw new AppError_1.AppError("Invalid temporary upload cleanup age", 500);
        }
        const tempDir = this.getInspectionTempDirectory();
        const cutoff = Date.now() - maxAgeMs;
        const entries = await fs_1.default.promises.readdir(tempDir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isFile())
                continue;
            const filePath = path_1.default.join(tempDir, entry.name);
            const stats = await fs_1.default.promises.stat(filePath);
            if (stats.mtimeMs < cutoff) {
                await this.cleanupTemporaryFiles([filePath]);
            }
        }
    }
    /**
     * Store an uploaded file safely
     */
    async storeFile(tempFilePath, mimeType, _originalFileName, subdirectory) {
        const realTempFilePath = this.resolveTemporaryFilePath(tempFilePath);
        let moved = false;
        try {
            const sourceStats = await fs_1.default.promises.stat(realTempFilePath);
            if (!sourceStats.isFile() || sourceStats.size === 0) {
                throw new AppError_1.AppError("Uploaded file is empty", 400);
            }
            const uploadsRoot = path_1.default.resolve(this.uploadsDir);
            const realTargetDir = path_1.default.resolve(uploadsRoot, subdirectory);
            const relativeTargetDir = path_1.default.relative(uploadsRoot, realTargetDir);
            if (relativeTargetDir === ".." ||
                relativeTargetDir.startsWith(`..${path_1.default.sep}`) ||
                path_1.default.isAbsolute(relativeTargetDir)) {
                throw new AppError_1.AppError("Invalid file path", 400);
            }
            this.ensureDirectoryExists(realTargetDir);
            const uniqueFileName = `${crypto_1.default.randomBytes(16).toString("hex")}.${this.getExtensionFromMimeType(mimeType)}`;
            const realFilePath = path_1.default.join(realTargetDir, uniqueFileName);
            const targetStats = await fs_1.default.promises.stat(realTargetDir);
            if (sourceStats.dev !== targetStats.dev) {
                throw new AppError_1.AppError("Temporary and final upload directories must share a filesystem", 500);
            }
            await fs_1.default.promises.rename(realTempFilePath, realFilePath);
            moved = true;
            return {
                fileName: uniqueFileName,
                filePath: realFilePath,
                mimeType,
                size: sourceStats.size,
            };
        }
        catch (error) {
            if (error instanceof AppError_1.AppError)
                throw error;
            console.error("[StorageService] Failed to store uploaded file", error);
            throw new AppError_1.AppError("Failed to store file", 500);
        }
        finally {
            if (!moved) {
                await this.cleanupTemporaryFiles([realTempFilePath]);
            }
        }
    }
    /**
     * Retrieve a stored file by path (must be verified to be safe first)
     */
    async retrieveFile(filePath) {
        // Prevent path traversal: ensure the resolved path is within uploads
        const realPath = path_1.default.resolve(filePath);
        const realUploadsDir = path_1.default.resolve(this.uploadsDir);
        if (!realPath.startsWith(realUploadsDir)) {
            throw new AppError_1.AppError("Unauthorized file access", 403);
        }
        try {
            if (!fs_1.default.existsSync(realPath)) {
                throw new AppError_1.AppError("File not found", 404);
            }
            const fileData = fs_1.default.readFileSync(realPath);
            const mimeType = this.getMimeTypeFromExtension(path_1.default.extname(realPath));
            const fileName = path_1.default.basename(realPath);
            return { fileData, mimeType, fileName };
        }
        catch (error) {
            if (error instanceof AppError_1.AppError) {
                throw error;
            }
            throw new AppError_1.AppError(`Failed to retrieve file: ${error instanceof Error ? error.message : "unknown error"}`, 500);
        }
    }
    /**
     * Delete a stored file
     */
    async deleteFile(filePath) {
        const realPath = path_1.default.resolve(filePath);
        const realUploadsDir = path_1.default.resolve(this.uploadsDir);
        if (!realPath.startsWith(realUploadsDir)) {
            throw new AppError_1.AppError("Unauthorized file access", 403);
        }
        try {
            if (fs_1.default.existsSync(realPath)) {
                fs_1.default.unlinkSync(realPath);
            }
        }
        catch (error) {
            throw new AppError_1.AppError(`Failed to delete file: ${error instanceof Error ? error.message : "unknown error"}`, 500);
        }
    }
    getExtensionFromMimeType(mimeType) {
        const mimeToExt = {
            "image/jpeg": "jpg",
            "image/png": "png",
            "image/webp": "webp",
        };
        return mimeToExt[mimeType] || "bin";
    }
    getMimeTypeFromExtension(ext) {
        const extToMime = {
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
        };
        return extToMime[ext.toLowerCase()] || "application/octet-stream";
    }
    ensureDirectoryExists(dir) {
        if (!fs_1.default.existsSync(dir)) {
            fs_1.default.mkdirSync(dir, { recursive: true });
        }
    }
}
exports.StorageService = StorageService;
// Export singleton instance
exports.storageService = new StorageService();
