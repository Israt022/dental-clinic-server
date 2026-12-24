import crypto from "node:crypto";
import path from "node:path";
import { Request, Response, Router } from "express";
import multer from "multer";
import prisma from "../lib/prisma";
import supabaseAdmin from "../lib/supabaseAdmin";
import authenticate from "../middleware/auth";
import createAuditLog from "../services/audit";
import type {
    DentalRecordType,
    ToothConditionStatus,
    ToothSurface,
} from "../generated/prisma/client";

const router = Router();

const PRIVATE_BUCKET = "medical-files";
const MAX_DIAGNOSTIC_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf",
]);

const diagnosticUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_DIAGNOSTIC_BYTES },
});

const VALID_CONDITIONS = new Set<ToothConditionStatus>([
    "Healthy",
    "Caries",
    "Filling",
    "Crown",
    "RootCanal",
    "Missing",
    "Implant",
    "AttentionNeeded",
]);

const VALID_SURFACES = new Set<ToothSurface>([
    "Mesial",
    "Distal",
    "Occlusal",
    "Buccal",
    "Lingual",
]);

const VALID_RECORD_TYPES = new Set<DentalRecordType>([
    "XRay",
    "CBCT",
    "ClinicalReport",
]);

router.use(authenticate);

function getDentistId(res: Response): string | null {
    if (res.locals.userRole !== "Dentist") return null;
    return res.locals.profile?.id ?? null;
}

function getParam(req: Request, key: string): string {
    const val = req.params[key];
    return Array.isArray(val) ? val[0] : val;
}

async function ensurePrivateBucket() {
    const { data: buckets } = await supabaseAdmin.storage.listBuckets();
    const exists = buckets?.some((b) => b.name === PRIVATE_BUCKET);
    if (!exists) {
        await supabaseAdmin.storage.createBucket(PRIVATE_BUCKET, {
            public: false,
            fileSizeLimit: MAX_DIAGNOSTIC_BYTES,
        });
    }
}

async function verifyDentistPatientAccess(
    dentistId: string,
    patientId: string,
) {
    const patient = await prisma.user.findFirst({
        where: { id: patientId, role: "Patient" },
        include: { medicalIntake: true },
    });

    if (!patient) {
        return { allowed: false as const, reason: "Patient not found." };
    }

    const hasAppointment = await prisma.appointment.findFirst({
        where: {
            patientId,
            dentistId,
        },
        select: { id: true },
    });

    if (!hasAppointment) {
        return {
            allowed: false as const,
            reason: "You are not authorized to access this patient's clinical chart.",
        };
    }

    return { allowed: true as const, patient };
}


router.get("/patients", async (req, res) => {
    try {
        const dentistId = getDentistId(res);

        if (!dentistId) {
            return res.status(403).json({
                message: "Dentist access required.",
            });
        }

        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(10, Math.max(1, Number(req.query.limit) || 10));
        const search = String(req.query.search || "").trim();

        const where = {
            role: "Patient" as const,

            // Only patients who have at least one appointment.
            // Includes every appointment status.
            patientAppointments: {
                some: {},
            },

            ...(search
                ? {
                    OR: [
                        { name: { contains: search, mode: "insensitive" as const } },
                        { email: { contains: search, mode: "insensitive" as const } },
                        { phone: { contains: search, mode: "insensitive" as const } },
                    ],
                }
                : {}),
        };

        const [patients, totalPatients] = await prisma.$transaction([
            prisma.user.findMany({
                where,
                skip: (page - 1) * limit,
                take: limit,
                orderBy: { createdAt: "desc" },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    phone: true,
                    patientAppointments: {
                        orderBy: { appointmentDate: "desc" },
                        take: 1,
                        select: {
                            appointmentDate: true,
                            status: true,
                        },
                    },
                },
            }),

            prisma.user.count({ where }),
        ]);

        return res.json({
            patients: patients.map((patient) => ({
                id: patient.id,
                name: patient.name,
                email: patient.email,
                phone: patient.phone,
                lastVisit:
                    patient.patientAppointments[0]?.appointmentDate ?? null,
                latestAppointmentStatus:
                    patient.patientAppointments[0]?.status ?? "No appointment",
            })),
            pagination: {
                page,
                totalPages: Math.ceil(totalPatients / limit),
                totalPatients,
            },
        });
    } catch (error) {
        console.error("Get appointment patients error:", error);

        return res.status(500).json({
            message: "Failed to load patients.",
        });
    }
});

