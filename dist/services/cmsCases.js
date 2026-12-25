"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = __importDefault(require("../lib/prisma"));
const auth_1 = __importDefault(require("../middleware/auth"));
const audit_1 = __importDefault(require("../services/audit"));
const router = (0, express_1.Router)();
router.use(auth_1.default);
router.use((_req, res, next) => {
    if (res.locals.userRole !== "ClinicAdmin") {
        return res.status(403).json({
            success: false,
            message: "ClinicAdmin access required.",
        });
    }
    return next();
});
// GET /api/cms/clinic/cases
router.get("/", async (req, res) => {
    try {
        const statusParam = typeof req.query.status === "string" ? req.query.status : undefined;
        const where = statusParam && ["Pending", "Approved", "Rejected"].includes(statusParam)
            ? { status: statusParam }
            : {};
        const cases = await prisma_1.default.beforeAfterCase.findMany({
            where,
            orderBy: { createdAt: "desc" },
            include: {
                dentist: { select: { id: true, name: true, email: true } },
                service: { select: { id: true, name: true, category: true } },
            },
        });
        return res.status(200).json({
            success: true,
            data: cases,
        });
    }
    catch (error) {
        console.error("ADMIN CMS CASES LIST ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to load cases for moderation.",
        });
    }
});
// PATCH /api/cms/clinic/cases/:id/moderate
router.patch("/:id/moderate", async (req, res) => {
    try {
        const adminId = res.locals.profile?.id ?? undefined;
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;
        const status = req.body?.status;
        const moderationFeedback = typeof req.body?.moderationFeedback === "string"
            ? req.body.moderationFeedback.trim()
            : null;
        if (status !== "Approved" && status !== "Rejected") {
            return res.status(400).json({
                success: false,
                message: "Status must be Approved or Rejected.",
            });
        }
        if (status === "Rejected" && !moderationFeedback) {
            return res.status(400).json({
                success: false,
                message: "Moderation feedback is required when rejecting a case.",
            });
        }
        const existing = await prisma_1.default.beforeAfterCase.findUnique({
            where: { id },
        });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Case not found.",
            });
        }
        if (status === "Approved" && (!existing.consentVerified || !existing.consentRefId)) {
            return res.status(400).json({
                success: false,
                message: "Cannot approve case without verified patient consent.",
            });
        }
        const updated = await prisma_1.default.beforeAfterCase.update({
            where: { id },
            data: {
                status,
                moderationFeedback: moderationFeedback || null,
                reviewedAt: new Date(),
            },
            include: {
                dentist: { select: { id: true, name: true, email: true } },
                service: { select: { id: true, name: true, category: true } },
            },
        });
        await (0, audit_1.default)({
            req,
            action: `ADMIN_CASE_MODERATE:${id}:${status}`,
            userId: adminId,
        });
        return res.status(200).json({
            success: true,
            message: `Case ${status.toLowerCase()} successfully.`,
            data: updated,
        });
    }
    catch (error) {
        console.error("ADMIN CMS CASE MODERATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to moderate case.",
        });
    }
});
exports.default = router;
