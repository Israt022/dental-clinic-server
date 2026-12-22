"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_1 = __importDefault(require("../middleware/auth"));
const authorize_1 = __importDefault(require("../middleware/authorize"));
const requireMfa_1 = __importDefault(require("../middleware/requireMfa"));
const supabaseAdmin_1 = __importDefault(require("../lib/supabaseAdmin"));
const prisma_1 = __importDefault(require("../lib/prisma"));
const mailer_1 = require("../lib/mailer");
const router = (0, express_1.Router)();
router.get("/clinical", auth_1.default, (0, authorize_1.default)("Dentist", "Receptionist", "ClinicAdmin"), requireMfa_1.default, async (req, res) => {
    return res.status(200).json({
        success: true,
        message: "Staff access granted.",
    });
});
// Get all staff members
router.get("/management", auth_1.default, (0, authorize_1.default)("ClinicAdmin"), requireMfa_1.default, async (req, res) => {
    try {
        const staff = await prisma_1.default.user.findMany({
            where: {
                role: {
                    in: ["Dentist", "Receptionist", "ClinicAdmin"],
                },
            },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
                isActive: true,
                createdAt: true,
            },
            orderBy: {
                createdAt: "desc",
            },
        });
        return res.status(200).json({
            success: true,
            data: staff,
        });
    }
    catch (error) {
        console.error("STAFF FETCH ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch staff members.",
        });
    }
});
// Invite a new staff member
router.post("/management", auth_1.default, (0, authorize_1.default)("ClinicAdmin"), requireMfa_1.default, async (req, res) => {
    let authUserId = null;
    let prismaUserCreated = false;
    try {
        const { name, email, password, role } = req.body;
        if (typeof name !== "string" ||
            !name.trim() ||
            typeof email !== "string" ||
            !email.trim() ||
            typeof password !== "string" ||
            !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{8,}$/.test(password) ||
            !["Dentist", "Receptionist"].includes(role)) {
            return res.status(400).json({
                success: false,
                message: "Valid name, email, password and staff role are required. Password must contain at least 8 characters, uppercase, lowercase, number and special character.",
            });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const normalizedName = name.trim();
        const frontendUrl = process.env.FRONTEND_URL;
        if (!frontendUrl) {
            throw new Error("FRONTEND_URL is not configured.");
        }
        const existingUser = await prisma_1.default.user.findUnique({
            where: { email: normalizedEmail },
        });
        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "An account with this email already exists.",
            });
        }
        // Generate signup verification link with admin-provided password
        const { data, error } = await supabaseAdmin_1.default.auth.admin.generateLink({
            type: "signup",
            email: normalizedEmail,
            password,
            options: {
                data: {
                    name: normalizedName,
                    role,
                },
                redirectTo: `${frontendUrl}/accept-invite`,
            },
        });
        if (error || !data.user || !data.properties?.hashed_token) {
            throw new Error(error?.message || "Failed to generate staff invitation link.");
        }
        // DEBUG: Check generated signup token
        console.log("STAFF SIGNUP TOKEN DEBUG:", {
            verificationType: data.properties.verification_type,
            tokenLength: data.properties.hashed_token.length,
            userId: data.user.id,
            emailConfirmedAt: data.user.email_confirmed_at,
        });
        authUserId = data.user.id;
        // Build custom invitation URL
        const inviteUrl = new URL("/accept-invite", frontendUrl);
        inviteUrl.searchParams.set("token_hash", data.properties.hashed_token);
        inviteUrl.searchParams.set("type", "signup");
        console.log("STAFF INVITATION URL DEBUG:", {
            url: inviteUrl.origin + inviteUrl.pathname,
            type: "signup",
            tokenIncluded: inviteUrl.searchParams.has("token_hash"),
        });
        // Create staff record in Prisma
        const staff = await prisma_1.default.user.create({
            data: {
                id: authUserId,
                name: normalizedName,
                email: normalizedEmail,
                role,
            },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                isActive: true,
                createdAt: true,
            },
        });
        prismaUserCreated = true;
        // Send custom invitation email through Nodemailer
        await (0, mailer_1.sendStaffInvitationEmail)({
            name: normalizedName,
            email: normalizedEmail,
            inviteUrl: inviteUrl.toString(),
        });
        return res.status(201).json({
            success: true,
            message: "Staff invitation sent successfully.",
            data: staff,
        });
    }
    catch (error) {
        console.error("STAFF INVITATION ERROR:", error);
        // Roll back Prisma record if it was created
        if (prismaUserCreated && authUserId) {
            try {
                await prisma_1.default.user.delete({
                    where: { id: authUserId },
                });
            }
            catch (rollbackError) {
                console.error("PRISMA ROLLBACK ERROR:", rollbackError);
            }
        }
        // Roll back Supabase Auth user
        if (authUserId) {
            try {
                const { error: deleteError } = await supabaseAdmin_1.default.auth.admin.deleteUser(authUserId);
                if (deleteError) {
                    console.error("AUTH ROLLBACK ERROR:", deleteError);
                }
            }
            catch (rollbackError) {
                console.error("AUTH ROLLBACK ERROR:", rollbackError);
            }
        }
        return res.status(500).json({
            success: false,
            message: "Failed to create staff account or send invitation email.",
        });
    }
});
// Activate or deactivate a staff account
router.patch("/management/:id/status", auth_1.default, (0, authorize_1.default)("ClinicAdmin"), requireMfa_1.default, async (req, res) => {
    try {
        const id = Array.isArray(req.params.id)
            ? req.params.id[0]
            : req.params.id;
        const { isActive } = req.body;
        const currentUserId = res.locals.profile.id;
        if (!id) {
            return res.status(400).json({
                success: false,
                message: "Staff ID is required.",
            });
        }
        if (typeof isActive !== "boolean") {
            return res.status(400).json({
                success: false,
                message: "A valid account status is required.",
            });
        }
        if (id === currentUserId) {
            return res.status(403).json({
                success: false,
                message: "You cannot change your own account status.",
            });
        }
        const targetUser = await prisma_1.default.user.findUnique({
            where: { id },
            select: {
                id: true,
                role: true,
                isActive: true,
            },
        });
        if (!targetUser || targetUser.role === "Patient") {
            return res.status(404).json({
                success: false,
                message: "Staff account not found.",
            });
        }
        if (targetUser.role === "ClinicAdmin") {
            return res.status(403).json({
                success: false,
                message: "You cannot change another Clinic Admin's status.",
            });
        }
        const updatedUser = await prisma_1.default.user.update({
            where: { id },
            data: { isActive },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                isActive: true,
            },
        });
        return res.status(200).json({
            success: true,
            message: `Staff account ${isActive ? "activated" : "deactivated"} successfully.`,
            data: updatedUser,
        });
    }
    catch (error) {
        console.error("STAFF STATUS UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update staff account status.",
        });
    }
});
exports.default = router;
