import { Router, Request, Response } from "express";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import createAuditLog from "../services/audit";

const router = Router();

router.use(authenticate);
router.use((_req, res, next) => {
    const role = res.locals.userRole as string | undefined;
    if (role !== "ClinicAdmin" && role !== "Receptionist") {
        return res.status(403).json({
            success: false,
            message: "ClinicAdmin or Receptionist access required.",
        });
    }
    return next();
});

// ============================================================================
// GET /api/admin/billing/patients
// S1: Searchable Patient CRM Directory with medical alerts & no-show flags
// ============================================================================
router.get("/patients", async (req: Request, res: Response) => {
    try {
        const search =
            typeof req.query.search === "string" ? req.query.search.trim() : "";

        const patients = await prisma.user.findMany({
            where: {
                role: "Patient",
                ...(search
                    ? {
                          OR: [
                              { name: { contains: search, mode: "insensitive" } },
                              { email: { contains: search, mode: "insensitive" } },
                              { phone: { contains: search, mode: "insensitive" } },
                          ],
                      }
                    : {}),
            },
            orderBy: { createdAt: "desc" },
            take: 50,
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                dateOfBirth: true,
                gender: true,
                bloodGroup: true,
                medicalIntake: {
                    select: {
                        drugAllergies: true,
                        hasBloodPressure: true,
                        hasDiabetes: true,
                        bloodThinners: true,
                        dentalAnxietyLevel: true,
                    },
                },
                patientAppointments: {
                    select: {
                        id: true,
                        status: true,
                        totalAmount: true,
                        paymentTransactions: {
                            where: { status: "Paid" },
                            select: { amount: true },
                        },
                    },
                },
            },
        });

        const formatted = patients.map((p) => {
            const totalVisits = p.patientAppointments.length;
            const noShowCount = p.patientAppointments.filter(
                (a) => String(a.status) === "NoShow" || String(a.status) === "No_Show",
            ).length;
            const outstandingBalance = p.patientAppointments.reduce((sum, a) => {
                const total = Number(a.totalAmount);
                const paid = a.paymentTransactions.reduce(
                    (s, tx) => s + Number(tx.amount),
                    0,
                );
                return sum + Math.max(0, total - paid);
            }, 0);

            return {
                id: p.id,
                name: p.name,
                email: p.email,
                phone: p.phone,
                dateOfBirth: p.dateOfBirth,
                gender: p.gender,
                bloodGroup: p.bloodGroup,
                medicalIntake: p.medicalIntake,
                totalVisits,
                noShowCount,
                outstandingBalance,
            };
        });

        return res.status(200).json({
            success: true,
            data: formatted,
        });
    } catch (error) {
        console.error("ADMIN BILLING PATIENTS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load patient CRM directory.",
        });
    }
});

// ============================================================================
// GET /api/admin/billing/appointments
// S2: Appointments & Invoices for Chairside Checkout
// ============================================================================
router.get("/appointments", async (req: Request, res: Response) => {
    try {
        const patientId =
            typeof req.query.patientId === "string" && req.query.patientId.trim()
                ? req.query.patientId.trim()
                : undefined;

        const appointments = await prisma.appointment.findMany({
            where: {
                ...(patientId ? { patientId } : {}),
                status: {
                    in: ["Confirmed", "CheckedIn", "InProgress", "Completed"],
                },
            },
            orderBy: { appointmentDate: "desc" },
            take: 50,
            select: {
                id: true,
                appointmentDate: true,
                status: true,
                totalAmount: true,
                depositAmount: true,
                paymentStatus: true,
                paymentOption: true,
                patient: {
                    select: { id: true, name: true, phone: true, email: true },
                },
                dentist: {
                    select: { id: true, name: true },
                },
                branch: {
                    select: { id: true, name: true },
                },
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
                        amount: true,
                        currency: true,
                        status: true,
                        verifiedAt: true,
                        createdAt: true,
                    },
                },
            },
        });

        const formatted = appointments.map((apt) => {
            const totalAmount = Number(apt.totalAmount);
            const depositAmount = Number(apt.depositAmount);
            const paidAmount = apt.paymentTransactions
                .filter((tx) => tx.status === "Paid")
                .reduce((sum, tx) => sum + Number(tx.amount), 0);
            const dueAmount = Math.max(0, totalAmount - paidAmount);

            return {
                ...apt,
                totalAmount,
                depositAmount,
                paidAmount,
                dueAmount,
                appointmentServices: apt.appointmentServices.map((s) => ({
                    ...s,
                    unitPrice: Number(s.unitPrice),
                })),
                paymentTransactions: apt.paymentTransactions.map((tx) => ({
                    ...tx,
                    amount: Number(tx.amount),
                })),
            };
        });

        return res.status(200).json({
            success: true,
            data: formatted,
        });
    } catch (error) {
        console.error("ADMIN BILLING APPOINTMENTS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load billing appointments.",
        });
    }
});

