"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = __importDefault(require("../lib/prisma"));
const auth_1 = __importDefault(require("../middleware/auth"));
const multer_1 = __importDefault(require("multer"));
const cloudinary_1 = require("../lib/cloudinary");
const audit_1 = __importDefault(require("../services/audit"));
const router = (0, express_1.Router)();
const avatarUpload = (0, multer_1.default)({
    storage: multer_1.default.memoryStorage(),
    limits: { fileSize: cloudinary_1.MAX_CMS_IMAGE_BYTES },
});
router.use(auth_1.default);
const getPatientId = (res) => {
    if (res.locals.userRole !== "Patient")
        return null;
    return res.locals.profile?.id ?? null;
};
// UPLOAD PROFILE AVATAR - All authenticated roles
router.post("/profile/avatar", avatarUpload.single("avatar"), async (req, res) => {
    try {
        const userId = res.locals.profile?.id;
        const role = res.locals.userRole;
        const allowedRoles = [
            "Patient",
            "Dentist",
            "Receptionist",
            "ClinicAdmin",
        ];
        if (!userId || !allowedRoles.includes(role)) {
            return res.status(403).json({
                success: false,
                message: "You are not allowed to upload a profile photo.",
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
            where: { id: userId },
            data: {
                avatar: uploaded.secureUrl,
            },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                avatar: true,
                dateOfBirth: true,
                gender: true,
                bloodGroup: true,
                address: true,
                emergencyContactName: true,
                emergencyContactPhone: true,
                insuranceProvider: true,
                insurancePolicyId: true,
                reminderSms: true,
                reminderWhatsapp: true,
                reminderEmail: true,
                medicalIntake: true,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `PROFILE_AVATAR_UPLOAD:${uploaded.publicId}`,
            userId,
        });
        return res.status(200).json({
            success: true,
            message: "Profile photo updated successfully.",
            data: updatedProfile,
        });
    }
    catch (error) {
        console.error("PROFILE AVATAR UPLOAD ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to upload profile photo.",
        });
    }
});
// GET patient profile
router.get("/profile", async (_req, res) => {
    try {
        const patientId = getPatientId(res);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Patient access required",
            });
        }
        const profile = await prisma_1.default.user.findUnique({
            where: { id: patientId },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                avatar: true,
                dateOfBirth: true,
                gender: true,
                bloodGroup: true,
                address: true,
                emergencyContactName: true,
                emergencyContactPhone: true,
                insuranceProvider: true,
                insurancePolicyId: true,
                reminderSms: true,
                reminderWhatsapp: true,
                reminderEmail: true,
                medicalIntake: true,
            },
        });
        if (!profile) {
            return res.status(404).json({
                success: false,
                message: "Patient profile not found",
            });
        }
        return res.status(200).json({
            success: true,
            data: profile,
        });
    }
    catch (error) {
        console.error("Get patient profile error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch patient profile",
        });
    }
});
// UPDATE patient profile
router.patch("/profile", async (req, res) => {
    try {
        const patientId = getPatientId(res);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Patient access required",
            });
        }
        const { name, phone, dateOfBirth, gender, bloodGroup, address, emergencyContactName, emergencyContactPhone, insuranceProvider, insurancePolicyId, reminderSms, reminderWhatsapp, reminderEmail, medicalIntake, } = req.body;
        const validGenders = [
            "Male",
            "Female",
            "Other",
            "PreferNotToSay",
        ];
        if (gender !== undefined && !validGenders.includes(gender)) {
            return res.status(400).json({
                success: false,
                message: "Invalid gender value",
            });
        }
        if (medicalIntake?.dentalAnxietyLevel !== undefined &&
            !["Low", "Moderate", "High"].includes(medicalIntake.dentalAnxietyLevel)) {
            return res.status(400).json({
                success: false,
                message: "Invalid dental anxiety level",
            });
        }
        const userData = {};
        const userFields = {
            name,
            phone,
            dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : undefined,
            gender,
            bloodGroup,
            address,
            emergencyContactName,
            emergencyContactPhone,
            insuranceProvider,
            insurancePolicyId,
            reminderSms,
            reminderWhatsapp,
            reminderEmail,
        };
        Object.entries(userFields).forEach(([key, value]) => {
            if (value !== undefined) {
                userData[key] = value;
            }
        });
        const intakeFields = [
            "drugAllergies",
            "hasBloodPressure",
            "hasDiabetes",
            "isPregnant",
            "currentMedications",
            "bloodThinners",
            "chronicConditions",
            "dentalAnxietyLevel",
            "privacyConsent",
        ];
        const intakeData = {};
        if (medicalIntake && typeof medicalIntake === "object") {
            intakeFields.forEach((field) => {
                if (medicalIntake[field] !== undefined) {
                    intakeData[field] = medicalIntake[field];
                }
            });
            if (medicalIntake.privacyConsent === true) {
                intakeData.consentedAt = new Date();
            }
        }
        const updatedProfile = await prisma_1.default.$transaction(async (tx) => {
            if (Object.keys(userData).length > 0) {
                await tx.user.update({
                    where: { id: patientId },
                    data: userData,
                });
            }
            if (Object.keys(intakeData).length > 0) {
                await tx.medicalIntake.upsert({
                    where: { userId: patientId },
                    create: {
                        userId: patientId,
                        ...intakeData,
                    },
                    update: intakeData,
                });
            }
            await tx.auditLog.create({
                data: {
                    userId: patientId,
                    action: "PATIENT_PROFILE_UPDATED",
                    ipAddress: req.ip,
                    device: req.get("user-agent"),
                },
            });
            return tx.user.findUnique({
                where: { id: patientId },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    phone: true,
                    avatar: true,
                    dateOfBirth: true,
                    gender: true,
                    bloodGroup: true,
                    address: true,
                    emergencyContactName: true,
                    emergencyContactPhone: true,
                    insuranceProvider: true,
                    insurancePolicyId: true,
                    reminderSms: true,
                    reminderWhatsapp: true,
                    reminderEmail: true,
                    medicalIntake: true,
                },
            });
        });
        return res.status(200).json({
            success: true,
            message: "Patient profile updated successfully",
            data: updatedProfile,
        });
    }
    catch (error) {
        console.error("Update patient profile error:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update patient profile",
        });
    }
});
exports.default = router;
