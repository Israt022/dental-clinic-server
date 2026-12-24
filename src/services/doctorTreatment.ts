import { Request, Response, Router } from "express";
import {
    Prisma,
    TreatmentConsentStatus,
    TreatmentPlanItemStatus,
    TreatmentPlanStatus,
    ToothSurface,
} from "../generated/prisma/client";

import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import createAuditLog from "../services/audit";

const router = Router();

router.use(authenticate);

const getDentistId = (res: Response): string | null => {
    if (res.locals.userRole !== "Dentist") return null;
    return res.locals.profile?.id ?? null;
};

const isValidToothNumber = (value: unknown): value is number =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 32;

const isValidSurface = (value: unknown): boolean =>
    value === null ||
    value === undefined ||
    Object.values(ToothSurface).includes(value as ToothSurface);

const isValidVisitNumber = (value: unknown): value is number =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 20;

const isOptionalString = (value: unknown): boolean =>
    value === undefined || value === null || typeof value === "string";

const getPatientAccess = async (
    dentistId: string,
    patientId: string
) => {
    const patient = await prisma.user.findFirst({
        where: {
            id: patientId,
            role: "Patient",
            isActive: true,
        },
        select: {
            id: true,
            name: true,
            email: true,
            phone: true,
        },
    });

    if (!patient) {
        return { allowed: false as const, reason: "Patient not found." };
    }

    const appointment = await prisma.appointment.findFirst({
        where: {
            patientId,
            dentistId,
        },
        select: { id: true },
    });

    if (!appointment) {
        return {
            allowed: false as const,
            reason: "You are not authorized to access this patient.",
        };
    }

    return { allowed: true as const, patient };
};

const planInclude = {
    patient: {
        select: {
            id: true,
            name: true,
            email: true,
            phone: true,
        },
    },
    dentist: {
        select: {
            id: true,
            name: true,
            specialty: true,
            licenseNo: true,
        },
    },
    appointment: {
        select: {
            id: true,
            appointmentDate: true,
            status: true,
            service: {
                select: {
                    id: true,
                    name: true,
                },
            },
        },
    },
    items: {
        include: {
            service: {
                select: {
                    id: true,
                    name: true,
                    category: true,
                    durationMins: true,
                    basePrice: true,
                    depositAmount: true,
                },
            },
        },
        orderBy: [
            { visitNumber: "asc" as const },
            { createdAt: "asc" as const },
        ],
    },
} satisfies Prisma.TreatmentPlanInclude;

const normalizeTreatmentItems = async (items: any[]) => {
    const serviceIds = [
        ...new Set(
            items
                .map((item) => item.serviceId)
                .filter(
                    (id: unknown): id is string =>
                        typeof id === "string" && id.length > 0
                )
        ),
    ];

    const services = serviceIds.length
        ? await prisma.dentalService.findMany({
            where: {
                id: { in: serviceIds },
                isActive: true,
            },
            select: {
                id: true,
                name: true,
                basePrice: true,
                depositAmount: true,
            },
        })
        : [];

    if (services.length !== serviceIds.length) {
        return {
            error: "One or more selected services are unavailable.",
        } as const;
    }

    const serviceMap = new Map(
        services.map((service) => [service.id, service])
    );

    for (const item of items) {
        if (
            typeof item.procedureName !== "string" ||
            !item.procedureName.trim() ||
            !isValidVisitNumber(item.visitNumber ?? 1) ||
            !isValidSurface(item.surface)
        ) {
            return {
                error: "Invalid treatment procedure details.",
            } as const;
        }

        if (
            item.toothNumber !== undefined &&
            item.toothNumber !== null &&
            !isValidToothNumber(item.toothNumber)
        ) {
            return {
                error: "Tooth number must be between 1 and 32.",
            } as const;
        }

        if (
            item.serviceId !== undefined &&
            item.serviceId !== null &&
            (typeof item.serviceId !== "string" ||
                !serviceMap.has(item.serviceId))
        ) {
            return {
                error: "Invalid treatment service.",
            } as const;
        }

        if (
            item.notes !== undefined &&
            item.notes !== null &&
            typeof item.notes !== "string"
        ) {
            return {
                error: "Treatment item notes must be strings.",
            } as const;
        }
    }

    const normalizedItems = items.map((item) => {
        const service = item.serviceId
            ? serviceMap.get(item.serviceId)
            : null;

        return {
            serviceId: service?.id ?? null,
            procedureName: service?.name ?? item.procedureName.trim(),
            toothNumber: item.toothNumber ?? null,
            surface: item.surface ?? null,
            visitNumber: item.visitNumber ?? 1,
            price: service?.basePrice ?? 0,
            notes: item.notes?.trim() || null,
            status: TreatmentPlanItemStatus.Planned,
        };
    });

    const totalCost = normalizedItems.reduce(
        (total, item) => total + Number(item.price),
        0
    );

    const depositAmount = Math.min(
        totalCost,
        normalizedItems.reduce((total, item) => {
            const service = item.serviceId
                ? serviceMap.get(item.serviceId)
                : undefined;

            return total + Number(service?.depositAmount ?? 0);
        }, 0)
    );

    return {
        normalizedItems,
        totalCost,
        depositAmount,
    } as const;
};