// ============================================================================
// GET /api/admin/billing/appointments/:id/invoice
// Complete invoice & payment receipt details from real DB records
// ============================================================================
router.get("/appointments/:id/invoice", async (req: Request, res: Response) => {
    try {
        const appointmentId = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const apt = await prisma.appointment.findUnique({
            where: { id: appointmentId },
            select: {
                id: true,
                appointmentDate: true,
                status: true,
                totalAmount: true,
                depositAmount: true,
                paymentStatus: true,
                paymentOption: true,
                patient: {
                    select: { id: true, name: true, phone: true, email: true },
                },
                dentist: {
                    select: { id: true, name: true },
                },
                branch: {
                    select: { id: true, name: true, address: true, phone: true },
                },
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
                        amount: true,
                        currency: true,
                        status: true,
                        verifiedAt: true,
                        createdAt: true,
                    },
                },
            },
        });

        if (!apt) {
            return res.status(404).json({
                success: false,
                message: "Invoice / appointment not found.",
            });
        }

        const totalAmount = Number(apt.totalAmount);
        const depositAmount = Number(apt.depositAmount);
        const paidAmount = apt.paymentTransactions
            .filter((tx) => tx.status === "Paid")
            .reduce((sum, tx) => sum + Number(tx.amount), 0);
        const dueAmount = Math.max(0, totalAmount - paidAmount);

        return res.status(200).json({
            success: true,
            data: {
                invoiceNumber: `INV-${apt.id.slice(0, 8).toUpperCase()}`,
                appointmentId: apt.id,
                appointmentDate: apt.appointmentDate,
                status: apt.status,
                paymentStatus: dueAmount === 0 && totalAmount > 0 ? "Paid" : apt.paymentStatus,
                paymentOption: apt.paymentOption,
                totalAmount,
                depositAmount,
                paidAmount,
                dueAmount,
                patient: apt.patient,
                dentist: apt.dentist,
                branch: apt.branch,
                lineItems: apt.appointmentServices.map((s) => ({
                    ...s,
                    unitPrice: Number(s.unitPrice),
                })),
                transactions: apt.paymentTransactions.map((tx) => ({
                    ...tx,
                    amount: Number(tx.amount),
                })),
            },
        });
    } catch (error) {
        console.error("ADMIN BILLING INVOICE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load invoice details.",
        });
    }
});

