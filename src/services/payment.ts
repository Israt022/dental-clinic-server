import crypto from "node:crypto";
import { Request, Response, Router } from "express";
import prisma from "../lib/prisma";
import createAuditLog from "../services/audit";
import {
    initSslCommerzSession,
    validateSslCommerzTransaction,
} from "../lib/sslcommerz";

const router = Router();

function getBackendBaseUrl(req: Request): string {
    if (process.env.BACKEND_URL?.trim()) {
        return process.env.BACKEND_URL.trim().replace(/\/$/, "");
    }
    const protocol = req.protocol || "http";
    const host = req.get("host");
    return `${protocol}://${host}`;
}

function getFrontendBaseUrl(): string {
    return (process.env.FRONTEND_URL || "http://localhost:3000").replace(
        /\/$/,
        "",
    );
}

function extractCallbackField(req: Request, key: string): string {
    const bodyVal = req.body?.[key];
    if (typeof bodyVal === "string" && bodyVal.trim()) {
        return bodyVal.trim();
    }
    const queryVal = req.query?.[key];
    if (typeof queryVal === "string" && queryVal.trim()) {
        return queryVal.trim();
    }
    return "";
}

async function verifyAndConfirmSslCommerzPayment(params: {
    req: Request;
    tranId: string;
    valId: string;
    rawPayload: Record<string, unknown>;
}) {
    const { req, tranId, valId, rawPayload } = params;

    const txRecord = await prisma.paymentTransaction.findUnique({
        where: { tranId },
        include: {
            appointment: {
                include: {
                    branch: { select: { id: true, name: true } },
                    dentist: { select: { id: true, name: true } },
                    chair: { select: { id: true, name: true, code: true } },
                    appointmentServices: true,
                },
            },
        },
    });

    if (!txRecord) {
        return { outcome: "not_found" as const, appointmentId: null };
    }

    // Idempotent handling: already verified & confirmed
    if (
        txRecord.status === "Paid" &&
        txRecord.appointment.status === "Confirmed" &&
        txRecord.appointment.paymentStatus === "Paid"
    ) {
        return {
            outcome: "confirmed" as const,
            appointmentId: txRecord.appointmentId,
        };
    }

    // Expired slot lock check
    if (
        txRecord.appointment.status === "PendingLock" &&
        txRecord.appointment.lockExpiresAt &&
        txRecord.appointment.lockExpiresAt <= new Date()
    ) {
        await prisma.$transaction([
            prisma.paymentTransaction.update({
                where: { id: txRecord.id },
                data: {
                    status: "Failed",
                    rawPayload: rawPayload as never,
                },
            }),
            prisma.appointment.update({
                where: { id: txRecord.appointmentId },
                data: {
                    status: "Cancelled",
                    paymentStatus: "Failed",
                    lockExpiresAt: null,
                },
            }),
        ]);

        return {
            outcome: "expired" as const,
            appointmentId: txRecord.appointmentId,
        };
    }

    if (!valId) {
        return {
            outcome: "invalid" as const,
            appointmentId: txRecord.appointmentId,
        };
    }

    // Server-side SSLCommerz Validation API call
    const validation = await validateSslCommerzTransaction(valId);

    const isValidStatus =
        validation.status === "VALID" || validation.status === "VALIDATED";
    const matchesTranId = validation.tran_id === txRecord.tranId;
    const matchesCurrency = validation.currency === txRecord.currency;
    const validatedAmount = Number(validation.amount ?? 0);
    const expectedAmount = Number(txRecord.amount);
    const matchesAmount =
        Number.isFinite(validatedAmount) &&
        Math.abs(validatedAmount - expectedAmount) < 0.01;

    if (!isValidStatus || !matchesTranId || !matchesCurrency || !matchesAmount) {
        await prisma.$transaction([
            prisma.paymentTransaction.update({
                where: { id: txRecord.id },
                data: {
                    status: "Failed",
                    rawPayload: validation as never,
                },
            }),
            prisma.appointment.update({
                where: { id: txRecord.appointmentId },
                data: {
                    status: "Cancelled",
                    paymentStatus: "Failed",
                    lockExpiresAt: null,
                },
            }),
        ]);

        return {
            outcome: "invalid" as const,
            appointmentId: txRecord.appointmentId,
        };
    }

    await prisma.$transaction([
        prisma.paymentTransaction.update({
            where: { id: txRecord.id },
            data: {
                status: "Paid",
                valId: validation.val_id ?? valId,
                bankTranId: validation.bank_tran_id ?? null,
                cardType: validation.card_type ?? null,
                cardIssuer: validation.card_issuer ?? null,
                verifiedAt: new Date(),
                rawPayload: validation as never,
            },
        }),
        prisma.appointment.update({
            where: { id: txRecord.appointmentId },
            data: {
                status: "Confirmed",
                paymentStatus: "Paid",
                paymentReference: validation.val_id ?? valId,
                lockExpiresAt: null,
            },
        }),
    ]);

    await createAuditLog({
        req,
        action: `PAYMENT_SSLCOMMERZ_CONFIRMED:${txRecord.appointmentId}:${txRecord.tranId}`,
        userId: txRecord.appointment.patientId ?? undefined,
    });

    return {
        outcome: "confirmed" as const,
        appointmentId: txRecord.appointmentId,
    };
}

