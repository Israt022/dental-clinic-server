import { Router, Request, Response } from "express";
import multer from "multer";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import createAuditLog from "../services/audit";
import {
    uploadImageBufferToCloudinary,
    deleteCloudinaryAsset,
} from "../lib/cloudinary";

const router = Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024 }, // 8 MB per image
    fileFilter: (_req, file, cb) => {
        const allowed = ["image/jpeg", "image/png", "image/webp"];
        if (!allowed.includes(file.mimetype)) {
            cb(new Error("Only JPG, PNG, and WEBP images are allowed."));
            return;
        }
        cb(null, true);
    },
});

function getDentistId(res: Response): string | null {
    if (res.locals.userRole !== "Dentist") return null;
    return (res.locals.profile?.id as string | undefined) ?? null;
}

router.use(authenticate);

// ============================================================================
// GET /api/doctor/cases/stats
// Real DB aggregation for S1: Completed Procedures, Satisfaction Score, Return Visit Rate
// ============================================================================
router.get("/stats", async (_req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const completedAppointments = await prisma.appointment.findMany({
            where: {
                dentistId,
                status: "Completed",
            },
            select: {
                id: true,
                patientId: true,
                _count: {
                    select: { appointmentServices: true },
                },
            },
        });

        const completedAppointmentsCount = completedAppointments.length;
        const completedProcedures = completedAppointments.reduce(
            (sum: number, appt: { _count: { appointmentServices: number } }) =>
                sum + Math.max(appt._count.appointmentServices, 1),
            0,
        );

        const patientVisitCounts = new Map<string, number>();
        for (const appt of completedAppointments) {
            if (!appt.patientId) continue;
            patientVisitCounts.set(
                appt.patientId,
                (patientVisitCounts.get(appt.patientId) ?? 0) + 1,
            );
        }

        const totalDistinctPatients = patientVisitCounts.size;
        let returningPatients = 0;
        for (const count of patientVisitCounts.values()) {
            if (count >= 2) returningPatients += 1;
        }

        const returnVisitRate =
            totalDistinctPatients > 0
                ? Math.round((returningPatients / totalDistinctPatients) * 100)
                : 0;

        // No patient review/rating table exists in schema yet; return null so UI shows N/A honestly.
        const satisfactionScore: number | null = null;

        return res.status(200).json({
            success: true,
            data: {
                completedProcedures,
                completedAppointments: completedAppointmentsCount,
                totalDistinctPatients,
                returningPatients,
                returnVisitRate,
                satisfactionScore,
            },
        });
    } catch (error) {
        console.error("DOCTOR CASES STATS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load doctor performance KPIs.",
        });
    }
});

// ============================================================================
// GET /api/doctor/cases/services
// Active dental services for procedure linking
// ============================================================================
router.get("/services", async (_req: Request, res: Response) => {
    try {
        const services = await prisma.dentalService.findMany({
            where: { isActive: true },
            orderBy: { name: "asc" },
            select: {
                id: true,
                name: true,
                category: true,
            },
        });

        return res.status(200).json({
            success: true,
            data: services,
        });
    } catch (error) {
        console.error("DOCTOR CASES SERVICES ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load dental services.",
        });
    }
});

// ============================================================================
// GET /api/doctor/cases
// List authenticated dentist's submitted Before/After cases
// ============================================================================
router.get("/", async (_req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const cases = await prisma.beforeAfterCase.findMany({
            where: { dentistId },
            orderBy: { createdAt: "desc" },
            include: {
                service: {
                    select: { id: true, name: true, category: true },
                },
            },
        });

        return res.status(200).json({
            success: true,
            data: cases,
        });
    } catch (error) {
        console.error("DOCTOR CASES LIST ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load submitted cases.",
        });
    }
});