// ============================================================================
// POST /api/admin/billing/appointments/:id/settle
// S2: Record Chairside Payment (Cash, CardPOS, MFS_QR, OnlineLink)
// ============================================================================
router.post("/appointments/:id/settle", async (req: Request, res: Response) => {
    try {
        const staffId = res.locals.profile?.id as string | undefined;
        const appointmentId = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;

        const paymentMethod = req.body?.paymentMethod;
        const amountPaid = Number(req.body?.amountPaid);

        const allowedMethods = ["Cash", "CardPOS", "MFS_QR", "OnlineLink"];
        if (!allowedMethods.includes(paymentMethod)) {
            return res.status(400).json({
                success: false,
                message: "Invalid payment method.",
            });
        }

        if (!Number.isFinite(amountPaid) || amountPaid <= 0) {
            return res.status(400).json({
                success: false,
                message: "Payment amount must be greater than zero.",
            });
        }

        const appointment = await prisma.appointment.findUnique({
            where: { id: appointmentId },
            include: {
                paymentTransactions: {
                    where: { status: "Paid" },
                    select: { amount: true },
                },
            },
        });

        if (!appointment) {
            return res.status(404).json({
                success: false,
                message: "Appointment not found.",
            });
        }

        const existingPaid = appointment.paymentTransactions.reduce(
            (sum, tx) => sum + Number(tx.amount),
            0,
        );
        const totalAmount = Number(appointment.totalAmount);
        const newTotalPaid = existingPaid + amountPaid;
        const newPaymentStatus =
            newTotalPaid >= totalAmount && totalAmount > 0
                ? "Paid"
                : "Pending";

        const tranId = `ADM-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

        const result = await prisma.$transaction(async (tx) => {
            const transaction = await tx.paymentTransaction.create({
                data: {
                    appointmentId,
                    gateway: paymentMethod,
                    tranId,
                    amount: amountPaid,
                    currency: "BDT",
                    status: "Paid",
                    verifiedAt: new Date(),
                },
            });

            const updatedAppointment = await tx.appointment.update({
                where: { id: appointmentId },
                data: {
                    paymentStatus: newPaymentStatus,
                },
            });

            return { transaction, updatedAppointment };
        });

        await createAuditLog({
            req,
            action: `ADMIN_BILLING_SETTLE:${appointmentId}:${paymentMethod}:${amountPaid}`,
            userId: staffId,
        });

        return res.status(200).json({
            success: true,
            message: "Payment recorded successfully.",
            data: result,
        });
    } catch (error) {
        console.error("ADMIN BILLING SETTLE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to record payment.",
        });
    }
});

// ============================================================================
// GET /api/admin/billing/reconciliation
// S3: Daily Cash / Gateway Reconciliation & Accounts Receivable
// ============================================================================
router.get("/reconciliation", async (req: Request, res: Response) => {
    try {
        const dateParam =
            typeof req.query.date === "string" && req.query.date.trim()
                ? req.query.date.trim()
                : new Date().toISOString().slice(0, 10);

        const startOfDay = new Date(`${dateParam}T00:00:00.000Z`);
        const endOfDay = new Date(`${dateParam}T23:59:59.999Z`);

        const transactions = await prisma.paymentTransaction.findMany({
            where: {
                status: "Paid",
                createdAt: {
                    gte: startOfDay,
                    lte: endOfDay,
                },
            },
            orderBy: { createdAt: "desc" },
            include: {
                appointment: {
                    select: {
                        id: true,
                        patient: { select: { name: true, phone: true } },
                    },
                },
            },
        });

        const byGateway: Record<string, number> = {};
        let totalCollected = 0;

        for (const tx of transactions) {
            const amt = Number(tx.amount);
            totalCollected += amt;
            byGateway[tx.gateway] = (byGateway[tx.gateway] ?? 0) + amt;
        }

        return res.status(200).json({
            success: true,
            data: {
                date: dateParam,
                totalCollected,
                transactionCount: transactions.length,
                byGateway,
                transactions: transactions.map((tx) => ({
                    id: tx.id,
                    tranId: tx.tranId,
                    gateway: tx.gateway,
                    amount: Number(tx.amount),
                    currency: tx.currency,
                    createdAt: tx.createdAt,
                    patientName: tx.appointment?.patient?.name ?? "Walk-in / Guest",
                    appointmentId: tx.appointmentId,
                })),
            },
        });
    } catch (error) {
        console.error("ADMIN BILLING RECONCILIATION ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load daily reconciliation.",
        });
    }
});

export default router;