async function releaseFailedOrCancelledLock(params: {
    req: Request;
    tranId: string;
    reason: "failed" | "cancelled";
    rawPayload: Record<string, unknown>;
}) {
    const { req, tranId, reason, rawPayload } = params;

    if (!tranId) return null;

    const txRecord = await prisma.paymentTransaction.findUnique({
        where: { tranId },
        include: { appointment: true },
    });

    if (!txRecord) return null;

    // Never downgrade an already verified Paid transaction
    if (txRecord.status === "Paid") {
        return txRecord.appointmentId;
    }

    await prisma.$transaction([
        prisma.paymentTransaction.update({
            where: { id: txRecord.id },
            data: {
                status: "Failed",
                rawPayload: rawPayload as never,
            },
        }),
        prisma.appointment.update({
            where: { id: txRecord.appointmentId },
            data: {
                status: "Cancelled",
                paymentStatus: "Failed",
                lockExpiresAt: null,
            },
        }),
    ]);

    await createAuditLog({
        req,
        action: `PAYMENT_SSLCOMMERZ_${reason.toUpperCase()}:${txRecord.appointmentId}:${tranId}`,
        userId: txRecord.appointment.patientId ?? undefined,
    });

    return txRecord.appointmentId;
}

// ============================================================================
// POST /api/payments/sslcommerz/init
// ============================================================================
router.post("/sslcommerz/init", async (req: Request, res: Response) => {
    try {
        const { appointmentId } = req.body;

        if (typeof appointmentId !== "string" || !appointmentId.trim()) {
            return res.status(400).json({
                success: false,
                message: "Appointment ID is required.",
            });
        }

        const appointment = await prisma.appointment.findUnique({
            where: { id: appointmentId.trim() },
            include: {
                patient: {
                    select: { name: true, email: true, phone: true },
                },
                appointmentServices: {
                    select: { serviceName: true },
                },
            },
        });

        if (!appointment) {
            return res.status(404).json({
                success: false,
                message: "Appointment not found.",
            });
        }

        if (appointment.paymentOption !== "Deposit") {
            return res.status(400).json({
                success: false,
                message: "This appointment does not require an online deposit.",
            });
        }

        if (appointment.paymentStatus === "Paid") {
            return res.status(409).json({
                success: false,
                message: "Deposit for this appointment has already been paid.",
            });
        }

        if (
            appointment.status !== "PendingLock" ||
            (appointment.lockExpiresAt &&
                appointment.lockExpiresAt <= new Date())
        ) {
            await prisma.appointment.updateMany({
                where: {
                    id: appointment.id,
                    status: "PendingLock",
                },
                data: {
                    status: "Cancelled",
                    lockExpiresAt: null,
                },
            });

            return res.status(409).json({
                success: false,
                message:
                    "Your temporary slot lock has expired. Please select a slot again.",
            });
        }

        const depositAmount = Number(appointment.depositAmount);
        if (!Number.isFinite(depositAmount) || depositAmount <= 0) {
            return res.status(400).json({
                success: false,
                message: "Invalid deposit amount for this appointment.",
            });
        }

        const tranId = `DC-${appointment.id.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}`.toUpperCase();
        const backendUrl = getBackendBaseUrl(req);

        const customerName =
            appointment.patient?.name || appointment.guestName || "Patient";
        const customerEmail =
            appointment.patient?.email ||
            appointment.guestEmail ||
            "patient@serenedental.clinic";
        const customerPhone =
            appointment.patient?.phone ||
            appointment.guestPhone ||
            "+8801700000000";
        const productName =
            appointment.appointmentServices
                .map((s) => s.serviceName)
                .join(", ") || "Dental Deposit";

        const txRecord = await prisma.paymentTransaction.create({
            data: {
                appointmentId: appointment.id,
                gateway: "SSLCommerz",
                tranId,
                amount: appointment.depositAmount,
                currency: "BDT",
                status: "Pending",
            },
        });

        const sslSession = await initSslCommerzSession({
            totalAmount: depositAmount,
            currency: "BDT",
            tranId,
            successUrl: `${backendUrl}/api/payments/sslcommerz/success`,
            failUrl: `${backendUrl}/api/payments/sslcommerz/fail`,
            cancelUrl: `${backendUrl}/api/payments/sslcommerz/cancel`,
            ipnUrl: `${backendUrl}/api/payments/sslcommerz/ipn`,
            customerName,
            customerEmail,
            customerPhone,
            productName,
        });

        await prisma.paymentTransaction.update({
            where: { id: txRecord.id },
            data: {
                sessionKey: sslSession.sessionkey ?? null,
            },
        });

        await createAuditLog({
            req,
            action: `PAYMENT_SSLCOMMERZ_INIT:${appointment.id}:${tranId}`,
            userId: appointment.patientId ?? undefined,
        });

        return res.status(200).json({
            success: true,
            message: "SSLCommerz payment session initialized.",
            data: {
                gatewayPageUrl: sslSession.GatewayPageURL,
                tranId,
                amount: depositAmount,
                currency: "BDT",
            },
        });
    } catch (error) {
        console.error("SSLCOMMERZ INIT ERROR:", error);
        return res.status(500).json({
            success: false,
            message:
                error instanceof Error
                    ? error.message
                    : "Failed to initialize SSLCommerz session.",
        });
    }
});