// GET /doctor/treatment-plans/services
router.get(
    "/treatment-plans/services",
    async (_req: Request, res: Response) => {
        try {
            if (!getDentistId(res)) {
                return res.status(403).json({
                    message: "Only dentists can access treatment services.",
                });
            }

            const services = await prisma.dentalService.findMany({
                where: { isActive: true },
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    category: true,
                    shortDescription: true,
                    durationMins: true,
                    basePrice: true,
                    depositAmount: true,
                },
                orderBy: [
                    { category: "asc" },
                    { name: "asc" },
                ],
            });

            return res.json({ services });
        } catch (error) {
            console.error("Treatment plan services error:", error);
            return res.status(500).json({
                message: "Failed to load treatment services.",
            });
        }
    }
);

// GET /doctor/treatment-plans/patients/:patientId
router.get(
    "/treatment-plans/patients/:patientId",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);

            if (!dentistId) {
                return res.status(403).json({
                    message: "Only dentists can access treatment plans.",
                });
            }

            const patientIdParam = req.params.patientId;
            const patientId = Array.isArray(patientIdParam)
                ? patientIdParam[0]
                : patientIdParam;

            if (!patientId) {
                return res.status(400).json({
                    message: "Patient ID is required.",
                });
            }

            const access = await getPatientAccess(dentistId, patientId);

            if (!access.allowed) {
                return res.status(403).json({
                    message: access.reason,
                });
            }

            const plans = await prisma.treatmentPlan.findMany({
                where: {
                    patientId,
                    dentistId,
                },
                include: planInclude,
                orderBy: { createdAt: "desc" },
            });

            await createAuditLog({
                req,
                action: `DOCTOR_TREATMENT_PLANS_VIEW:${patientId}`,
                userId: dentistId,
            });

            return res.json({
                patient: access.patient,
                plans,
            });
        } catch (error) {
            console.error("Treatment plans list error:", error);
            return res.status(500).json({
                message: "Failed to load treatment plans.",
            });
        }
    }
);

// GET /doctor/treatment-plans/:planId
router.get(
    "/treatment-plans/:planId",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);

            if (!dentistId) {
                return res.status(403).json({
                    message: "Only dentists can access treatment plans.",
                });
            }

            const planIdParam = req.params.planId;
            const planId = Array.isArray(planIdParam)
                ? planIdParam[0]
                : planIdParam;

            if (!planId) {
                return res.status(400).json({
                    message: "Treatment plan ID is required.",
                });
            }

            const plan = await prisma.treatmentPlan.findFirst({
                where: {
                    id: planId,
                    dentistId,
                },
                include: planInclude,
            });

            if (!plan) {
                return res.status(404).json({
                    message: "Treatment plan not found.",
                });
            }

            return res.json({ plan });
        } catch (error) {
            console.error("Treatment plan details error:", error);
            return res.status(500).json({
                message: "Failed to load treatment plan.",
            });
        }
    }
);