// ============================================================================
// GET /api/doctor/clinical/patients/:patientId
// ============================================================================
router.get(
    "/patients/:patientId",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const patientId = getParam(req, "patientId");
            const access = await verifyDentistPatientAccess(
                dentistId,
                patientId,
            );
            if (!access.allowed) {
                return res.status(403).json({
                    success: false,
                    message: access.reason,
                });
            }

            const [
                toothConditions,
                toothHistory,
                clinicalNotes,
                diagnosticFiles,
                appointments,
            ] = await Promise.all([
                prisma.toothCondition.findMany({
                    where: { patientId },
                    orderBy: { toothNumber: "asc" },
                    include: {
                        dentist: { select: { id: true, name: true } },
                    },
                }),
                prisma.toothConditionHistory.findMany({
                    where: {
                        toothCondition: { patientId },
                    },
                    orderBy: { recordedAt: "desc" },
                    take: 50,
                    include: {
                        toothCondition: { select: { toothNumber: true } },
                        dentist: { select: { id: true, name: true } },
                    },
                }),
                prisma.clinicalNote.findMany({
                    where: { patientId },
                    orderBy: { createdAt: "desc" },
                    include: {
                        dentist: { select: { id: true, name: true } },
                        appointment: {
                            select: { id: true, appointmentDate: true },
                        },
                    },
                }),
                prisma.dentalRecord.findMany({
                    where: { patientId },
                    orderBy: { createdAt: "desc" },
                    include: {
                        uploadedBy: { select: { id: true, name: true } },
                    },
                }),
                prisma.appointment.findMany({
                    where: { patientId },
                    orderBy: { appointmentDate: "desc" },
                    include: {
                        dentist: { select: { id: true, name: true } },
                        branch: { select: { id: true, name: true } },
                        appointmentServices: {
                            select: { serviceName: true },
                        },
                    },
                }),
            ]);

            const conditionMap = new Map(
                toothConditions.map((t) => [t.toothNumber, t]),
            );

            const teeth = Array.from({ length: 32 }, (_, idx) => {
                const toothNumber = idx + 1;
                const existing = conditionMap.get(toothNumber);
                return {
                    toothNumber,
                    condition: existing?.condition ?? "Healthy",
                    surface: null,
                    notes: existing?.notes ?? null,
                    materialUsed: existing?.materialUsed ?? null,
                    treatmentDate: existing?.treatmentDate ?? null,
                    updatedBy: existing?.dentist?.name ?? null,
                };
            });

            await createAuditLog({
                req,
                action: `DOCTOR_CLINICAL_CHART_VIEW:${patientId}`,
                userId: dentistId,
            });

            const { patient } = access;
            return res.status(200).json({
                success: true,
                data: {
                    patient: {
                        id: patient.id,
                        name: patient.name,
                        email: patient.email,
                        phone: patient.phone,
                        dateOfBirth: patient.dateOfBirth,
                        gender: patient.gender,
                        bloodGroup: patient.bloodGroup,
                        medicalIntake: patient.medicalIntake,
                    },
                    teeth,
                    toothHistory: toothHistory.map((h) => ({
                        id: h.id,
                        toothNumber: h.toothCondition.toothNumber,
                        previousCondition: h.previousCondition,
                        condition: h.condition,
                        surface: h.surface,
                        notes: h.notes,
                        materialUsed: h.materialUsed,
                        recordedAt: h.recordedAt,
                        dentistName: h.dentist.name,
                    })),
                    clinicalNotes,
                    diagnosticFiles,
                    appointments,
                },
            });
        } catch (error) {
            console.error("DOCTOR CLINICAL FETCH ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to load patient clinical chart.",
            });
        }
    },
);

