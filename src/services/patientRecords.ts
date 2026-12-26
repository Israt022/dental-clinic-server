import { Request, Response, Router } from "express";
import prisma from "../lib/prisma";
import supabaseAdmin from "../lib/supabaseAdmin";
import authenticate from "../middleware/auth";

const PRIVATE_BUCKET = "medical-files";

type ToothConditionRow = {
    toothNumber: number;
    condition: string;
    treatmentDate: Date | null;
    notes: string | null;
    materialUsed: string | null;
};

type TreatmentPlanItemRow = {
    visitNumber: number;
    status: string;
};

type TreatmentPlanRow = {
    items: TreatmentPlanItemRow[];
};

const router = Router();

router.use(authenticate);

const getPatientId = (res: Response) => {
    if (res.locals.userRole !== "Patient") return null;
    return res.locals.profile?.id ?? null;
};

// GET - Patient Dental Records Summary & 32-Tooth Chart
router.get("/summary", async (_req: Request, res: Response) => {
    try {
        const patientId = getPatientId(res);

        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access their dental records.",
            });
        }

        const [toothConditions, totalRecords, diagnosticImages, treatmentPlans] =
            await Promise.all([
                prisma.toothCondition.findMany({
                    where: { patientId },
                    orderBy: { toothNumber: "asc" },
                }),
                prisma.dentalRecord.count({
                    where: { patientId },
                }),
                prisma.dentalRecord.count({
                    where: {
                        patientId,
                        recordType: { in: ["XRay", "CBCT", "ClinicalReport"] },
                    },
                }),
                prisma.treatmentPlan.count({
                    where: { patientId },
                }),
            ]);

        const conditionMap = new Map<number, ToothConditionRow>(
            toothConditions.map((tooth: ToothConditionRow) => [
                tooth.toothNumber,
                tooth,
            ])
        );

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
    } catch (error) {
        console.error("GET PATIENT RECORDS SUMMARY ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve dental records summary.",
        });
    }
});

// GET - Selected Tooth Details & History
router.get(
    "/teeth/:toothNumber",
    async (req: Request, res: Response) => {
        try {
            const patientId = getPatientId(res);
            const toothNumber = Number(req.params.toothNumber);

            if (!patientId) {
                return res.status(403).json({
                    success: false,
                    message: "Only patients can access tooth details.",
                });
            }

            if (
                !Number.isInteger(toothNumber) ||
                toothNumber < 1 ||
                toothNumber > 32
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Tooth number must be between 1 and 32.",
                });
            }

            const tooth = await prisma.toothCondition.findUnique({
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
        } catch (error) {
            console.error("GET TOOTH DETAILS ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to retrieve tooth details.",
            });
        }
    }
);

// GET - Patient Diagnostic Records (X-Ray & CBCT)
router.get("/diagnostics", async (_req: Request, res: Response) => {
    try {
        const patientId = getPatientId(res);

        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access diagnostic records.",
            });
        }

        const records = await prisma.dentalRecord.findMany({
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

        const recordsWithUrls = await Promise.all(
            records.map(async ({ storageKey, ...rest }) => {
                let signedUrl: string | null = null;
                if (storageKey) {
                    const { data } = await supabaseAdmin.storage
                        .from(PRIVATE_BUCKET)
                        .createSignedUrl(storageKey, 300);
                    signedUrl = data?.signedUrl ?? null;
                }
                return {
                    ...rest,
                    signedUrl,
                };
            }),
        );

        return res.status(200).json({
            success: true,
            data: recordsWithUrls,
        });
    } catch (error) {
        console.error("GET DIAGNOSTIC RECORDS ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve diagnostic records.",
        });
    }
});

// GET - Patient Treatment Plans & Visit Progress
router.get("/treatment-plans", async (_req: Request, res: Response) => {
    try {
        const patientId = getPatientId(res);

        if (!patientId) {
            return res.status(403).json({
                success: false,
                message: "Only patients can access treatment plans.",
            });
        }

        const treatmentPlans = await prisma.treatmentPlan.findMany({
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

        const data = treatmentPlans.map((plan: TreatmentPlanRow) => {
            const totalVisits = new Set(
                plan.items.map((item: TreatmentPlanItemRow) => item.visitNumber)
            ).size;

            const completedVisits = new Set(
                plan.items
                    .filter(
                        (item: TreatmentPlanItemRow) =>
                            item.status === "Completed"
                    )
                    .map((item: TreatmentPlanItemRow) => item.visitNumber)
            ).size;

            const completedItems = plan.items.filter(
                (item: TreatmentPlanItemRow) => item.status === "Completed"
            ).length;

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
    } catch (error) {
        console.error("GET TREATMENT PLANS ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve treatment plans.",
        });
    }
});

export default router;