
import { Router, Request, Response } from "express";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";

import multer from "multer";
import {
    uploadImageBufferToCloudinary,
    validateCmsImageFile,
    MAX_CMS_IMAGE_BYTES,
} from "../lib/cloudinary";
import createAuditLog from "../services/audit";

const router = Router();

const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_CMS_IMAGE_BYTES },
});

router.use(authenticate);

const getPatientId = (res: Response) => {
    if (res.locals.userRole !== "Patient") return null;
    return res.locals.profile?.id ?? null;
};

// UPLOAD PROFILE AVATAR - All authenticated roles
router.post(
    "/profile/avatar",
    avatarUpload.single("avatar"),
    async (req: Request, res: Response) => {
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

            const validationError = validateCmsImageFile(req.file);

            if (validationError) {
                return res.status(400).json({
                    success: false,
                    message: validationError,
                });
            }

            const uploaded = await uploadImageBufferToCloudinary({
                buffer: req.file.buffer,
                folder: "dental-clinic/profiles",
            });

            const updatedProfile = await prisma.user.update({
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

            await createAuditLog({
                req,
                action: `PROFILE_AVATAR_UPLOAD:${uploaded.publicId}`,
                userId,
            });

            return res.status(200).json({
                success: true,
                message: "Profile photo updated successfully.",
                data: updatedProfile,
            });
        } catch (error) {
            console.error("PROFILE AVATAR UPLOAD ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to upload profile photo.",
            });
        }
    },
);

// GET patient profile
router.get("/profile", async (_req: Request, res: Response) => {
    try {
        const patientId = getPatientId(res);

        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Patient access required",
            });
        }

        const profile = await prisma.user.findUnique({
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
    } catch (error) {
        console.error("Get patient profile error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch patient profile",
        });
    }
});

// UPDATE patient profile
router.patch("/profile", async (req: Request, res: Response) => {
    try {
        const patientId = getPatientId(res);

        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Patient access required",
            });
        }

        const {
            name,
            phone,
            dateOfBirth,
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
            medicalIntake,
        } = req.body;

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

        if (
            medicalIntake?.dentalAnxietyLevel !== undefined &&
            !["Low", "Moderate", "High"].includes(
                medicalIntake.dentalAnxietyLevel
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid dental anxiety level",
            });
        }

        const userData: Record<string, unknown> = {};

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

        const intakeData: Record<string, unknown> = {};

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

        const updatedProfile = await prisma.$transaction(async (tx) => {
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
    } catch (error) {
        console.error("Update patient profile error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to update patient profile",
        });
    }
});

// GET PATIENT BILLING & INVOICES (P20)
router.get("/billing", async (_req: Request, res: Response) => {
    try {
        const patientId = getPatientId(res);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access their billing records.",
            });
        }

        const now = new Date();

        const appointments = await prisma.appointment.findMany({
            where: {
                patientId,
                status: { not: "Cancelled" },
            },
            orderBy: { appointmentDate: "desc" },
            include: {
                dentist: { select: { id: true, name: true } },
                branch: { select: { id: true, name: true } },
                appointmentServices: {
                    select: {
                        id: true,
                        serviceName: true,
                        quantity: true,
                        durationMins: true,
                        unitPrice: true,
                    },
                },
                paymentTransactions: {
                    orderBy: { createdAt: "desc" },
                    select: {
                        id: true,
                        gateway: true,
                        tranId: true,
                        valId: true,
                        bankTranId: true,
                        amount: true,
                        currency: true,
                        status: true,
                        cardType: true,
                        cardIssuer: true,
                        verifiedAt: true,
                        createdAt: true,
                    },
                },
            },
        });

        const invoices = appointments
            .filter(
                (apt) =>
                    Number(apt.totalAmount) > 0 ||
                    Number(apt.depositAmount) > 0 ||
                    apt.paymentTransactions.length > 0
            )
            .map((apt) => {
                const totalAmount = Number(apt.totalAmount);
                const depositAmount = Number(apt.depositAmount);

                const paidFromTx = apt.paymentTransactions
                    .filter((tx) => tx.status === "Paid")
                    .reduce((sum, tx) => sum + Number(tx.amount), 0);

                const paidAmount =
                    paidFromTx > 0
                        ? paidFromTx
                        : apt.paymentStatus === "Paid"
                          ? totalAmount
                          : 0;

                const dueAmount = Math.max(0, totalAmount - paidAmount);

                const treatment =
                    apt.appointmentServices.length > 0
                        ? apt.appointmentServices
                              .map((s) => s.serviceName)
                              .join(", ")
                        : apt.reason || "Dental Consultation";

                const canPayOnline =
                    apt.paymentOption === "Deposit" &&
                    apt.status === "PendingLock" &&
                    apt.paymentStatus !== "Paid" &&
                    depositAmount > 0 &&
                    (!apt.lockExpiresAt || apt.lockExpiresAt > now);

                const computedStatus =
                    dueAmount <= 0 && paidAmount > 0
                        ? "Paid"
                        : paidAmount > 0 && dueAmount > 0
                          ? "Partial"
                          : apt.paymentStatus === "NotRequired"
                            ? "NotRequired"
                            : "Pending";

                return {
                    id: apt.id,
                    invoiceNumber: `INV-${apt.id.slice(0, 8).toUpperCase()}`,
                    appointmentId: apt.id,
                    date: apt.appointmentDate,
                    treatment,
                    dentistName: apt.dentist.name,
                    branchName: apt.branch?.name ?? "Serene Dental Care",
                    totalAmount,
                    depositAmount,
                    paidAmount,
                    dueAmount,
                    paymentOption: apt.paymentOption,
                    paymentStatus: computedStatus,
                    appointmentStatus: apt.status,
                    canPayOnline,
                    lineItems: apt.appointmentServices.map((item) => ({
                        id: item.id,
                        serviceName: item.serviceName,
                        quantity: item.quantity,
                        durationMins: item.durationMins,
                        unitPrice: Number(item.unitPrice),
                    })),
                    transactions: apt.paymentTransactions.map((tx) => ({
                        ...tx,
                        amount: Number(tx.amount),
                    })),
                };
            });

        const totalPaid = invoices.reduce((sum, inv) => sum + inv.paidAmount, 0);
        const outstandingBalance = invoices.reduce(
            (sum, inv) => sum + inv.dueAmount,
            0
        );
        const nextDueInvoice = [...invoices]
            .filter((inv) => inv.dueAmount > 0)
            .sort(
                (a, b) =>
                    new Date(a.date).getTime() - new Date(b.date).getTime()
            )[0];

        return res.status(200).json({
            success: true,
            message: "Patient billing records retrieved successfully.",
            data: {
                summary: {
                    totalPaid,
                    outstandingBalance,
                    totalInvoices: invoices.length,
                    nextDueDate: nextDueInvoice ? nextDueInvoice.date : null,
                },
                invoices,
            },
        });
    } catch (error) {
        console.error("GET PATIENT BILLING ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to retrieve billing records.",
        });
    }
});

export default router;
