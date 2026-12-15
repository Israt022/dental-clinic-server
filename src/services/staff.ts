import { Request, Response, Router } from "express";
import authenticate from "../middleware/auth";
import authorize from "../middleware/authorize";
import requireMfa from "../middleware/requireMfa";
import supabaseAdmin from "../lib/supabaseAdmin";
import prisma from "../lib/prisma";

const router = Router();

router.get(
    "/clinical",
    authenticate,
    authorize("Dentist", "Receptionist", "ClinicAdmin"),
    requireMfa,
    async (req: Request, res: Response) => {
        return res.status(200).json({
            success: true,
            message: "Staff access granted.",
        });
    }
);

// Get all staff members
router.get(
    "/management",
    authenticate,
    authorize("ClinicAdmin"),
    requireMfa,
    async (req: Request, res: Response) => {
        try {
            const staff = await prisma.user.findMany({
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
        } catch (error) {
            console.error("STAFF FETCH ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to fetch staff members.",
            });
        }
    }
);


// Invite a new staff member
router.post(
    "/management",
    authenticate,
    authorize("ClinicAdmin"),
    requireMfa,
    async (req: Request, res: Response) => {
        try {
            const { name, email, role } = req.body;

            if (
                !name?.trim() ||
                !email?.trim() ||
                !["Dentist", "Receptionist"].includes(role)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Valid name, email and staff role are required.",
                });
            }

            const normalizedEmail = email.trim().toLowerCase();

            const existingUser = await prisma.user.findUnique({
                where: { email: normalizedEmail },
            });

            if (existingUser) {
                return res.status(409).json({
                    success: false,
                    message: "An account with this email already exists.",
                });
            }

            const { data, error } =
                await supabaseAdmin.auth.admin.inviteUserByEmail(
                    normalizedEmail,
                    {
                        data: {
                            name: name.trim(),
                            role,
                        },
                    }
                );

            if (error || !data.user) {
                return res.status(400).json({
                    success: false,
                    message: error?.message || "Staff invitation failed.",
                });
            }

            try {
                const staff = await prisma.user.create({
                    data: {
                        id: data.user.id,
                        name: name.trim(),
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

                return res.status(201).json({
                    success: true,
                    message: "Staff invitation sent successfully.",
                    data: staff,
                });
            } catch (dbError) {
                // Roll back the Supabase account if Prisma creation fails.
                await supabaseAdmin.auth.admin.deleteUser(data.user.id);

                throw dbError;
            }
        } catch (error) {
            console.error("STAFF INVITATION ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to create staff account.",
            });
        }
    }
);

// Activate or deactivate a staff account
router.patch(
    "/management/:id/status",
    authenticate,
    authorize("ClinicAdmin"),
    requireMfa,
    async (req: Request, res: Response) => {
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

            const targetUser = await prisma.user.findUnique({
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

            const updatedUser = await prisma.user.update({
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
        } catch (error) {
            console.error("STAFF STATUS UPDATE ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to update staff account status.",
            });
        }
    }
);
export default router;