// ============================================================================
// POST / GET /api/payments/sslcommerz/success
// ============================================================================
const handleSuccessCallback = async (req: Request, res: Response) => {
    const frontendUrl = getFrontendBaseUrl();
    const tranId = extractCallbackField(req, "tran_id");
    const valId = extractCallbackField(req, "val_id");

    try {
        const result = await verifyAndConfirmSslCommerzPayment({
            req,
            tranId,
            valId,
            rawPayload: (req.body && Object.keys(req.body).length
                ? req.body
                : req.query) as Record<string, unknown>,
        });

        if (result.outcome === "confirmed" && result.appointmentId) {
            return res.redirect(
                `${frontendUrl}/book?payment=success&appointmentId=${encodeURIComponent(result.appointmentId)}&tranId=${encodeURIComponent(tranId)}`,
            );
        }

        if (result.outcome === "expired" && result.appointmentId) {
            return res.redirect(
                `${frontendUrl}/book?payment=expired&appointmentId=${encodeURIComponent(result.appointmentId)}`,
            );
        }

        return res.redirect(
            `${frontendUrl}/book?payment=failed${result.appointmentId ? `&appointmentId=${encodeURIComponent(result.appointmentId)}` : ""}`,
        );
    } catch (error) {
        console.error("SSLCOMMERZ SUCCESS CALLBACK ERROR:", error);
        return res.redirect(`${frontendUrl}/book?payment=failed`);
    }
};

router.post("/sslcommerz/success", handleSuccessCallback);
router.get("/sslcommerz/success", handleSuccessCallback);

// ============================================================================
// POST / GET /api/payments/sslcommerz/fail & cancel
// ============================================================================
const handleFailCallback = async (req: Request, res: Response) => {
    const frontendUrl = getFrontendBaseUrl();
    const tranId = extractCallbackField(req, "tran_id");

    try {
        const appointmentId = await releaseFailedOrCancelledLock({
            req,
            tranId,
            reason: "failed",
            rawPayload: (req.body && Object.keys(req.body).length
                ? req.body
                : req.query) as Record<string, unknown>,
        });

        return res.redirect(
            `${frontendUrl}/book?payment=failed${appointmentId ? `&appointmentId=${encodeURIComponent(appointmentId)}` : ""}`,
        );
    } catch (error) {
        console.error("SSLCOMMERZ FAIL CALLBACK ERROR:", error);
        return res.redirect(`${frontendUrl}/book?payment=failed`);
    }
};