// ============================================================================
// POST /api/doctor/cases
// Submit standardized Before/After case to Admin CMS moderation queue
// ============================================================================
router.post(
    "/",
    upload.fields([
        { name: "beforeImage", maxCount: 1 },
        { name: "afterImage", maxCount: 1 },
    ]),
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const files = req.files as
                | Record<string, Express.Multer.File[]>
                | undefined;
            const beforeFile = files?.beforeImage?.[0];
            const afterFile = files?.afterImage?.[0];

            if (!beforeFile || !afterFile) {
                return res.status(400).json({
                    success: false,
                    message: "Both Before and After images are required.",
                });
            }

            const title =
                typeof req.body?.title === "string" ? req.body.title.trim() : "";
            const diagnosis =
                typeof req.body?.diagnosis === "string"
                    ? req.body.diagnosis.trim()
                    : "";
            const treatmentDuration =
                typeof req.body?.treatmentDuration === "string"
                    ? req.body.treatmentDuration.trim()
                    : "";
            const consentRefId =
                typeof req.body?.consentRefId === "string"
                    ? req.body.consentRefId.trim()
                    : "";
            const consentVerified =
                req.body?.consentVerified === "true" ||
                req.body?.consentVerified === true;
            const serviceId =
                typeof req.body?.serviceId === "string" &&
                req.body.serviceId.trim()
                    ? req.body.serviceId.trim()
                    : null;

            let procedureTags: string[] = [];
            if (typeof req.body?.procedureTags === "string") {
                procedureTags = req.body.procedureTags
                    .split(",")
                    .map((t: string) => t.trim())
                    .filter(Boolean);
            } else if (Array.isArray(req.body?.procedureTags)) {
                procedureTags = req.body.procedureTags
                    .map((t: unknown) => String(t).trim())
                    .filter(Boolean);
            }

            if (!title) {
                return res.status(400).json({
                    success: false,
                    message: "Case title is required.",
                });
            }

            if (!consentVerified || !consentRefId) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Signed patient consent reference ID and verification checkbox are required.",
                });
            }

            if (serviceId) {
                const svc = await prisma.dentalService.findUnique({
                    where: { id: serviceId },
                    select: { id: true },
                });
                if (!svc) {
                    return res.status(400).json({
                        success: false,
                        message: "Selected dental service was not found.",
                    });
                }
            }

            const [beforeUpload, afterUpload] = await Promise.all([
                uploadImageBufferToCloudinary({
                    buffer: beforeFile.buffer,
                    folder: "dental-clinic/cases",
                }),
                uploadImageBufferToCloudinary({
                    buffer: afterFile.buffer,
                    folder: "dental-clinic/cases",
                }),
            ]);

            const created = await prisma.beforeAfterCase.create({
                data: {
                    dentistId,
                    serviceId,
                    title,
                    diagnosis: diagnosis || null,
                    treatmentDuration: treatmentDuration || null,
                    beforeImageUrl: beforeUpload.secureUrl,
                    beforePublicId: beforeUpload.publicId,
                    afterImageUrl: afterUpload.secureUrl,
                    afterPublicId: afterUpload.publicId,
                    consentRefId,
                    consentVerified: true,
                    procedureTags,
                    status: "Pending",
                },
                include: {
                    service: {
                        select: { id: true, name: true, category: true },
                    },
                },
            });

            await createAuditLog({
                req,
                action: `DOCTOR_CASE_SUBMIT:${created.id}`,
                userId: dentistId,
            });

            return res.status(201).json({
                success: true,
                message: "Case submitted to Admin CMS moderation queue.",
                data: created,
            });
        } catch (error) {
            console.error("DOCTOR CASE SUBMIT ERROR:", error);
            return res.status(500).json({
                success: false,
                message:
                    error instanceof Error
                        ? error.message
                        : "Failed to submit clinical case.",
            });
        }
    },
);