// POST /doctor/treatment-plans
router.post(
    "/treatment-plans",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);

            if (!dentistId) {
                return res.status(403).json({
                    message: "Only dentists can create treatment plans.",
                });
            }

            const {
                patientId,
                appointmentId,
                title,
                diagnosis,
                notes,
                items,
            } = req.body;

            if (
                typeof patientId !== "string" ||
                !patientId.trim() ||
                typeof title !== "string" ||
                !title.trim()
            ) {
                return res.status(400).json({
                    message: "Patient and treatment plan title are required.",
                });
            }

            if (
                !isOptionalString(diagnosis) ||
                !isOptionalString(notes) ||
                !isOptionalString(appointmentId)
            ) {
                return res.status(400).json({
                    message: "Invalid treatment plan details.",
                });
            }

            if (
                typeof appointmentId === "string" &&
                !appointmentId.trim()
            ) {
                return res.status(400).json({
                    message: "Invalid appointment ID.",
                });
            }

            if (!Array.isArray(items) || items.length === 0) {
                return res.status(400).json({
                    message: "At least one treatment procedure is required.",
                });
            }

            if (
                items.some(
                    (item: unknown) =>
                        !item ||
                        typeof item !== "object" ||
                        Array.isArray(item)
                )
            ) {
                return res.status(400).json({
                    message: "Invalid treatment procedure data.",
                });
            }

            const access = await getPatientAccess(dentistId, patientId);

            if (!access.allowed) {
                return res.status(403).json({
                    message: access.reason,
                });
            }

            const normalizedAppointmentId =
                typeof appointmentId === "string"
                    ? appointmentId.trim() || null
                    : null;

            if (normalizedAppointmentId) {
                const appointment = await prisma.appointment.findFirst({
                    where: {
                        id: normalizedAppointmentId,
                        patientId,
                        dentistId,
                    },
                    select: { id: true },
                });

                if (!appointment) {
                    return res.status(400).json({
                        message: "Invalid appointment for this patient.",
                    });
                }
            }

            const result = await normalizeTreatmentItems(items);

            if ("error" in result) {
                return res.status(400).json({
                    message: result.error,
                });
            }

            const plan = await prisma.treatmentPlan.create({
                data: {
                    patientId,
                    dentistId,
                    appointmentId: normalizedAppointmentId,
                    title: title.trim(),
                    diagnosis: diagnosis?.trim() || null,
                    notes: notes?.trim() || null,
                    totalCost: result.totalCost,
                    depositAmount: result.depositAmount,
                    status: TreatmentPlanStatus.Draft,
                    consentStatus: TreatmentConsentStatus.Pending,
                    items: {
                        create: result.normalizedItems,
                    },
                },
                include: planInclude,
            });

            await createAuditLog({
                req,
                action: `DOCTOR_TREATMENT_PLAN_CREATED:${plan.id}`,
                userId: dentistId,
            });

            return res.status(201).json({
                message: "Treatment plan created successfully.",
                plan,
            });
        } catch (error) {
            console.error("Treatment plan create error:", error);
            return res.status(500).json({
                message: "Failed to create treatment plan.",
            });
        }
    }
);

// PUT /doctor/treatment-plans/:planId
// Only Draft plans can be edited.
router.put(
    "/treatment-plans/:planId",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);

            if (!dentistId) {
                return res.status(403).json({
                    message: "Only dentists can update treatment plans.",
                });
            }

            const planIdParam = req.params.planId;
            const planId = Array.isArray(planIdParam)
                ? planIdParam[0]
                : planIdParam;

            if (!planId) {
                return res.status(400).json({
                    message: "Treatment plan ID is required.",
                });
            }

            const { title, diagnosis, notes, items } = req.body;

            if (
                !isOptionalString(diagnosis) ||
                !isOptionalString(notes)
            ) {
                return res.status(400).json({
                    message: "Diagnosis and notes must be valid text.",
                });
            }

            if (
                typeof title !== "string" ||
                !title.trim() ||
                !Array.isArray(items) ||
                items.length === 0
            ) {
                return res.status(400).json({
                    message: "A title and at least one procedure are required.",
                });
            }

            if (
                items.some(
                    (item: unknown) =>
                        !item ||
                        typeof item !== "object" ||
                        Array.isArray(item)
                )
            ) {
                return res.status(400).json({
                    message: "Invalid treatment procedure data.",
                });
            }

            const existingPlan = await prisma.treatmentPlan.findFirst({
                where: {
                    id: planId,
                    dentistId,
                },
                select: {
                    id: true,
                    status: true,
                },
            });

            if (!existingPlan) {
                return res.status(404).json({
                    message: "Treatment plan not found.",
                });
            }

            if (existingPlan.status !== TreatmentPlanStatus.Draft) {
                return res.status(409).json({
                    message: "Only draft treatment plans can be edited.",
                });
            }

            const existingItems = await prisma.treatmentPlanItem.findMany({
                where: { treatmentPlanId: planId },
                select: { id: true },
            });

            const linkedInstructions = await prisma.postOpInstruction.count({
                where: {
                    treatmentPlanItemId: {
                        in: existingItems.map((item) => item.id),
                    },
                },
            });

            if (linkedInstructions > 0) {
                return res.status(409).json({
                    message:
                        "This plan has post-op instructions attached. Its procedures cannot be replaced.",
                });
            }

            const result = await normalizeTreatmentItems(items);

            if ("error" in result) {
                return res.status(400).json({
                    message: result.error,
                });
            }

            const plan = await prisma.$transaction(async (tx) => {
                await tx.treatmentPlanItem.deleteMany({
                    where: { treatmentPlanId: planId },
                });

                return tx.treatmentPlan.update({
                    where: { id: planId },
                    data: {
                        title: title.trim(),
                        diagnosis: diagnosis?.trim() || null,
                        notes: notes?.trim() || null,
                        totalCost: result.totalCost,
                        depositAmount: result.depositAmount,
                        items: {
                            create: result.normalizedItems,
                        },
                    },
                    include: planInclude,
                });
            });

            await createAuditLog({
                req,
                action: `DOCTOR_TREATMENT_PLAN_UPDATED:${planId}`,
                userId: dentistId,
            });

            return res.json({
                message: "Treatment plan updated successfully.",
                plan,
            });
        } catch (error) {
            console.error("Treatment plan update error:", error);
            return res.status(500).json({
                message: "Failed to update treatment plan.",
            });
        }
    }
);