const handleCancelCallback = async (req: Request, res: Response) => {
    const frontendUrl = getFrontendBaseUrl();
    const tranId = extractCallbackField(req, "tran_id");

    try {
        const appointmentId = await releaseFailedOrCancelledLock({
            req,
            tranId,
            reason: "cancelled",
            rawPayload: (req.body && Object.keys(req.body).length
                ? req.body
                : req.query) as Record<string, unknown>,
        });

        return res.redirect(
            `${frontendUrl}/book?payment=cancelled${appointmentId ? `&appointmentId=${encodeURIComponent(appointmentId)}` : ""}`,
        );
    } catch (error) {
        console.error("SSLCOMMERZ CANCEL CALLBACK ERROR:", error);
        return res.redirect(`${frontendUrl}/book?payment=cancelled`);
    }
};

router.post("/sslcommerz/fail", handleFailCallback);
router.get("/sslcommerz/fail", handleFailCallback);
router.post("/sslcommerz/cancel", handleCancelCallback);
router.get("/sslcommerz/cancel", handleCancelCallback);

// ============================================================================
// POST /api/payments/sslcommerz/ipn
// ============================================================================
router.post("/sslcommerz/ipn", async (req: Request, res: Response) => {
    try {
        const tranId = extractCallbackField(req, "tran_id");
        const valId = extractCallbackField(req, "val_id");
        const status = extractCallbackField(req, "status").toUpperCase();

        if (!tranId) {
            return res.status(400).json({
                success: false,
                message: "tran_id is required.",
            });
        }

        if (status === "FAILED" || status === "CANCELLED") {
            await releaseFailedOrCancelledLock({
                req,
                tranId,
                reason: status === "CANCELLED" ? "cancelled" : "failed",
                rawPayload: req.body as Record<string, unknown>,
            });
            return res.status(200).json({ success: true, message: "IPN processed." });
        }

        await verifyAndConfirmSslCommerzPayment({
            req,
            tranId,
            valId,
            rawPayload: req.body as Record<string, unknown>,
        });

        return res.status(200).json({
            success: true,
            message: "IPN processed.",
        });
    } catch (error) {
        console.error("SSLCOMMERZ IPN ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to process IPN.",
        });
    }
});

// ============================================================================
// GET /api/payments/sslcommerz/status/:appointmentId
// ============================================================================
router.get(
    "/sslcommerz/status/:appointmentId",
    async (req: Request, res: Response) => {
        try {
            const appointmentId = Array.isArray(req.params.appointmentId)
                ? req.params.appointmentId[0]
                : req.params.appointmentId;
            const tranId =
                typeof req.query.tranId === "string"
                    ? req.query.tranId.trim()
                    : "";

            if (!appointmentId || !tranId) {
                return res.status(400).json({
                    success: false,
                    message: "appointmentId and tranId are required.",
                });
            }

            const txRecord = await prisma.paymentTransaction.findFirst({
                where: {
                    appointmentId,
                    tranId,
                },
                include: {
                    appointment: {
                        include: {
                            branch: { select: { id: true, name: true } },
                            dentist: { select: { id: true, name: true } },
                            chair: {
                                select: { id: true, name: true, code: true },
                            },
                            appointmentServices: true,
                        },
                    },
                },
            });

            if (!txRecord) {
                return res.status(404).json({
                    success: false,
                    message: "Payment transaction not found.",
                });
            }

            return res.status(200).json({
                success: true,
                message: "Payment status retrieved.",
                data: {
                    appointment: txRecord.appointment,
                    payment: {
                        required: true,
                        status: txRecord.appointment.paymentStatus,
                        lockExpiresAt: txRecord.appointment.lockExpiresAt,
                        message:
                            txRecord.appointment.paymentStatus === "Paid"
                                ? "Deposit payment verified and appointment confirmed."
                                : "Deposit payment has not been verified.",
                    },
                },
            });
        } catch (error) {
            console.error("SSLCOMMERZ STATUS ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to retrieve payment status.",
            });
        }
    },
);

export default router;