// ============================================================================
// PATCH /api/doctor/cases/:id
// Edit own Pending or Rejected case (preserves existing images if not replaced)
// ============================================================================
router.patch(
    "/:id",
    upload.fields([
        { name: "beforeImage", maxCount: 1 },
        { name: "afterImage", maxCount: 1 },
    ]),
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const id = Array.isArray(req.params.id)
                ? req.params.id[0]
                : req.params.id;
            const existing = await prisma.beforeAfterCase.findUnique({
                where: { id },
            });

            if (!existing) {
                return res.status(404).json({
                    success: false,
                    message: "Clinical case not found.",
                });
            }

            if (existing.dentistId !== dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "You can only edit your own submitted cases.",
                });
            }

            if (existing.status === "Approved") {
                return res.status(400).json({
                    success: false,
                    message: "Approved cases cannot be edited.",
                });
            }

            const title =
                typeof req.body?.title === "string" ? req.body.title.trim() : "";
            const diagnosis =
                typeof req.body?.diagnosis === "string"
                    ? req.body.diagnosis.trim()
                    : "";
            const treatmentDuration =
                typeof req.body?.treatmentDuration === "string"
                    ? req.body.treatmentDuration.trim()
                    : "";
            const consentRefId =
                typeof req.body?.consentRefId === "string"
                    ? req.body.consentRefId.trim()
                    : "";
            const consentVerified =
                req.body?.consentVerified === "true" ||
                req.body?.consentVerified === true;
            const serviceId =
                typeof req.body?.serviceId === "string" &&
                req.body.serviceId.trim()
                    ? req.body.serviceId.trim()
                    : null;

            let procedureTags: string[] = [];
            if (typeof req.body?.procedureTags === "string") {
                procedureTags = req.body.procedureTags
                    .split(",")
                    .map((t: string) => t.trim())
                    .filter(Boolean);
            } else if (Array.isArray(req.body?.procedureTags)) {
                procedureTags = req.body.procedureTags
                    .map((t: unknown) => String(t).trim())
                    .filter(Boolean);
            }

            if (!title) {
                return res.status(400).json({
                    success: false,
                    message: "Case title is required.",
                });
            }

            if (!consentVerified || !consentRefId) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Signed patient consent reference ID and verification checkbox are required.",
                });
            }

            if (serviceId) {
                const svc = await prisma.dentalService.findUnique({
                    where: { id: serviceId },
                    select: { id: true },
                });
                if (!svc) {
                    return res.status(400).json({
                        success: false,
                        message: "Selected dental service was not found.",
                    });
                }
            }

            const files = req.files as
                | Record<string, Express.Multer.File[]>
                | undefined;
            const beforeFile = files?.beforeImage?.[0];
            const afterFile = files?.afterImage?.[0];

            const [beforeUpload, afterUpload] = await Promise.all([
                beforeFile
                    ? uploadImageBufferToCloudinary({
                          buffer: beforeFile.buffer,
                          folder: "dental-clinic/cases",
                      })
                    : Promise.resolve(null),
                afterFile
                    ? uploadImageBufferToCloudinary({
                          buffer: afterFile.buffer,
                          folder: "dental-clinic/cases",
                      })
                    : Promise.resolve(null),
            ]);

            const updated = await prisma.beforeAfterCase.update({
                where: { id: existing.id },
                data: {
                    serviceId,
                    title,
                    diagnosis: diagnosis || null,
                    treatmentDuration: treatmentDuration || null,
                    procedureTags,
                    consentRefId,
                    consentVerified: true,
                    beforeImageUrl:
                        beforeUpload?.secureUrl ?? existing.beforeImageUrl,
                    beforePublicId:
                        beforeUpload?.publicId ?? existing.beforePublicId,
                    afterImageUrl:
                        afterUpload?.secureUrl ?? existing.afterImageUrl,
                    afterPublicId:
                        afterUpload?.publicId ?? existing.afterPublicId,
                    status: "Pending",
                    moderationFeedback:
                        existing.status === "Rejected"
                            ? null
                            : existing.moderationFeedback,
                    reviewedAt:
                        existing.status === "Rejected"
                            ? null
                            : existing.reviewedAt,
                },
                include: {
                    service: {
                        select: { id: true, name: true, category: true },
                    },
                },
            });

            await Promise.all([
                beforeUpload && existing.beforePublicId
                    ? deleteCloudinaryAsset(existing.beforePublicId).catch(
                          () => {},
                      )
                    : Promise.resolve(),
                afterUpload && existing.afterPublicId
                    ? deleteCloudinaryAsset(existing.afterPublicId).catch(
                          () => {},
                      )
                    : Promise.resolve(),
            ]);

            await createAuditLog({
                req,
                action: `DOCTOR_CASE_UPDATE:${updated.id}`,
                userId: dentistId,
            });

            return res.status(200).json({
                success: true,
                message:
                    existing.status === "Rejected"
                        ? "Case updated and resubmitted to Admin CMS moderation queue."
                        : "Clinical case updated.",
                data: updated,
            });
        } catch (error) {
            console.error("DOCTOR CASE UPDATE ERROR:", error);
            return res.status(500).json({
                success: false,
                message:
                    error instanceof Error
                        ? error.message
                        : "Failed to update clinical case.",
            });
        }
    },
);

// ============================================================================
// DELETE /api/doctor/cases/:id
// Delete own Pending or Rejected case
// ============================================================================
router.delete("/:id", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;
        const existing = await prisma.beforeAfterCase.findUnique({
            where: { id },
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Clinical case not found.",
            });
        }

        if (existing.dentistId !== dentistId) {
            return res.status(403).json({
                success: false,
                message: "You can only delete your own submitted cases.",
            });
        }

        if (existing.status === "Approved") {
            return res.status(400).json({
                success: false,
                message: "Approved cases cannot be deleted by the doctor.",
            });
        }

        await prisma.beforeAfterCase.delete({ where: { id: existing.id } });

        await Promise.all([
            existing.beforePublicId
                ? deleteCloudinaryAsset(existing.beforePublicId).catch(() => {})
                : Promise.resolve(),
            existing.afterPublicId
                ? deleteCloudinaryAsset(existing.afterPublicId).catch(() => {})
                : Promise.resolve(),
        ]);

        await createAuditLog({
            req,
            action: `DOCTOR_CASE_DELETE:${existing.id}`,
            userId: dentistId,
        });

        return res.status(200).json({
            success: true,
            message: "Clinical case deleted.",
        });
    } catch (error) {
        console.error("DOCTOR CASE DELETE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete clinical case.",
        });
    }
});

export default router;