// ============================================================================
// PUT /api/doctor/clinical/patients/:patientId/odontogram
// ============================================================================
router.put(
    "/patients/:patientId/odontogram",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const patientId = getParam(req, "patientId");
            const access = await verifyDentistPatientAccess(
                dentistId,
                patientId,
            );
            if (!access.allowed) {
                return res.status(403).json({
                    success: false,
                    message: access.reason,
                });
            }

            const { toothNumber, condition, surface, notes, materialUsed } =
                req.body;

            if (
                !Number.isInteger(toothNumber) ||
                toothNumber < 1 ||
                toothNumber > 32
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Tooth number must be an integer between 1 and 32.",
                });
            }

            if (!VALID_CONDITIONS.has(condition)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid tooth condition.",
                });
            }

            if (
                surface !== undefined &&
                surface !== null &&
                !VALID_SURFACES.has(surface)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid tooth surface.",
                });
            }

            const updated = await prisma.$transaction(async (tx) => {
                const existing = await tx.toothCondition.findUnique({
                    where: {
                        patientId_toothNumber: { patientId, toothNumber },
                    },
                });

                const saved = await tx.toothCondition.upsert({
                    where: {
                        patientId_toothNumber: { patientId, toothNumber },
                    },
                    create: {
                        patientId,
                        dentistId,
                        toothNumber,
                        condition,
                        surface: surface ?? null,
                        notes:
                            typeof notes === "string" && notes.trim()
                                ? notes.trim()
                                : null,
                        materialUsed:
                            typeof materialUsed === "string" &&
                                materialUsed.trim()
                                ? materialUsed.trim()
                                : null,
                        treatmentDate: new Date(),
                    },
                    update: {
                        dentistId,
                        condition,
                        surface: surface ?? null,
                        notes:
                            typeof notes === "string" && notes.trim()
                                ? notes.trim()
                                : null,
                        materialUsed:
                            typeof materialUsed === "string" &&
                                materialUsed.trim()
                                ? materialUsed.trim()
                                : null,
                        treatmentDate: new Date(),
                    },
                });

                await tx.toothConditionHistory.create({
                    data: {
                        toothConditionId: saved.id,
                        dentistId,
                        previousCondition: existing?.condition ?? null,
                        condition,
                        surface: surface ?? null,
                        notes:
                            typeof notes === "string" && notes.trim()
                                ? notes.trim()
                                : null,
                        materialUsed:
                            typeof materialUsed === "string" &&
                                materialUsed.trim()
                                ? materialUsed.trim()
                                : null,
                        treatmentDate: new Date(),
                    },
                });

                return saved;
            });

            await createAuditLog({
                req,
                action: `DOCTOR_ODONTOGRAM_UPDATE:${patientId}:T${toothNumber}:${condition}`,
                userId: dentistId,
            });

            return res.status(200).json({
                success: true,
                message: `Tooth #${toothNumber} updated to ${condition}.`,
                data: updated,
            });
        } catch (error) {
            console.error("ODONTOGRAM UPDATE ERROR:", error);

            return res.status(500).json({
                success: false,
                message:
                    error instanceof Error
                        ? error.message
                        : "Failed to save tooth condition.",
            });
        }
    },
);

