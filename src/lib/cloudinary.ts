import crypto from "node:crypto";
import path from "node:path";
import { v2 as cloudinary } from "cloudinary";

// export type CmsUploadFolder = "dental-clinic/blog" | "dental-clinic/hero" | "dental-clinic/cases";

export type CmsUploadFolder =
    | "dental-clinic/blog"
    | "dental-clinic/hero"
    | "dental-clinic/profiles"
    | "dental-clinic/cases";
    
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

export const MAX_CMS_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

function ensureCloudinaryConfigured() {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    if (!cloudName || !apiKey || !apiSecret) {
        throw new Error(
            "Cloudinary credentials are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in backend .env.",
        );
    }

    cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
    });
}

export function validateCmsImageFile(file: {
    originalname: string;
    mimetype: string;
    size: number;
}): string | null {
    const ext = path.extname(file.originalname).toLowerCase();

    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        return "Invalid file MIME type. Allowed types: JPEG, PNG, WebP, AVIF.";
    }

    if (!ALLOWED_EXTENSIONS.has(ext)) {
        return "Invalid file extension. Allowed extensions: .jpg, .jpeg, .png, .webp, .avif.";
    }

    if (file.size <= 0 || file.size > MAX_CMS_IMAGE_BYTES) {
        return "Image size must be between 1 byte and 5 MB.";
    }

    return null;
}

export async function uploadImageBufferToCloudinary(params: {
    buffer: Buffer;
    folder: CmsUploadFolder;
}): Promise<{ secureUrl: string; publicId: string }> {
    ensureCloudinaryConfigured();

    const uniqueName = `cms-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            {
                folder: params.folder,
                public_id: uniqueName,
                resource_type: "image",
                overwrite: false,
            },
            (error, result) => {
                if (error || !result?.secure_url || !result.public_id) {
                    reject(
                        new Error(
                            error?.message ||
                                "Failed to upload image to Cloudinary.",
                        ),
                    );
                    return;
                }

                resolve({
                    secureUrl: result.secure_url,
                    publicId: result.public_id,
                });
            },
        );

        stream.end(params.buffer);
    });
}

export async function deleteCloudinaryAsset(publicId: string): Promise<void> {
    if (!publicId.trim()) return;

    try {
        ensureCloudinaryConfigured();
        await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
    } catch (error) {
        console.error("CLOUDINARY CLEANUP ERROR:", error);
    }
}
