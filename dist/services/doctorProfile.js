"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const prisma_1 = __importDefault(require("../lib/prisma"));
const auth_1 = __importDefault(require("../middleware/auth"));
const cloudinary_1 = require("../lib/cloudinary");
const audit_1 = __importDefault(require("./audit"));
const router = (0, express_1.Router)();
const avatarUpload = (0, multer_1.default)({
    storage: multer_1.default.memoryStorage(),
    limits: { fileSize: cloudinary_1.MAX_CMS_IMAGE_BYTES },
});
router.use(auth_1.default);
const getDentistId = (res) => {
    if (res.locals.userRole !== "Dentist")
        return null;
    return res.locals.profile?.id ?? null;
};
const doctorProfileSelect = {
    id: true,
    name: true,
    email: true,
    phone: true,
    avatar: true,
    dateOfBirth: true,
    gender: true,
    address: true,
    // Professional Profile
    credentials: true,
    specialty: true,
    licenseNo: true,
    yearsExperience: true,
    bio: true,
    languages: true,
    isPublic: true,
    createdAt: true,
    updatedAt: true,
};
// GET Doctor Profile
router.get("/profile", async (_req, res) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }
        const profile = await prisma_1.default.user.findUnique({
            where: { id: dentistId },
            select: doctorProfileSelect,
        });
        if (!profile) {
            return res.status(404).json({
                success: false,
                message: "Doctor profile not found.",
            });
        }
        return res.status(200).json({
            success: true,
            data: profile,
        });
    }
    catch (error) {
        console.error("GET DOCTOR PROFILE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch doctor profile.",
        });
    }
});
// UPDATE Doctor Profile
router.patch("/profile", async (req, res) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }
        const { name, phone, dateOfBirth, gender, address, credentials, specialty, licenseNo, yearsExperience, bio, languages, } = req.body;
        const validGenders = [
            "Male",
            "Female",
            "Other",
            "PreferNotToSay",
        ];
        if (gender !== undefined && !validGenders.includes(gender)) {
            return res.status(400).json({
                success: false,
                message: "Invalid gender value.",
            });
        }
        if (dateOfBirth !== undefined) {
            const parsedDate = new Date(dateOfBirth);
            if (!dateOfBirth ||
                Number.isNaN(parsedDate.getTime())) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid date of birth.",
                });
            }
        }
        // Validate professional profile fields
        if (yearsExperience !== undefined &&
            yearsExperience !== null &&
            (!Number.isInteger(yearsExperience) || yearsExperience < 0)) {
            return res.status(400).json({
                success: false,
                message: "Years of experience must be a non-negative integer.",
            });
        }
        if (languages !== undefined &&
            (!Array.isArray(languages) ||
                !languages.every((language) => typeof language === "string"))) {
            return res.status(400).json({
                success: false,
                message: "Languages must be an array of strings.",
            });
        }
        const professionalStringFields = {
            credentials,
            specialty,
            licenseNo,
            bio,
        };
        for (const [field, value] of Object.entries(professionalStringFields)) {
            if (value !== undefined && value !== null && typeof value !== "string") {
                return res.status(400).json({
                    success: false,
                    message: `Invalid ${field} value.`,
                });
            }
        }
        const updateData = {};
        const fields = {
            name,
            phone,
            dateOfBirth: dateOfBirth
                ? new Date(dateOfBirth)
                : dateOfBirth === null
                    ? null
                    : undefined,
            gender,
            address,
            // Professional Profile
            credentials,
            specialty,
            licenseNo,
            yearsExperience,
            bio,
            languages,
        };
        Object.entries(fields).forEach(([key, value]) => {
            if (value !== undefined) {
                updateData[key] = value;
            }
        });
        const updatedProfile = await prisma_1.default.user.update({
            where: { id: dentistId },
            data: updateData,
            select: doctorProfileSelect,
        });
        await (0, audit_1.default)({
            req,
            action: "DOCTOR_PROFILE_UPDATED",
            userId: dentistId,
        });
        return res.status(200).json({
            success: true,
            message: "Doctor profile updated successfully.",
            data: updatedProfile,
        });
    }
    catch (error) {
        console.error("UPDATE DOCTOR PROFILE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update doctor profile.",
        });
    }
});
// UPLOAD Doctor Avatar
router.post("/profile/avatar", avatarUpload.single("avatar"), async (req, res) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Profile image is required.",
            });
        }
        const validationError = (0, cloudinary_1.validateCmsImageFile)(req.file);
        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError,
            });
        }
        const uploaded = await (0, cloudinary_1.uploadImageBufferToCloudinary)({
            buffer: req.file.buffer,
            folder: "dental-clinic/profiles",
        });
        const updatedProfile = await prisma_1.default.user.update({
            where: { id: dentistId },
            data: {
                avatar: uploaded.secureUrl,
            },
            select: doctorProfileSelect,
        });
        await (0, audit_1.default)({
            req,
            action: `DOCTOR_AVATAR_UPLOAD:${uploaded.publicId}`,
            userId: dentistId,
        });
        return res.status(200).json({
            success: true,
            message: "Profile photo updated successfully.",
            data: updatedProfile,
        });
    }
    catch (error) {
        console.error("DOCTOR AVATAR UPLOAD ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to upload profile photo.",
        });
    }
});
exports.default = router;