// ============================================================================
// POST /api/doctor/clinical/patients/:patientId/notes
// ============================================================================
router.post(
    "/patients/:patientId/notes",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const patientId = getParam(req, "patientId");
            const access = await verifyDentistPatientAccess(
                dentistId,
                patientId,
            );
            if (!access.allowed) {
                return res.status(403).json({
                    success: false,
                    message: access.reason,
                });
            }

            const {
                appointmentId,
                subjective,
                objective,
                assessment,
                plan,
            } = req.body;

            if (
                typeof subjective !== "string" ||
                !subjective.trim() ||
                typeof objective !== "string" ||
                !objective.trim() ||
                typeof assessment !== "string" ||
                !assessment.trim() ||
                typeof plan !== "string" ||
                !plan.trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "All four SOAP fields (Subjective, Objective, Assessment, Procedure/Plan) are required.",
                });
            }

            const created = await prisma.clinicalNote.create({
                data: {
                    patientId,
                    dentistId,
                    appointmentId:
                        typeof appointmentId === "string" &&
                            appointmentId.trim()
                            ? appointmentId.trim()
                            : null,
                    subjective: subjective.trim(),
                    objective: objective.trim(),
                    assessment: assessment.trim(),
                    plan: plan.trim(),
                },
                include: {
                    dentist: { select: { id: true, name: true } },
                    appointment: {
                        select: { id: true, appointmentDate: true },
                    },
                },
            });

            await createAuditLog({
                req,
                action: `DOCTOR_SOAP_NOTE_CREATE:${patientId}:${created.id}`,
                userId: dentistId,
            });

            return res.status(201).json({
                success: true,
                message: "SOAP clinical note saved.",
                data: created,
            });
        } catch (error) {
            console.error("SOAP NOTE CREATE ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to save SOAP clinical note.",
            });
        }
    },
);

// ============================================================================
// PATCH /api/doctor/clinical/notes/:noteId
// ============================================================================
router.patch("/notes/:noteId", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const noteId = getParam(req, "noteId");
        const existing = await prisma.clinicalNote.findUnique({
            where: { id: noteId },
        });

        if (!existing || existing.dentistId !== dentistId) {
            return res.status(404).json({
                success: false,
                message: "Clinical note not found.",
            });
        }

        const { subjective, objective, assessment, plan } = req.body;

        const updated = await prisma.clinicalNote.update({
            where: { id: existing.id },
            data: {
                subjective:
                    typeof subjective === "string" && subjective.trim()
                        ? subjective.trim()
                        : existing.subjective,
                objective:
                    typeof objective === "string" && objective.trim()
                        ? objective.trim()
                        : existing.objective,
                assessment:
                    typeof assessment === "string" && assessment.trim()
                        ? assessment.trim()
                        : existing.assessment,
                plan:
                    typeof plan === "string" && plan.trim()
                        ? plan.trim()
                        : existing.plan,
            },
            include: {
                dentist: { select: { id: true, name: true } },
                appointment: { select: { id: true, appointmentDate: true } },
            },
        });

        await createAuditLog({
            req,
            action: `DOCTOR_SOAP_NOTE_UPDATE:${existing.patientId}:${updated.id}`,
            userId: dentistId,
        });

        return res.status(200).json({
            success: true,
            message: "SOAP clinical note updated.",
            data: updated,
        });
    } catch (error) {
        console.error("SOAP NOTE UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update clinical note.",
        });
    }
});

// ============================================================================
// POST /api/doctor/clinical/patients/:patientId/files
// ============================================================================
router.post(
    "/patients/:patientId/files",
    diagnosticUpload.single("file"),
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const patientId = getParam(req, "patientId");
            const access = await verifyDentistPatientAccess(
                dentistId,
                patientId,
            );
            if (!access.allowed) {
                return res.status(403).json({
                    success: false,
                    message: access.reason,
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Diagnostic file is required.",
                });
            }

            if (!ALLOWED_MIME_TYPES.has(req.file.mimetype)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid file type. Allowed: JPEG, PNG, WebP, or PDF.",
                });
            }

            const recordType = (req.body?.recordType ?? "XRay") as DentalRecordType;
            if (!VALID_RECORD_TYPES.has(recordType)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid diagnostic record type.",
                });
            }

            const title =
                typeof req.body?.title === "string" && req.body.title.trim()
                    ? req.body.title.trim()
                    : req.file.originalname;

            await ensurePrivateBucket();

            const ext = path.extname(req.file.originalname) || ".bin";
            const storagePath = `${patientId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}${ext}`;

            const { error: uploadError } = await supabaseAdmin.storage
                .from(PRIVATE_BUCKET)
                .upload(storagePath, req.file.buffer, {
                    contentType: req.file.mimetype,
                    upsert: false,
                });

            if (uploadError) {
                throw new Error(
                    uploadError.message || "Failed to upload to private storage.",
                );
            }

            const record = await prisma.dentalRecord.create({
                data: {
                    patientId,
                    uploadedById: dentistId,
                    appointmentId:
                        typeof req.body?.appointmentId === "string" &&
                            req.body.appointmentId.trim()
                            ? req.body.appointmentId.trim()
                            : null,
                    recordType,
                    title,
                    description:
                        typeof req.body?.notes === "string" &&
                            req.body.notes.trim()
                            ? req.body.notes.trim()
                            : null,
                    storageKey: storagePath,
                    originalFileName: req.file.originalname,
                    mimeType: req.file.mimetype,
                    fileSizeBytes: req.file.size,
                },
                include: {
                    uploadedBy: { select: { id: true, name: true } },
                },
            });

            await createAuditLog({
                req,
                action: `DOCTOR_DIAGNOSTIC_UPLOAD:${patientId}:${record.id}`,
                userId: dentistId,
            });

            return res.status(201).json({
                success: true,
                message: "Diagnostic file uploaded to private storage.",
                data: record,
            });
        } catch (error) {
            console.error("DIAGNOSTIC UPLOAD ERROR:", error);
            return res.status(500).json({
                success: false,
                message:
                    error instanceof Error
                        ? error.message
                        : "Failed to upload diagnostic file.",
            });
        }
    },
);

