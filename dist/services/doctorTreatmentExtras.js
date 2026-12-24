"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = require("crypto");
const express_1 = require("express");
const pdf_lib_1 = require("pdf-lib");
const client_1 = require("../generated/prisma/client");
const prisma_1 = __importDefault(require("../lib/prisma"));
const auth_1 = __importDefault(require("../middleware/auth"));
const audit_1 = __importDefault(require("../services/audit"));
const router = (0, express_1.Router)();
const getProfileId = (res) => res.locals.profile?.id ?? null;
const getRole = (res) => res.locals.userRole ?? null;
const getParam = (req, key) => {
    const value = req.params[key];
    return Array.isArray(value) ? value[0] : value ?? null;
};
const dentistOnly = (res) => getRole(res) === "Dentist" && Boolean(getProfileId(res));
const patientOnly = (res) => getRole(res) === "Patient" && Boolean(getProfileId(res));
const isOptionalString = (value) => value === undefined ||
    value === null ||
    typeof value === "string";
const prescriptionInclude = {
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
        },
    },
    items: {
        orderBy: { createdAt: "asc" },
    },
};
const postOpInclude = {
    patient: {
        select: {
            id: true,
            name: true,
        },
    },
    dentist: {
        select: {
            id: true,
            name: true,
            specialty: true,
        },
    },
    treatmentPlanItem: {
        select: {
            id: true,
            procedureName: true,
            toothNumber: true,
            visitNumber: true,
        },
    },
};
const normalizeItems = (items) => {
    if (!Array.isArray(items) || items.length === 0) {
        return null;
    }
    const normalized = [];
    for (const item of items) {
        if (!item ||
            typeof item !== "object" ||
            Array.isArray(item) ||
            typeof item.medicineName !== "string" ||
            !item.medicineName.trim() ||
            typeof item.dosage !== "string" ||
            !item.dosage.trim() ||
            typeof item.frequency !== "string" ||
            !item.frequency.trim() ||
            typeof item.duration !== "string" ||
            !item.duration.trim()) {
            return null;
        }
        if (item.medicineId !== undefined &&
            item.medicineId !== null &&
            typeof item.medicineId !== "string") {
            return null;
        }
        if (!isOptionalString(item.strength) ||
            !isOptionalString(item.quantity) ||
            !isOptionalString(item.instructions)) {
            return null;
        }
        normalized.push({
            medicineId: typeof item.medicineId === "string" && item.medicineId.trim()
                ? item.medicineId.trim()
                : null,
            medicineName: item.medicineName.trim(),
            strength: typeof item.strength === "string"
                ? item.strength.trim() || null
                : null,
            dosage: item.dosage.trim(),
            frequency: item.frequency.trim(),
            duration: item.duration.trim(),
            quantity: typeof item.quantity === "string"
                ? item.quantity.trim() || null
                : null,
            instructions: typeof item.instructions === "string"
                ? item.instructions.trim() || null
                : null,
        });
    }
    return normalized;
};
const verifyDentistPatient = async (dentistId, patientId) => {
    const patient = await prisma_1.default.user.findFirst({
        where: {
            id: patientId,
            role: "Patient",
            isActive: true,
        },
        select: { id: true, name: true },
    });
    if (!patient)
        return null;
    const appointment = await prisma_1.default.appointment.findFirst({
        where: { patientId, dentistId },
        select: { id: true },
    });
    return appointment ? patient : null;
};
const validatePrescriptionMedicineIds = async (items) => {
    const medicineIds = [
        ...new Set(items
            .map((item) => item.medicineId)
            .filter((id) => Boolean(id))),
    ];
    if (!medicineIds.length)
        return true;
    const count = await prisma_1.default.dentalMedicine.count({
        where: {
            id: { in: medicineIds },
            isActive: true,
        },
    });
    return count === medicineIds.length;
};
// ---------------------------------------------------------------------
// PATIENT TREATMENT PLANS + CONSENT
// ---------------------------------------------------------------------
router.get("/patient/treatment-plans", auth_1.default, async (_req, res) => {
    try {
        if (!patientOnly(res)) {
            return res.status(403).json({
                message: "Only patients can access this resource.",
            });
        }
        const patientId = getProfileId(res);
        const plans = await prisma_1.default.treatmentPlan.findMany({
            where: {
                patientId,
                status: { not: client_1.TreatmentPlanStatus.Draft },
            },
            include: {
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
                    },
                },
                items: {
                    include: {
                        service: {
                            select: {
                                id: true,
                                name: true,
                                category: true,
                            },
                        },
                    },
                    orderBy: [
                        { visitNumber: "asc" },
                        { createdAt: "asc" },
                    ],
                },
                payments: {
                    select: {
                        id: true,
                        amount: true,
                        currency: true,
                        status: true,
                        verifiedAt: true,
                        createdAt: true,
                    },
                    orderBy: { createdAt: "desc" },
                },
            },
            orderBy: { createdAt: "desc" },
        });
        return res.json({ plans });
    }
    catch (error) {
        console.error("Patient treatment plans error:", error);
        return res.status(500).json({
            message: "Failed to load treatment plans.",
        });
    }
});
router.patch("/patient/treatment-plans/:planId/consent", auth_1.default, async (req, res) => {
    try {
        if (!patientOnly(res)) {
            return res.status(403).json({
                message: "Only patients can submit consent.",
            });
        }
        const patientId = getProfileId(res);
        const planId = getParam(req, "planId");
        const action = req.body?.action;
        if (!planId ||
            typeof action !== "string" ||
            !["accept", "decline"].includes(action)) {
            return res.status(400).json({
                message: "A valid plan ID and consent action are required.",
            });
        }
        const plan = await prisma_1.default.treatmentPlan.findFirst({
            where: {
                id: planId,
                patientId,
            },
            include: {
                payments: {
                    where: { status: client_1.PaymentStatus.Paid },
                    select: { id: true },
                },
            },
        });
        if (!plan) {
            return res.status(404).json({
                message: "Treatment plan not found.",
            });
        }
        if (plan.status !== client_1.TreatmentPlanStatus.PendingConsent ||
            plan.consentStatus !== client_1.TreatmentConsentStatus.Pending) {
            return res.status(409).json({
                message: "This treatment plan is no longer awaiting consent.",
            });
        }
        if (action === "decline") {
            const updated = await prisma_1.default.treatmentPlan.update({
                where: { id: planId },
                data: {
                    consentStatus: client_1.TreatmentConsentStatus.Declined,
                    status: client_1.TreatmentPlanStatus.Cancelled,
                },
            });
            return res.json({
                message: "Treatment plan declined.",
                plan: updated,
            });
        }
        const depositPaid = Number(plan.depositAmount) <= 0 ||
            plan.payments.length > 0;
        const updated = await prisma_1.default.treatmentPlan.update({
            where: { id: planId },
            data: {
                consentStatus: client_1.TreatmentConsentStatus.Accepted,
                consentedAt: new Date(),
                status: depositPaid
                    ? client_1.TreatmentPlanStatus.Active
                    : client_1.TreatmentPlanStatus.PendingConsent,
            },
        });
        return res.json({
            message: depositPaid
                ? "Treatment plan accepted."
                : "Treatment plan accepted. Please complete the required deposit.",
            plan: updated,
            depositRequired: !depositPaid,
        });
    }
    catch (error) {
        console.error("Treatment plan consent error:", error);
        return res.status(500).json({
            message: "Failed to submit treatment plan consent.",
        });
    }
});
// ---------------------------------------------------------------------
// DENTAL MEDICINE FORMULARY
// ---------------------------------------------------------------------
router.get("/doctor/prescriptions/medicines", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can access the formulary.",
            });
        }
        const q = typeof req.query.q === "string"
            ? req.query.q.trim()
            : "";
        const category = typeof req.query.category === "string"
            ? req.query.category.trim()
            : "";
        const medicines = await prisma_1.default.dentalMedicine.findMany({
            where: {
                isActive: true,
                ...(category ? { category } : {}),
                ...(q
                    ? {
                        OR: [
                            {
                                name: {
                                    contains: q,
                                    mode: "insensitive",
                                },
                            },
                            {
                                genericName: {
                                    contains: q,
                                    mode: "insensitive",
                                },
                            },
                            {
                                category: {
                                    contains: q,
                                    mode: "insensitive",
                                },
                            },
                        ],
                    }
                    : {}),
            },
            orderBy: [
                { category: "asc" },
                { name: "asc" },
            ],
            take: 50,
        });
        return res.json({ medicines });
    }
    catch (error) {
        console.error("Medicine formulary error:", error);
        return res.status(500).json({
            message: "Failed to load medicines.",
        });
    }
});
router.post("/doctor/prescriptions/medicines", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can add formulary medicines.",
            });
        }
        const { name, genericName, category, strength, dosageForm, defaultDosage, defaultFrequency, defaultDuration, instructions, } = req.body;
        if (typeof name !== "string" ||
            !name.trim() ||
            typeof category !== "string" ||
            !category.trim()) {
            return res.status(400).json({
                message: "Medicine name and category are required.",
            });
        }
        const optionalFields = [
            genericName,
            strength,
            dosageForm,
            defaultDosage,
            defaultFrequency,
            defaultDuration,
            instructions,
        ];
        if (!optionalFields.every(isOptionalString)) {
            return res.status(400).json({
                message: "Optional medicine fields must be valid text.",
            });
        }
        const medicine = await prisma_1.default.dentalMedicine.create({
            data: {
                name: name.trim(),
                genericName: typeof genericName === "string"
                    ? genericName.trim() || null
                    : null,
                category: category.trim(),
                strength: typeof strength === "string"
                    ? strength.trim() || null
                    : null,
                dosageForm: typeof dosageForm === "string"
                    ? dosageForm.trim() || null
                    : null,
                defaultDosage: typeof defaultDosage === "string"
                    ? defaultDosage.trim() || null
                    : null,
                defaultFrequency: typeof defaultFrequency === "string"
                    ? defaultFrequency.trim() || null
                    : null,
                defaultDuration: typeof defaultDuration === "string"
                    ? defaultDuration.trim() || null
                    : null,
                instructions: typeof instructions === "string"
                    ? instructions.trim() || null
                    : null,
            },
        });
        await (0, audit_1.default)({
            req,
            userId: getProfileId(res),
            action: `DOCTOR_MEDICINE_CREATED:${medicine.id}`,
        });
        return res.status(201).json({
            message: "Medicine added to formulary.",
            medicine,
        });
    }
    catch (error) {
        console.error("Medicine create error:", error);
        return res.status(500).json({
            message: "Failed to add medicine.",
        });
    }
});
// ---------------------------------------------------------------------
// PRESCRIPTION CRUD
// ---------------------------------------------------------------------
router.get("/doctor/prescriptions/patients/:patientId", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can access prescriptions.",
            });
        }
        const dentistId = getProfileId(res);
        const patientId = getParam(req, "patientId");
        if (!patientId) {
            return res.status(400).json({
                message: "Patient ID is required.",
            });
        }
        const patient = await verifyDentistPatient(dentistId, patientId);
        if (!patient) {
            return res.status(403).json({
                message: "You are not authorized to access this patient.",
            });
        }
        const prescriptions = await prisma_1.default.prescription.findMany({
            where: {
                patientId,
                dentistId,
            },
            include: prescriptionInclude,
            orderBy: { createdAt: "desc" },
        });
        return res.json({ patient, prescriptions });
    }
    catch (error) {
        console.error("Prescription list error:", error);
        return res.status(500).json({
            message: "Failed to load prescriptions.",
        });
    }
});
router.post("/doctor/prescriptions", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can create prescriptions.",
            });
        }
        const dentistId = getProfileId(res);
        const { patientId, appointmentId, title, diagnosis, notes, items, } = req.body;
        if (typeof patientId !== "string" ||
            !patientId.trim()) {
            return res.status(400).json({
                message: "Patient ID is required.",
            });
        }
        if (![
            appointmentId,
            title,
            diagnosis,
            notes,
        ].every(isOptionalString)) {
            return res.status(400).json({
                message: "Invalid prescription details.",
            });
        }
        const normalizedAppointmentId = typeof appointmentId === "string"
            ? appointmentId.trim() || null
            : null;
        const normalizedItems = normalizeItems(items);
        if (!normalizedItems) {
            return res.status(400).json({
                message: "Add valid prescription medicines and dosage details.",
            });
        }
        const patient = await verifyDentistPatient(dentistId, patientId);
        if (!patient) {
            return res.status(403).json({
                message: "You are not authorized to prescribe for this patient.",
            });
        }
        if (normalizedAppointmentId) {
            const appointment = await prisma_1.default.appointment.findFirst({
                where: {
                    id: normalizedAppointmentId,
                    patientId,
                    dentistId,
                },
                select: { id: true },
            });
            if (!appointment) {
                return res.status(400).json({
                    message: "Invalid appointment.",
                });
            }
        }
        const validMedicineIds = await validatePrescriptionMedicineIds(normalizedItems);
        if (!validMedicineIds) {
            return res.status(400).json({
                message: "One or more selected medicines are unavailable.",
            });
        }
        const dentist = await prisma_1.default.user.findUnique({
            where: { id: dentistId },
            select: {
                name: true,
                licenseNo: true,
            },
        });
        if (!dentist) {
            return res.status(404).json({
                message: "Dentist profile not found.",
            });
        }
        const prescription = await prisma_1.default.prescription.create({
            data: {
                patientId,
                dentistId,
                appointmentId: normalizedAppointmentId,
                title: title?.trim() || null,
                diagnosis: diagnosis?.trim() || null,
                notes: notes?.trim() || null,
                dentistName: dentist.name,
                dentistLicenseNo: dentist.licenseNo,
                status: client_1.PrescriptionStatus.Draft,
                items: {
                    create: normalizedItems,
                },
            },
            include: prescriptionInclude,
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_PRESCRIPTION_CREATED:${prescription.id}`,
        });
        return res.status(201).json({
            message: "Prescription draft created.",
            prescription,
        });
    }
    catch (error) {
        console.error("Prescription create error:", error);
        return res.status(500).json({
            message: "Failed to create prescription.",
        });
    }
});
router.put("/doctor/prescriptions/:prescriptionId", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can update prescriptions.",
            });
        }
        const dentistId = getProfileId(res);
        const prescriptionId = getParam(req, "prescriptionId");
        if (!prescriptionId) {
            return res.status(400).json({
                message: "Prescription ID is required.",
            });
        }
        const { title, diagnosis, notes } = req.body;
        if (!isOptionalString(title) ||
            !isOptionalString(diagnosis) ||
            !isOptionalString(notes)) {
            return res.status(400).json({
                message: "Invalid prescription details.",
            });
        }
        const existing = await prisma_1.default.prescription.findFirst({
            where: {
                id: prescriptionId,
                dentistId,
                status: client_1.PrescriptionStatus.Draft,
            },
            select: {
                id: true,
                patientId: true,
            },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Draft prescription not found.",
            });
        }
        const normalizedItems = normalizeItems(req.body.items);
        if (!normalizedItems) {
            return res.status(400).json({
                message: "Add valid prescription medicines and dosage details.",
            });
        }
        const validMedicineIds = await validatePrescriptionMedicineIds(normalizedItems);
        if (!validMedicineIds) {
            return res.status(400).json({
                message: "One or more selected medicines are unavailable.",
            });
        }
        const prescription = await prisma_1.default.$transaction(async (tx) => {
            await tx.prescriptionItem.deleteMany({
                where: { prescriptionId },
            });
            return tx.prescription.update({
                where: { id: prescriptionId },
                data: {
                    title: title?.trim() || null,
                    diagnosis: diagnosis?.trim() || null,
                    notes: notes?.trim() || null,
                    items: {
                        create: normalizedItems,
                    },
                },
                include: prescriptionInclude,
            });
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_PRESCRIPTION_UPDATED:${prescriptionId}`,
        });
        return res.json({
            message: "Prescription draft updated.",
            prescription,
        });
    }
    catch (error) {
        console.error("Prescription update error:", error);
        return res.status(500).json({
            message: "Failed to update prescription.",
        });
    }
});
// DELETE /doctor/prescriptions/:prescriptionId
// Only Draft prescriptions can be deleted.
router.delete("/doctor/prescriptions/:prescriptionId", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can delete prescriptions.",
            });
        }
        const dentistId = getProfileId(res);
        const prescriptionId = getParam(req, "prescriptionId");
        if (!prescriptionId) {
            return res.status(400).json({
                message: "Prescription ID is required.",
            });
        }
        const existing = await prisma_1.default.prescription.findFirst({
            where: {
                id: prescriptionId,
                dentistId,
            },
            select: {
                id: true,
                status: true,
            },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Prescription not found.",
            });
        }
        if (existing.status !== client_1.PrescriptionStatus.Draft) {
            return res.status(409).json({
                message: "Only draft prescriptions can be deleted. Issued prescriptions are retained as clinical records.",
            });
        }
        await prisma_1.default.$transaction(async (tx) => {
            await tx.prescriptionItem.deleteMany({
                where: { prescriptionId },
            });
            await tx.prescription.delete({
                where: { id: prescriptionId },
            });
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_PRESCRIPTION_DELETED:${prescriptionId}`,
        });
        return res.json({
            message: "Prescription draft deleted successfully.",
            prescriptionId,
        });
    }
    catch (error) {
        console.error("Prescription delete error:", error);
        return res.status(500).json({
            message: "Failed to delete prescription.",
        });
    }
});
// ---------------------------------------------------------------------
// PRESCRIPTION PDF GENERATION
// ---------------------------------------------------------------------
const createPrescriptionPdf = async (prescription) => {
    const pdf = await pdf_lib_1.PDFDocument.create();
    const regular = await pdf.embedFont(pdf_lib_1.StandardFonts.Helvetica);
    const bold = await pdf.embedFont(pdf_lib_1.StandardFonts.HelveticaBold);
    let page = pdf.addPage([595.28, 841.89]);
    let y = 790;
    const addLine = (text, isBold = false, size = 11) => {
        const font = isBold ? bold : regular;
        const lines = [];
        let current = "";
        for (const word of String(text ?? "").split(/\s+/)) {
            const next = current ? `${current} ${word}` : word;
            if (font.widthOfTextAtSize(next, size) > 490) {
                if (current)
                    lines.push(current);
                current = word;
            }
            else {
                current = next;
            }
        }
        if (current)
            lines.push(current);
        for (const line of lines) {
            if (y < 65) {
                page = pdf.addPage([595.28, 841.89]);
                y = 790;
            }
            page.drawText(line, {
                x: 52,
                y,
                size,
                font,
                color: (0, pdf_lib_1.rgb)(0.12, 0.18, 0.25),
            });
            y -= size + 7;
        }
    };
    addLine("SERENE DENTAL CARE", true, 19);
    addLine("DIGITAL PRESCRIPTION", true, 13);
    y -= 12;
    addLine(`Patient: ${prescription.patient.name}`, true);
    addLine(`Dentist: ${prescription.dentistName}`, true);
    if (prescription.dentist.specialty) {
        addLine(`Specialty: ${prescription.dentist.specialty}`);
    }
    if (prescription.dentistLicenseNo) {
        addLine(`License No: ${prescription.dentistLicenseNo}`);
    }
    addLine(`Date: ${new Date(prescription.issuedAt ?? prescription.createdAt).toLocaleDateString("en-GB")}`);
    if (prescription.title) {
        addLine(`Title: ${prescription.title}`);
    }
    y -= 12;
    addLine("Diagnosis", true);
    addLine(prescription.diagnosis || "Not specified");
    y -= 12;
    addLine("MEDICATION", true);
    prescription.items.forEach((item, index) => {
        y -= 5;
        addLine(`${index + 1}. ${item.medicineName} ${item.strength ?? ""}`, true);
        addLine(`Dosage: ${item.dosage}`);
        addLine(`Frequency: ${item.frequency}`);
        addLine(`Duration: ${item.duration}`);
        if (item.quantity)
            addLine(`Quantity: ${item.quantity}`);
        if (item.instructions) {
            addLine(`Instructions: ${item.instructions}`);
        }
    });
    if (prescription.notes) {
        y -= 12;
        addLine("Additional Notes", true);
        addLine(prescription.notes);
    }
    y -= 24;
    addLine("Digitally issued by:", true);
    addLine(prescription.dentistName, true);
    if (prescription.dentistLicenseNo) {
        addLine(`Professional License: ${prescription.dentistLicenseNo}`);
    }
    addLine("This document was issued through Serene Dental Care.");
    return Buffer.from(await pdf.save());
};
router.patch("/doctor/prescriptions/:prescriptionId/issue", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can issue prescriptions.",
            });
        }
        const dentistId = getProfileId(res);
        const prescriptionId = getParam(req, "prescriptionId");
        if (!prescriptionId) {
            return res.status(400).json({
                message: "Prescription ID is required.",
            });
        }
        const existing = await prisma_1.default.prescription.findFirst({
            where: {
                id: prescriptionId,
                dentistId,
                status: client_1.PrescriptionStatus.Draft,
            },
            include: {
                items: true,
            },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Draft prescription not found.",
            });
        }
        if (!existing.items.length) {
            return res.status(400).json({
                message: "Add at least one medicine before issuing.",
            });
        }
        const issued = await prisma_1.default.prescription.update({
            where: { id: prescriptionId },
            data: {
                status: client_1.PrescriptionStatus.Issued,
                issuedAt: new Date(),
                pdfStorageKey: null,
            },
            include: prescriptionInclude,
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_PRESCRIPTION_ISSUED:${prescriptionId}`,
        });
        return res.json({
            message: "Prescription issued successfully.",
            prescription: issued,
            pdfUrl: `/api/doctor/prescriptions/${prescriptionId}/pdf`,
        });
    }
    catch (error) {
        console.error("Prescription issue error:", error);
        return res.status(500).json({
            message: "Failed to issue prescription.",
        });
    }
});
router.get("/doctor/prescriptions/:prescriptionId/pdf", auth_1.default, async (req, res) => {
    try {
        const prescriptionId = getParam(req, "prescriptionId");
        if (!prescriptionId) {
            return res.status(400).json({
                message: "Prescription ID is required.",
            });
        }
        const role = getRole(res);
        const profileId = getProfileId(res);
        const prescription = await prisma_1.default.prescription.findFirst({
            where: {
                id: prescriptionId,
                status: client_1.PrescriptionStatus.Issued,
                ...(role === "Dentist"
                    ? { dentistId: profileId }
                    : role === "Patient"
                        ? { patientId: profileId }
                        : { id: "__not_allowed__" }),
            },
            include: prescriptionInclude,
        });
        if (!prescription) {
            return res.status(404).json({
                message: "Issued prescription not found.",
            });
        }
        const pdfBytes = await createPrescriptionPdf(prescription);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="prescription-${prescription.id}.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        return res.send(pdfBytes);
    }
    catch (error) {
        console.error("Prescription PDF error:", error);
        return res.status(500).json({
            message: "Failed to generate prescription PDF.",
        });
    }
});
router.get("/patient/prescriptions", auth_1.default, async (_req, res) => {
    try {
        if (!patientOnly(res)) {
            return res.status(403).json({
                message: "Only patients can access their prescriptions.",
            });
        }
        const prescriptions = await prisma_1.default.prescription.findMany({
            where: {
                patientId: getProfileId(res),
                status: client_1.PrescriptionStatus.Issued,
            },
            include: prescriptionInclude,
            orderBy: { issuedAt: "desc" },
        });
        return res.json({ prescriptions });
    }
    catch (error) {
        console.error("Patient prescriptions error:", error);
        return res.status(500).json({
            message: "Failed to load prescriptions.",
        });
    }
});
// ---------------------------------------------------------------------
// POST-OP TEMPLATES AND INSTRUCTIONS
// ---------------------------------------------------------------------
router.get("/doctor/post-op/templates", auth_1.default, async (_req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can access post-op templates.",
            });
        }
        const templates = await prisma_1.default.postOpTemplate.findMany({
            where: { isActive: true },
            orderBy: [
                { category: "asc" },
                { title: "asc" },
            ],
        });
        return res.json({ templates });
    }
    catch (error) {
        console.error("Post-op templates error:", error);
        return res.status(500).json({
            message: "Failed to load post-op templates.",
        });
    }
});
router.post("/doctor/post-op/templates", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can create templates.",
            });
        }
        const { title, procedure, content, category } = req.body;
        if (typeof title !== "string" ||
            !title.trim() ||
            typeof procedure !== "string" ||
            !procedure.trim() ||
            typeof content !== "string" ||
            !content.trim()) {
            return res.status(400).json({
                message: "Title, procedure and content are required.",
            });
        }
        if (!isOptionalString(category)) {
            return res.status(400).json({
                message: "Template category must be valid text.",
            });
        }
        const template = await prisma_1.default.postOpTemplate.create({
            data: {
                title: title.trim(),
                procedure: procedure.trim(),
                content: content.trim(),
                category: typeof category === "string"
                    ? category.trim() || null
                    : null,
            },
        });
        await (0, audit_1.default)({
            req,
            userId: getProfileId(res),
            action: `DOCTOR_POST_OP_TEMPLATE_CREATED:${template.id}`,
        });
        return res.status(201).json({
            message: "Post-op template created.",
            template,
        });
    }
    catch (error) {
        console.error("Post-op template create error:", error);
        return res.status(500).json({
            message: "Failed to create post-op template.",
        });
    }
});
router.post("/doctor/treatment-plans/:planId/post-op", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can create post-op instructions.",
            });
        }
        const dentistId = getProfileId(res);
        const planId = getParam(req, "planId");
        const { treatmentPlanItemId, templateId, title, procedure, content, } = req.body;
        if (!planId) {
            return res.status(400).json({
                message: "Treatment plan ID is required.",
            });
        }
        if (!isOptionalString(templateId) ||
            !isOptionalString(treatmentPlanItemId)) {
            return res.status(400).json({
                message: "Invalid post-op instruction references.",
            });
        }
        const plan = await prisma_1.default.treatmentPlan.findFirst({
            where: {
                id: planId,
                dentistId,
            },
            select: {
                id: true,
                patientId: true,
            },
        });
        if (!plan) {
            return res.status(404).json({
                message: "Treatment plan not found.",
            });
        }
        if (typeof treatmentPlanItemId !== "string" ||
            !treatmentPlanItemId.trim()) {
            return res.status(400).json({
                message: "A treatment plan procedure is required.",
            });
        }
        const item = await prisma_1.default.treatmentPlanItem.findFirst({
            where: {
                id: treatmentPlanItemId,
                treatmentPlanId: planId,
            },
            select: { id: true },
        });
        if (!item) {
            return res.status(400).json({
                message: "Invalid treatment plan item.",
            });
        }
        let finalTitle = title;
        let finalProcedure = procedure;
        let finalContent = content;
        const normalizedTemplateId = typeof templateId === "string"
            ? templateId.trim()
            : "";
        if (normalizedTemplateId) {
            const template = await prisma_1.default.postOpTemplate.findFirst({
                where: {
                    id: normalizedTemplateId,
                    isActive: true,
                },
            });
            if (!template) {
                return res.status(404).json({
                    message: "Post-op template not found.",
                });
            }
            finalTitle = template.title;
            finalProcedure = template.procedure;
            finalContent = template.content;
        }
        if (typeof finalTitle !== "string" ||
            !finalTitle.trim() ||
            typeof finalProcedure !== "string" ||
            !finalProcedure.trim() ||
            typeof finalContent !== "string" ||
            !finalContent.trim()) {
            return res.status(400).json({
                message: "Post-op title, procedure and content are required.",
            });
        }
        const instruction = await prisma_1.default.postOpInstruction.create({
            data: {
                patientId: plan.patientId,
                dentistId,
                treatmentPlanItemId: item.id,
                title: finalTitle.trim(),
                procedure: finalProcedure.trim(),
                content: finalContent.trim(),
                status: client_1.PostOpInstructionStatus.Draft,
            },
            include: postOpInclude,
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_POST_OP_CREATED:${instruction.id}`,
        });
        return res.status(201).json({
            message: "Post-op instruction draft created.",
            instruction,
        });
    }
    catch (error) {
        console.error("Post-op instruction create error:", error);
        return res.status(500).json({
            message: "Failed to create post-op instruction.",
        });
    }
});
router.patch("/doctor/post-op/:instructionId/publish", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can publish instructions.",
            });
        }
        const dentistId = getProfileId(res);
        const instructionId = getParam(req, "instructionId");
        if (!instructionId) {
            return res.status(400).json({
                message: "Instruction ID is required.",
            });
        }
        const existing = await prisma_1.default.postOpInstruction.findFirst({
            where: {
                id: instructionId,
                dentistId,
                status: client_1.PostOpInstructionStatus.Draft,
            },
            select: { id: true },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Draft instruction not found.",
            });
        }
        const instruction = await prisma_1.default.postOpInstruction.update({
            where: { id: instructionId },
            data: {
                status: client_1.PostOpInstructionStatus.Published,
                publishedAt: new Date(),
            },
            include: postOpInclude,
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_POST_OP_PUBLISHED:${instructionId}`,
        });
        return res.json({
            message: "Post-op instructions published to patient portal.",
            instruction,
        });
    }
    catch (error) {
        console.error("Post-op publish error:", error);
        return res.status(500).json({
            message: "Failed to publish instructions.",
        });
    }
});
router.get("/patient/post-op-instructions", auth_1.default, async (_req, res) => {
    try {
        if (!patientOnly(res)) {
            return res.status(403).json({
                message: "Only patients can access post-op instructions.",
            });
        }
        const instructions = await prisma_1.default.postOpInstruction.findMany({
            where: {
                patientId: getProfileId(res),
                status: client_1.PostOpInstructionStatus.Published,
            },
            include: postOpInclude,
            orderBy: { publishedAt: "desc" },
        });
        return res.json({ instructions });
    }
    catch (error) {
        console.error("Patient post-op instructions error:", error);
        return res.status(500).json({
            message: "Failed to load post-op instructions.",
        });
    }
});
// GET /api/doctor/post-op/patients/:patientId
router.get("/doctor/post-op/patients/:patientId", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can access post-op instructions.",
            });
        }
        const dentistId = getProfileId(res);
        const patientId = getParam(req, "patientId");
        if (!patientId) {
            return res.status(400).json({
                message: "Patient ID is required.",
            });
        }
        const patient = await verifyDentistPatient(dentistId, patientId);
        if (!patient) {
            return res.status(403).json({
                message: "You are not authorized to access this patient.",
            });
        }
        const instructions = await prisma_1.default.postOpInstruction.findMany({
            where: {
                patientId,
                dentistId,
            },
            include: postOpInclude,
            orderBy: { createdAt: "desc" },
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_POST_OP_VIEW:${patientId}`,
        });
        return res.json({
            patient,
            instructions,
        });
    }
    catch (error) {
        console.error("Dentist post-op list error:", error);
        return res.status(500).json({
            message: "Failed to load post-op instructions.",
        });
    }
});
// PUT /api/doctor/post-op/:instructionId
// Only Draft instructions can be edited.
router.put("/doctor/post-op/:instructionId", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can update post-op instructions.",
            });
        }
        const dentistId = getProfileId(res);
        const instructionId = getParam(req, "instructionId");
        if (!instructionId) {
            return res.status(400).json({
                message: "Instruction ID is required.",
            });
        }
        const existing = await prisma_1.default.postOpInstruction.findFirst({
            where: {
                id: instructionId,
                dentistId,
                status: client_1.PostOpInstructionStatus.Draft,
            },
            select: { id: true },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Draft instruction not found.",
            });
        }
        const { title, procedure, content } = req.body;
        if (typeof title !== "string" ||
            !title.trim() ||
            typeof procedure !== "string" ||
            !procedure.trim() ||
            typeof content !== "string" ||
            !content.trim()) {
            return res.status(400).json({
                message: "Title, procedure and content are required.",
            });
        }
        const instruction = await prisma_1.default.postOpInstruction.update({
            where: { id: instructionId },
            data: {
                title: title.trim(),
                procedure: procedure.trim(),
                content: content.trim(),
            },
            include: postOpInclude,
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_POST_OP_UPDATED:${instructionId}`,
        });
        return res.json({
            message: "Post-op instruction draft updated.",
            instruction,
        });
    }
    catch (error) {
        console.error("Post-op update error:", error);
        return res.status(500).json({
            message: "Failed to update post-op instruction.",
        });
    }
});
// DELETE /api/doctor/post-op/:instructionId
// Only Draft instructions can be permanently deleted.
// Published instructions should be archived instead.
router.delete("/doctor/post-op/:instructionId", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can delete post-op instructions.",
            });
        }
        const dentistId = getProfileId(res);
        const instructionId = getParam(req, "instructionId");
        if (!instructionId) {
            return res.status(400).json({
                message: "Instruction ID is required.",
            });
        }
        const existing = await prisma_1.default.postOpInstruction.findFirst({
            where: {
                id: instructionId,
                dentistId,
            },
            select: {
                id: true,
                status: true,
            },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Post-op instruction not found.",
            });
        }
        if (existing.status !== client_1.PostOpInstructionStatus.Draft) {
            return res.status(409).json({
                message: "Only draft instructions can be deleted. Published instructions must be archived.",
            });
        }
        await prisma_1.default.postOpInstruction.delete({
            where: { id: instructionId },
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_POST_OP_DELETED:${instructionId}`,
        });
        return res.json({
            message: "Post-op instruction deleted successfully.",
            instructionId,
        });
    }
    catch (error) {
        console.error("Post-op delete error:", error);
        return res.status(500).json({
            message: "Failed to delete post-op instruction.",
        });
    }
});
// PATCH /api/doctor/post-op/:instructionId/archive
router.patch("/doctor/post-op/:instructionId/archive", auth_1.default, async (req, res) => {
    try {
        if (!dentistOnly(res)) {
            return res.status(403).json({
                message: "Only dentists can archive instructions.",
            });
        }
        const dentistId = getProfileId(res);
        const instructionId = getParam(req, "instructionId");
        if (!instructionId) {
            return res.status(400).json({
                message: "Instruction ID is required.",
            });
        }
        const existing = await prisma_1.default.postOpInstruction.findFirst({
            where: {
                id: instructionId,
                dentistId,
                status: {
                    in: [
                        client_1.PostOpInstructionStatus.Draft,
                        client_1.PostOpInstructionStatus.Published,
                    ],
                },
            },
            select: { id: true },
        });
        if (!existing) {
            return res.status(404).json({
                message: "Active post-op instruction not found.",
            });
        }
        const instruction = await prisma_1.default.postOpInstruction.update({
            where: { id: instructionId },
            data: {
                status: client_1.PostOpInstructionStatus.Archived,
            },
            include: postOpInclude,
        });
        await (0, audit_1.default)({
            req,
            userId: dentistId,
            action: `DOCTOR_POST_OP_ARCHIVED:${instructionId}`,
        });
        return res.json({
            message: "Post-op instruction archived.",
            instruction,
        });
    }
    catch (error) {
        console.error("Post-op archive error:", error);
        return res.status(500).json({
            message: "Failed to archive post-op instruction.",
        });
    }
});
// ---------------------------------------------------------------------
// TREATMENT PLAN DEPOSIT - SEPARATE SSLCommerz FLOW
// Existing appointment payment routes are not modified.
// ---------------------------------------------------------------------
const sslBaseUrl = process.env.SSLCOMMERZ_IS_LIVE === "true"
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";
const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
const backendUrl = process.env.BACKEND_URL || "http://localhost:5000";
const getCallbackValue = (req, key) => {
    const bodyValue = req.body?.[key];
    const queryValue = req.query?.[key];
    const value = bodyValue ?? queryValue;
    return typeof value === "string" ? value : null;
};
const redirectPayment = (res, status, planId) => {
    const url = new URL("/patient/dashboard", frontendUrl);
    url.searchParams.set("treatmentPayment", status);
    if (planId) {
        url.searchParams.set("planId", planId);
    }
    return res.redirect(url.toString());
};
router.post("/patient/treatment-plans/:planId/deposit/init", auth_1.default, async (req, res) => {
    try {
        if (!patientOnly(res)) {
            return res.status(403).json({
                message: "Only patients can initiate treatment plan deposits.",
            });
        }
        const patientId = getProfileId(res);
        const planId = getParam(req, "planId");
        if (!planId) {
            return res.status(400).json({
                message: "Treatment plan ID is required.",
            });
        }
        const plan = await prisma_1.default.treatmentPlan.findFirst({
            where: {
                id: planId,
                patientId,
            },
            include: {
                patient: {
                    select: {
                        name: true,
                        email: true,
                        phone: true,
                        address: true,
                    },
                },
                payments: {
                    where: {
                        status: client_1.PaymentStatus.Paid,
                    },
                    select: { id: true },
                },
            },
        });
        if (!plan) {
            return res.status(404).json({
                message: "Treatment plan not found.",
            });
        }
        if (plan.consentStatus !== client_1.TreatmentConsentStatus.Accepted ||
            plan.status === client_1.TreatmentPlanStatus.Cancelled) {
            return res.status(409).json({
                message: "Patient must accept the treatment plan before deposit payment.",
            });
        }
        if (plan.payments.length) {
            return res.status(409).json({
                message: "Treatment plan deposit has already been paid.",
            });
        }
        const amount = Number(plan.depositAmount);
        if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({
                message: "No deposit is required for this treatment plan.",
            });
        }
        const storeId = process.env.SSLCOMMERZ_STORE_ID;
        const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD;
        if (!storeId || !storePassword) {
            return res.status(500).json({
                message: "Payment gateway is not configured.",
            });
        }
        const tranId = `TP-${(0, crypto_1.randomUUID)()}`;
        const payment = await prisma_1.default.treatmentPlanPayment.create({
            data: {
                treatmentPlanId: planId,
                tranId,
                amount,
                currency: "BDT",
                status: client_1.PaymentStatus.Pending,
            },
        });
        const params = new URLSearchParams({
            store_id: storeId,
            store_passwd: storePassword,
            total_amount: amount.toFixed(2),
            currency: "BDT",
            tran_id: tranId,
            success_url: `${backendUrl}/api/doctor/treatment-plans/payment/success`,
            fail_url: `${backendUrl}/api/doctor/treatment-plans/payment/fail`,
            cancel_url: `${backendUrl}/api/doctor/treatment-plans/payment/cancel`,
            ipn_url: `${backendUrl}/api/doctor/treatment-plans/payment/ipn`,
            shipping_method: "NO",
            product_name: `Treatment Plan ${plan.id}`,
            product_category: "Dental Treatment",
            product_profile: "general",
            cus_name: plan.patient.name,
            cus_email: plan.patient.email || "customer@example.com",
            cus_add1: plan.patient.address || "Bangladesh",
            cus_city: "Dhaka",
            cus_country: "Bangladesh",
            cus_phone: plan.patient.phone || "01700000000",
            value_a: plan.id,
            value_b: payment.id,
        });
        const gatewayResponse = await fetch(`${sslBaseUrl}/gwprocess/v4/api.php`, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: params,
        });
        const gatewayData = await gatewayResponse.json();
        if (!gatewayResponse.ok ||
            gatewayData.status !== "SUCCESS" ||
            !gatewayData.GatewayPageURL) {
            await prisma_1.default.treatmentPlanPayment.update({
                where: { id: payment.id },
                data: {
                    status: client_1.PaymentStatus.Failed,
                    rawPayload: gatewayData,
                },
            });
            return res.status(502).json({
                message: gatewayData.failedreason ||
                    "Could not initialize payment gateway.",
            });
        }
        await prisma_1.default.treatmentPlanPayment.update({
            where: { id: payment.id },
            data: {
                sessionKey: gatewayData.sessionkey || null,
                rawPayload: gatewayData,
            },
        });
        return res.json({
            message: "Payment session created.",
            paymentId: payment.id,
            gatewayUrl: gatewayData.GatewayPageURL,
        });
    }
    catch (error) {
        console.error("Treatment plan payment init error:", error);
        return res.status(500).json({
            message: "Failed to initialize treatment plan payment.",
        });
    }
});
const processTreatmentPaymentSuccess = async (req) => {
    const tranId = getCallbackValue(req, "tran_id");
    const valId = getCallbackValue(req, "val_id");
    if (!tranId || !valId) {
        throw new Error("Missing transaction validation details.");
    }
    const payment = await prisma_1.default.treatmentPlanPayment.findUnique({
        where: { tranId },
        include: {
            treatmentPlan: true,
        },
    });
    if (!payment) {
        throw new Error("Treatment plan payment not found.");
    }
    if (payment.status === client_1.PaymentStatus.Paid) {
        return payment.treatmentPlanId;
    }
    const storeId = process.env.SSLCOMMERZ_STORE_ID;
    const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD;
    if (!storeId || !storePassword) {
        throw new Error("Payment gateway is not configured.");
    }
    const validationUrl = new URL(`${sslBaseUrl}/validator/api/validationserverAPI.php`);
    validationUrl.searchParams.set("val_id", valId);
    validationUrl.searchParams.set("store_id", storeId);
    validationUrl.searchParams.set("store_passwd", storePassword);
    validationUrl.searchParams.set("format", "json");
    const validationResponse = await fetch(validationUrl.toString());
    const validation = await validationResponse.json();
    const valid = validationResponse.ok &&
        ["VALID", "VALIDATED"].includes(validation.status || "") &&
        validation.tran_id === payment.tranId &&
        validation.val_id === valId &&
        validation.currency === payment.currency &&
        Number.isFinite(Number(validation.amount)) &&
        Math.abs(Number(validation.amount) - Number(payment.amount)) < 0.01 &&
        validation.value_a === payment.treatmentPlanId &&
        validation.value_b === payment.id;
    if (!valid) {
        throw new Error("Payment validation failed.");
    }
    await prisma_1.default.$transaction(async (tx) => {
        const latest = await tx.treatmentPlanPayment.findUnique({
            where: { id: payment.id },
        });
        if (!latest || latest.status === client_1.PaymentStatus.Paid) {
            return;
        }
        await tx.treatmentPlanPayment.update({
            where: { id: payment.id },
            data: {
                status: client_1.PaymentStatus.Paid,
                valId: validation.val_id || valId,
                bankTranId: validation.bank_tran_id || null,
                verifiedAt: new Date(),
                rawPayload: validation,
            },
        });
        if (payment.treatmentPlan.consentStatus ===
            client_1.TreatmentConsentStatus.Accepted) {
            await tx.treatmentPlan.update({
                where: { id: payment.treatmentPlanId },
                data: {
                    status: client_1.TreatmentPlanStatus.Active,
                },
            });
        }
    });
    return payment.treatmentPlanId;
};
router.all("/doctor/treatment-plans/payment/success", async (req, res) => {
    try {
        const planId = await processTreatmentPaymentSuccess(req);
        return redirectPayment(res, "success", planId);
    }
    catch (error) {
        console.error("Treatment plan payment success error:", error);
        return redirectPayment(res, "failed");
    }
});
router.all("/doctor/treatment-plans/payment/ipn", async (req, res) => {
    try {
        await processTreatmentPaymentSuccess(req);
        return res.status(200).send("OK");
    }
    catch (error) {
        console.error("Treatment plan payment IPN error:", error);
        return res.status(400).send("INVALID");
    }
});
// Fail/cancel callbacks are not trusted to change payment state.
// A transaction is marked Failed only when the server knows gateway
// initialization itself failed or after a verified gateway response.
const getTreatmentPaymentPlanId = async (req) => {
    const tranId = getCallbackValue(req, "tran_id");
    if (!tranId)
        return null;
    const payment = await prisma_1.default.treatmentPlanPayment.findUnique({
        where: { tranId },
        select: {
            treatmentPlanId: true,
        },
    });
    return payment?.treatmentPlanId ?? null;
};
router.all("/doctor/treatment-plans/payment/fail", async (req, res) => {
    try {
        const planId = await getTreatmentPaymentPlanId(req);
        return redirectPayment(res, "failed", planId || undefined);
    }
    catch (error) {
        console.error("Treatment plan payment fail error:", error);
        return redirectPayment(res, "failed");
    }
});
router.all("/doctor/treatment-plans/payment/cancel", async (req, res) => {
    try {
        const planId = await getTreatmentPaymentPlanId(req);
        return redirectPayment(res, "cancelled", planId || undefined);
    }
    catch (error) {
        console.error("Treatment plan payment cancel error:", error);
        return redirectPayment(res, "cancelled");
    }
});
exports.default = router;
