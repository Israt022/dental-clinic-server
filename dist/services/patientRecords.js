"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = __importDefault(require("../lib/prisma"));
const supabaseAdmin_1 = __importDefault(require("../lib/supabaseAdmin"));
const auth_1 = __importDefault(require("../middleware/auth"));
const PRIVATE_BUCKET = "medical-files";
const router = (0, express_1.Router)();
router.use(auth_1.default);
const getPatientId = (res) => {
    if (res.locals.userRole !== "Patient")
        return null;
    return res.locals.profile?.id ?? null;
};
// GET - Patient Dental Records Summary & 32-Tooth Chart
router.get("/summary", async (_req, res) => {
    try {
        const patientId = getPatientId(res);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access their dental records.",
            });
        }
        const [toothConditions, totalRecords, diagnosticImages, treatmentPlans] = await Promise.all([
            prisma_1.default.toothCondition.findMany({
                where: { patientId },
                orderBy: { toothNumber: "asc" },
            }),
            prisma_1.default.dentalRecord.count({
                where: { patientId },
            }),
            prisma_1.default.dentalRecord.count({
                where: {
                    patientId,
                    recordType: { in: ["XRay", "CBCT", "ClinicalReport"] },
                },
            }),
            prisma_1.default.treatmentPlan.count({
                where: { patientId },
            }),
        ]);
        const conditionMap = new Map(toothConditions.map((tooth) => [
            tooth.toothNumber,
            tooth,
        ]));
        const teeth = Array.from({ length: 32 }, (_, index) => {
            const toothNumber = index + 1;
            const tooth = conditionMap.get(toothNumber);
            return {
                toothNumber,
                condition: tooth?.condition ?? "Healthy",
                treatmentDate: tooth?.treatmentDate ?? null,
                notes: tooth?.notes ?? null,
                materialUsed: tooth?.materialUsed ?? null,
            };
        });
        return res.status(200).json({
            success: true,
            data: {
                stats: {
                    totalRecords,
                    diagnosticImages,
                    treatmentPlans,
                },
                teeth,
            },
        });
    }
    catch (error) {
        console.error("GET PATIENT RECORDS SUMMARY ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to retrieve dental records summary.",
        });
    }
});
// GET - Selected Tooth Details & History
router.get("/teeth/:toothNumber", async (req, res) => {
    try {
        const patientId = getPatientId(res);
        const toothNumber = Number(req.params.toothNumber);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access tooth details.",
            });
        }
        if (!Number.isInteger(toothNumber) ||
            toothNumber < 1 ||
            toothNumber > 32) {
            return res.status(400).json({
                success: false,
                message: "Tooth number must be between 1 and 32.",
            });
        }
        const tooth = await prisma_1.default.toothCondition.findUnique({
            where: {
                patientId_toothNumber: {
                    patientId,
                    toothNumber,
                },
            },
            include: {
                history: {
                    orderBy: { recordedAt: "desc" },
                    include: {
                        dentist: {
                            select: {
                                id: true,
                                name: true,
                            },
                        },
                    },
                },
                dentist: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
        });
        return res.status(200).json({
            success: true,
            data: {
                toothNumber,
                condition: tooth?.condition ?? "Healthy",
                treatmentDate: tooth?.treatmentDate ?? null,
                notes: tooth?.notes ?? null,
                materialUsed: tooth?.materialUsed ?? null,
                dentist: tooth?.dentist ?? null,
                history: tooth?.history ?? [],
            },
        });
    }
    catch (error) {
        console.error("GET TOOTH DETAILS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to retrieve tooth details.",
        });
    }
});
// GET - Patient Diagnostic Records (X-Ray & CBCT)
router.get("/diagnostics", async (_req, res) => {
    try {
        const patientId = getPatientId(res);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access diagnostic records.",
            });
        }
        const records = await prisma_1.default.dentalRecord.findMany({
            where: {
                patientId,
                recordType: {
                    in: ["XRay", "CBCT", "ClinicalReport"],
                },
            },
            orderBy: { recordedAt: "desc" },
            select: {
                id: true,
                title: true,
                description: true,
                recordType: true,
                originalFileName: true,
                storageKey: true,
                mimeType: true,
                fileSizeBytes: true,
                recordedAt: true,
                uploadedBy: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
                appointment: {
                    select: {
                        id: true,
                        appointmentDate: true,
                    },
                },
            },
        });
        const recordsWithUrls = await Promise.all(records.map(async ({ storageKey, ...rest }) => {
            let signedUrl = null;
            if (storageKey) {
                const { data } = await supabaseAdmin_1.default.storage
                    .from(PRIVATE_BUCKET)
                    .createSignedUrl(storageKey, 300);
                signedUrl = data?.signedUrl ?? null;
            }
            return {
                ...rest,
                signedUrl,
            };
        }));
        return res.status(200).json({
            success: true,
            data: recordsWithUrls,
        });
    }
    catch (error) {
        console.error("GET DIAGNOSTIC RECORDS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to retrieve diagnostic records.",
        });
    }
});
// GET - Patient Treatment Plans & Visit Progress
router.get("/treatment-plans", async (_req, res) => {
    try {
        const patientId = getPatientId(res);
        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access treatment plans.",
            });
        }
        const treatmentPlans = await prisma_1.default.treatmentPlan.findMany({
            where: { patientId },
            orderBy: { createdAt: "desc" },
            include: {
                dentist: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
                items: {
                    orderBy: [
                        { visitNumber: "asc" },
                        { createdAt: "asc" },
                    ],
                },
            },
        });
        const data = treatmentPlans.map((plan) => {
            const totalVisits = new Set(plan.items.map((item) => item.visitNumber)).size;
            const completedVisits = new Set(plan.items
                .filter((item) => item.status === "Completed")
                .map((item) => item.visitNumber)).size;
            const completedItems = plan.items.filter((item) => item.status === "Completed").length;
            return {
                ...plan,
                progress: {
                    totalVisits,
                    completedVisits,
                    totalItems: plan.items.length,
                    completedItems,
                },
            };
        });
        return res.status(200).json({
            success: true,
            data,
        });
    }
    catch (error) {
        console.error("GET TREATMENT PLANS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to retrieve treatment plans.",
        });
    }
});
exports.default = router;