// DELETE /doctor/treatment-plans/:planId
// Only Draft plans without payments or linked post-op instructions can be deleted.
router.delete(
    "/treatment-plans/:planId",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);

            if (!dentistId) {
                return res.status(403).json({
                    message: "Only dentists can delete treatment plans.",
                });
            }

            const planIdParam = req.params.planId;
            const planId = Array.isArray(planIdParam)
                ? planIdParam[0]
                : planIdParam;

            if (!planId) {
                return res.status(400).json({
                    message: "Treatment plan ID is required.",
                });
            }

            const plan = await prisma.treatmentPlan.findFirst({
                where: {
                    id: planId,
                    dentistId,
                },
                select: {
                    id: true,
                    status: true,
                },
            });

            if (!plan) {
                return res.status(404).json({
                    message: "Treatment plan not found.",
                });
            }

            if (plan.status !== TreatmentPlanStatus.Draft) {
                return res.status(409).json({
                    message: "Only draft treatment plans can be deleted.",
                });
            }

            const paymentCount = await prisma.treatmentPlanPayment.count({
                where: { treatmentPlanId: planId },
            });

            if (paymentCount > 0) {
                return res.status(409).json({
                    message:
                        "This treatment plan has payment records and cannot be deleted.",
                });
            }

            const itemIds = await prisma.treatmentPlanItem.findMany({
                where: { treatmentPlanId: planId },
                select: { id: true },
            });

            const linkedInstructions = await prisma.postOpInstruction.count({
                where: {
                    treatmentPlanItemId: {
                        in: itemIds.map((item) => item.id),
                    },
                },
            });

            if (linkedInstructions > 0) {
                return res.status(409).json({
                    message:
                        "This treatment plan has linked post-op instructions and cannot be deleted.",
                });
            }

            await prisma.$transaction(async (tx) => {
                await tx.treatmentPlanItem.deleteMany({
                    where: { treatmentPlanId: planId },
                });

                await tx.treatmentPlan.delete({
                    where: { id: planId },
                });
            });

            await createAuditLog({
                req,
                action: `DOCTOR_TREATMENT_PLAN_DELETED:${planId}`,
                userId: dentistId,
            });

            return res.json({
                message: "Treatment plan deleted successfully.",
                planId,
            });
        } catch (error) {
            console.error("Treatment plan delete error:", error);
            return res.status(500).json({
                message: "Failed to delete treatment plan.",
            });
        }
    }
);

// PATCH /doctor/treatment-plans/:planId/send
router.patch(
    "/treatment-plans/:planId/send",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);

            if (!dentistId) {
                return res.status(403).json({
                    message: "Only dentists can send treatment plans.",
                });
            }

            const planIdParam = req.params.planId;
            const planId = Array.isArray(planIdParam)
                ? planIdParam[0]
                : planIdParam;

            if (!planId) {
                return res.status(400).json({
                    message: "Treatment plan ID is required.",
                });
            }

            const existingPlan = await prisma.treatmentPlan.findFirst({
                where: {
                    id: planId,
                    dentistId,
                },
                include: {
                    items: {
                        select: { id: true },
                    },
                },
            });

            if (!existingPlan) {
                return res.status(404).json({
                    message: "Treatment plan not found.",
                });
            }

            if (existingPlan.status !== TreatmentPlanStatus.Draft) {
                return res.status(409).json({
                    message: "Only draft treatment plans can be sent.",
                });
            }

            if (existingPlan.items.length === 0) {
                return res.status(400).json({
                    message: "Add at least one procedure before sending.",
                });
            }

            const plan = await prisma.treatmentPlan.update({
                where: { id: planId },
                data: {
                    status: TreatmentPlanStatus.PendingConsent,
                    consentStatus: TreatmentConsentStatus.Pending,
                },
                include: planInclude,
            });

            await createAuditLog({
                req,
                action: `DOCTOR_TREATMENT_PLAN_SENT:${planId}`,
                userId: dentistId,
            });

            return res.json({
                message: "Treatment plan sent to the patient portal.",
                plan,
            });
        } catch (error) {
            console.error("Treatment plan send error:", error);
            return res.status(500).json({
                message: "Failed to send treatment plan.",
            });
        }
    }
);

export default router;