// ============================================================================
// GET /api/doctor/clinical/files/:recordId/signed-url
// ============================================================================
router.get(
    "/files/:recordId/signed-url",
    async (req: Request, res: Response) => {
        try {
            const dentistId = getDentistId(res);
            if (!dentistId) {
                return res.status(403).json({
                    success: false,
                    message: "Dentist access required.",
                });
            }

            const recordId = getParam(req, "recordId");
            const record = await prisma.dentalRecord.findUnique({
                where: { id: recordId },
            });

            if (!record) {
                return res.status(404).json({
                    success: false,
                    message: "Diagnostic record not found.",
                });
            }

            const access = await verifyDentistPatientAccess(
                dentistId,
                record.patientId,
            );
            if (!access.allowed) {
                return res.status(403).json({
                    success: false,
                    message: access.reason,
                });
            }

            const { data, error } = await supabaseAdmin.storage
                .from(PRIVATE_BUCKET)
                .createSignedUrl(record.storageKey, 300);

            if (error || !data?.signedUrl) {
                throw new Error(
                    error?.message || "Failed to generate signed URL.",
                );
            }

            await createAuditLog({
                req,
                action: `DOCTOR_DIAGNOSTIC_VIEW:${record.patientId}:${record.id}`,
                userId: dentistId,
            });

            return res.status(200).json({
                success: true,
                data: {
                    signedUrl: data.signedUrl,
                    expiresInSeconds: 300,
                },
            });
        } catch (error) {
            console.error("SIGNED URL ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to generate secure file URL.",
            });
        }
    },
);

// ============================================================================
// DELETE /api/doctor/clinical/files/:recordId
// ============================================================================
router.delete("/files/:recordId", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const recordId = getParam(req, "recordId");
        const record = await prisma.dentalRecord.findUnique({
            where: { id: recordId },
        });

        if (!record) {
            return res.status(404).json({
                success: false,
                message: "Diagnostic record not found.",
            });
        }

        const access = await verifyDentistPatientAccess(
            dentistId,
            record.patientId,
        );
        if (!access.allowed) {
            return res.status(403).json({
                success: false,
                message: access.reason,
            });
        }

        await supabaseAdmin.storage
            .from(PRIVATE_BUCKET)
            .remove([record.storageKey]);

        await prisma.dentalRecord.delete({ where: { id: record.id } });

        await createAuditLog({
            req,
            action: `DOCTOR_DIAGNOSTIC_DELETE:${record.patientId}:${record.id}`,
            userId: dentistId,
        });

        return res.status(200).json({
            success: true,
            message: "Diagnostic record deleted.",
        });
    } catch (error) {
        console.error("DIAGNOSTIC DELETE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete diagnostic record.",
        });
    }
});

export default router;
