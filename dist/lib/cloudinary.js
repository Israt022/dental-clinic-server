"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_CMS_IMAGE_BYTES = void 0;
exports.validateCmsImageFile = validateCmsImageFile;
exports.uploadImageBufferToCloudinary = uploadImageBufferToCloudinary;
exports.deleteCloudinaryAsset = deleteCloudinaryAsset;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_path_1 = __importDefault(require("node:path"));
const cloudinary_1 = require("cloudinary");
const ALLOWED_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/avif",
]);
const ALLOWED_EXTENSIONS = new Set([
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".avif",
]);
exports.MAX_CMS_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
function ensureCloudinaryConfigured() {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
        throw new Error("Cloudinary credentials are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in backend .env.");
    }
    cloudinary_1.v2.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
    });
}
function validateCmsImageFile(file) {
    const ext = node_path_1.default.extname(file.originalname).toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        return "Invalid file MIME type. Allowed types: JPEG, PNG, WebP, AVIF.";
    }
    if (!ALLOWED_EXTENSIONS.has(ext)) {
        return "Invalid file extension. Allowed extensions: .jpg, .jpeg, .png, .webp, .avif.";
    }
    if (file.size <= 0 || file.size > exports.MAX_CMS_IMAGE_BYTES) {
        return "Image size must be between 1 byte and 5 MB.";
    }
    return null;
}
async function uploadImageBufferToCloudinary(params) {
    ensureCloudinaryConfigured();
    const uniqueName = `cms-${Date.now()}-${node_crypto_1.default.randomUUID().slice(0, 8)}`;
    return new Promise((resolve, reject) => {
        const stream = cloudinary_1.v2.uploader.upload_stream({
            folder: params.folder,
            public_id: uniqueName,
            resource_type: "image",
            overwrite: false,
        }, (error, result) => {
            if (error || !result?.secure_url || !result.public_id) {
                reject(new Error(error?.message ||
                    "Failed to upload image to Cloudinary."));
                return;
            }
            resolve({
                secureUrl: result.secure_url,
                publicId: result.public_id,
            });
        });
        stream.end(params.buffer);
    });
}
async function deleteCloudinaryAsset(publicId) {
    if (!publicId.trim())
        return;
    try {
        ensureCloudinaryConfigured();
        await cloudinary_1.v2.uploader.destroy(publicId, { resource_type: "image" });
    }
    catch (error) {
        console.error("CLOUDINARY CLEANUP ERROR:", error);
    }
}
