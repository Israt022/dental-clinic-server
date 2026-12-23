
import { Request, Response, Router } from "express";
import authenticate from "../middleware/auth";
import authorize from "../middleware/authorize";
import requireMfa from "../middleware/requireMfa";
import prisma from "../lib/prisma";
import createAuditLog from "../services/audit";

const router = Router();

router.use(authenticate, authorize("ClinicAdmin"), requireMfa);

function getId(req: Request): string {
    return Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
}

// BRANCHES
router.get("/branches", async (_req: Request, res: Response) => {
    try {
        const branches = await prisma.branch.findMany({
            include: {
                dentists: {
                    include: {
                        dentist: {
                            select: { id: true, name: true, email: true, isActive: true },
                        },
                    },
                },
                chairs: true,
                _count: { select: { appointments: true } },
            },
            orderBy: { createdAt: "desc" },
        });

        return res.json({ success: true, data: branches });
    } catch (error) {
        console.error("CMS BRANCH LIST ERROR:", error);
        return res.status(500).json({ success: false, message: "Failed to fetch branches." });
    }
});

router.post("/branches", async (req: Request, res: Response) => {
    try {
        const { name, slug, address, phone, timezone } = req.body;

        if (
            typeof name !== "string" || !name.trim() ||
            typeof slug !== "string" || !slug.trim() ||
            typeof address !== "string" || !address.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Branch name, slug, and address are required.",
            });
        }

        const created = await prisma.branch.create({
            data: {
                name: name.trim(),
                slug: slug.trim().toLowerCase(),
                address: address.trim(),
                phone: typeof phone === "string" ? phone.trim() || null : null,
                timezone: typeof timezone === "string" && timezone.trim()
                    ? timezone.trim()
                    : "Asia/Dhaka",
            },
        });

        await createAuditLog({
            req,
            action: `CMS_BRANCH_CREATE:${created.id}`,
            userId: res.locals.profile?.id,
        });

        return res.status(201).json({
            success: true,
            message: "Branch created successfully.",
            data: created,
        });
    } catch (error) {
        console.error("CMS BRANCH CREATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create branch. Check whether the slug already exists.",
        });
    }
});

router.patch("/branches/:id", async (req: Request, res: Response) => {
    try {
        const id = getId(req);
        const existing = await prisma.branch.findUnique({ where: { id } });

        if (!existing) {
            return res.status(404).json({ success: false, message: "Branch not found." });
        }

        const { name, slug, address, phone, timezone, isActive } = req.body;

        const updated = await prisma.branch.update({
            where: { id },
            data: {
                ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
                ...(typeof slug === "string" && slug.trim()
                    ? { slug: slug.trim().toLowerCase() }
                    : {}),
                ...(typeof address === "string" && address.trim()
                    ? { address: address.trim() }
                    : {}),
                ...(phone !== undefined ? { phone: phone || null } : {}),
                ...(typeof timezone === "string" && timezone.trim()
                    ? { timezone: timezone.trim() }
                    : {}),
                ...(typeof isActive === "boolean" ? { isActive } : {}),
            },
        });

        await createAuditLog({
            req,
            action: `CMS_BRANCH_UPDATE:${id}`,
            userId: res.locals.profile?.id,
        });

        return res.json({ success: true, data: updated });
    } catch (error) {
        console.error("CMS BRANCH UPDATE ERROR:", error);
        return res.status(500).json({ success: false, message: "Failed to update branch." });
    }
});

// EXISTING DENTIST ACCOUNTS
router.get("/dentists", async (_req: Request, res: Response) => {
    try {
        const dentists = await prisma.user.findMany({
            where: { role: "Dentist" },
            select: {
                id: true,
                name: true,
                email: true,
                avatar: true,
                isActive: true,
                credentials: true,
                specialty: true,
                licenseNo: true,
                yearsExperience: true,
                bio: true,
                languages: true,
                isPublic: true,
                phone: true,
                dateOfBirth: true,
                gender: true,
                address: true,
                dentistBranches: {
                    include: {
                        branch: {
                            select: { id: true, name: true, isActive: true },
                        },
                    },
                },
                dentistSchedules: {
                    include: {
                        branch: {
                            select: { id: true, name: true },
                        },
                        breaks: true,
                    },
                    orderBy: [{ branchId: "asc" }, { dayOfWeek: "asc" }],
                },
            },
            orderBy: { name: "asc" },
        });

        return res.json({ success: true, data: dentists });
    } catch (error) {
        console.error("CMS DENTIST LIST ERROR:", error);
        return res.status(500).json({ success: false, message: "Failed to fetch dentists." });
    }
});

// UPDATE EXISTING DENTIST PROFESSIONAL PROFILE (ADMIN)
router.patch("/dentists/:id/profile", async (req: Request, res: Response) => {
    try {
        const dentistId = getId(req);

        const {
            name,
            phone,
            credentials,
            specialty,
            licenseNo,
            yearsExperience,
            bio,
            languages,
            isPublic,
        } = req.body;

        // Find existing Dentist account
        const dentist = await prisma.user.findFirst({
            where: {
                id: dentistId,
                role: "Dentist",
            },
            select: { id: true },
        });

        if (!dentist) {
            return res.status(404).json({
                success: false,
                message: "Dentist account not found.",
            });
        }

        // Validate years of experience
        if (
            yearsExperience !== undefined &&
            yearsExperience !== null &&
            (!Number.isInteger(yearsExperience) || yearsExperience < 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Years of experience must be a non-negative integer.",
            });
        }

        // Validate languages
        if (
            languages !== undefined &&
            (
                !Array.isArray(languages) ||
                !languages.every((language: unknown) => typeof language === "string")
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "Languages must be an array of strings.",
            });
        }

        // Validate public visibility
        if (isPublic !== undefined && typeof isPublic !== "boolean") {
            return res.status(400).json({
                success: false,
                message: "isPublic must be a boolean value.",
            });
        }

        // Validate text fields
        const stringFields = {
            name,
            phone,
            credentials,
            specialty,
            licenseNo,
            bio,
        };

        for (const [field, value] of Object.entries(stringFields)) {
            if (
                value !== undefined &&
                value !== null &&
                typeof value !== "string"
            ) {
                return res.status(400).json({
                    success: false,
                    message: `Invalid ${field} value.`,
                });
            }
        }

        const updated = await prisma.user.update({
            where: { id: dentistId },
            data: {
                ...(name !== undefined ? { name } : {}),
                ...(phone !== undefined ? { phone } : {}),
                ...(credentials !== undefined ? { credentials } : {}),
                ...(specialty !== undefined ? { specialty } : {}),
                ...(licenseNo !== undefined ? { licenseNo } : {}),
                ...(yearsExperience !== undefined ? { yearsExperience } : {}),
                ...(bio !== undefined ? { bio } : {}),
                ...(languages !== undefined ? { languages } : {}),
                ...(isPublic !== undefined ? { isPublic } : {}),
            },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                avatar: true,
                credentials: true,
                specialty: true,
                licenseNo: true,
                yearsExperience: true,
                bio: true,
                languages: true,
                isPublic: true,
                isActive: true,
            },
        });

        await createAuditLog({
            req,
            action: `CMS_DENTIST_PROFILE_UPDATE:${dentistId}`,
            userId: res.locals.profile?.id,
        });

        return res.json({
            success: true,
            message: "Dentist profile updated successfully.",
            data: updated,
        });
    } catch (error) {
        console.error("CMS DENTIST PROFILE UPDATE ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to update dentist profile.",
        });
    }
});

// ASSIGN / REPLACE DENTIST BRANCHES
router.put("/dentists/:id/branches", async (req: Request, res: Response) => {
    try {
        const dentistId = getId(req);
        const { branchIds } = req.body;

        if (!Array.isArray(branchIds) || !branchIds.every((id) => typeof id === "string")) {
            return res.status(400).json({
                success: false,
                message: "branchIds must be an array of branch IDs.",
            });
        }

        const dentist = await prisma.user.findFirst({
            where: { id: dentistId, role: "Dentist", isActive: true },
        });

        if (!dentist) {
            return res.status(404).json({
                success: false,
                message: "Active Dentist account not found.",
            });
        }

        const branches = await prisma.branch.findMany({
            where: { id: { in: branchIds }, isActive: true },
            select: { id: true },
        });

        if (branches.length !== new Set(branchIds).size) {
            return res.status(400).json({
                success: false,
                message: "One or more branches are invalid or inactive.",
            });
        }

        await prisma.$transaction([
            prisma.dentistBranch.deleteMany({ where: { dentistId } }),
            ...(branchIds.length
                ? [
                    prisma.dentistBranch.createMany({
                        data: branchIds.map((branchId: string) => ({
                            dentistId,
                            branchId,
                        })),
                    }),
                ]
                : []),
        ]);

        await createAuditLog({
            req,
            action: `CMS_DENTIST_BRANCHES_UPDATE:${dentistId}`,
            userId: res.locals.profile?.id,
        });

        return res.json({
            success: true,
            message: "Dentist branch assignments updated.",
        });
    } catch (error) {
        console.error("CMS DENTIST ASSIGNMENT ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update dentist assignments.",
        });
    }
});

// DENTIST WEEKLY SCHEDULES
router.put("/dentists/:id/schedules", async (req: Request, res: Response) => {
    try {
        const dentistId = getId(req);
        const { branchId, schedules } = req.body;

        if (
            typeof branchId !== "string" ||
            !Array.isArray(schedules) ||
            !schedules.every((item) =>
                Number.isInteger(item.dayOfWeek) &&
                item.dayOfWeek >= 0 &&
                item.dayOfWeek <= 6 &&
                Number.isInteger(item.startMinute) &&
                Number.isInteger(item.endMinute) &&
                item.startMinute >= 0 &&
                item.endMinute <= 1440 &&
                item.startMinute < item.endMinute &&
                Array.isArray(item.breaks ?? [])
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid branch or weekly schedule data.",
            });
        }

        const assignment = await prisma.dentistBranch.findUnique({
            where: { dentistId_branchId: { dentistId, branchId } },
        });

        if (!assignment) {
            return res.status(400).json({
                success: false,
                message: "Assign this dentist to the branch before configuring schedules.",
            });
        }

        for (const item of schedules) {
            for (const breakItem of item.breaks ?? []) {
                if (
                    !Number.isInteger(breakItem.startMinute) ||
                    !Number.isInteger(breakItem.endMinute) ||
                    breakItem.startMinute < item.startMinute ||
                    breakItem.endMinute > item.endMinute ||
                    breakItem.startMinute >= breakItem.endMinute
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid schedule break time.",
                    });
                }
            }
        }

        await prisma.$transaction(async (tx) => {
            await tx.dentistSchedule.deleteMany({
                where: { dentistId, branchId },
            });

            for (const item of schedules) {
                await tx.dentistSchedule.create({
                    data: {
                        dentistId,
                        branchId,
                        dayOfWeek: item.dayOfWeek,
                        startMinute: item.startMinute,
                        endMinute: item.endMinute,
                        isActive: item.isActive !== false,
                        breaks: {
                            create: (item.breaks ?? []).map((breakItem: {
                                startMinute: number;
                                endMinute: number;
                                label?: string;
                            }) => ({
                                startMinute: breakItem.startMinute,
                                endMinute: breakItem.endMinute,
                                label: breakItem.label ?? null,
                            })),
                        },
                    },
                });
            }
        });

        await createAuditLog({
            req,
            action: `CMS_DENTIST_SCHEDULE_UPDATE:${dentistId}:${branchId}`,
            userId: res.locals.profile?.id,
        });

        return res.json({
            success: true,
            message: "Dentist schedule updated successfully.",
        });
    } catch (error) {
        console.error("CMS SCHEDULE UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update dentist schedule.",
        });
    }
});

// CLINIC CHAIRS
router.post("/branches/:id/chairs", async (req: Request, res: Response) => {
    try {
        const branchId = getId(req);
        const { name, code } = req.body;

        if (
            typeof name !== "string" || !name.trim() ||
            typeof code !== "string" || !code.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Chair name and code are required.",
            });
        }

        const branch = await prisma.branch.findUnique({ where: { id: branchId } });

        if (!branch) {
            return res.status(404).json({ success: false, message: "Branch not found." });
        }

        const chair = await prisma.clinicChair.create({
            data: {
                branchId,
                name: name.trim(),
                code: code.trim().toUpperCase(),
            },
        });

        await createAuditLog({
            req,
            action: `CMS_CHAIR_CREATE:${chair.id}`,
            userId: res.locals.profile?.id,
        });

        return res.status(201).json({ success: true, data: chair });
    } catch (error) {
        console.error("CMS CHAIR CREATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create chair. Check whether its code already exists in this branch.",
        });
    }
});

router.patch("/chairs/:id", async (req: Request, res: Response) => {
    try {
        const id = getId(req);
        const { name, code, isActive } = req.body;

        const existing = await prisma.clinicChair.findUnique({ where: { id } });

        if (!existing) {
            return res.status(404).json({ success: false, message: "Chair not found." });
        }

        const updated = await prisma.clinicChair.update({
            where: { id },
            data: {
                ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
                ...(typeof code === "string" && code.trim()
                    ? { code: code.trim().toUpperCase() }
                    : {}),
                ...(typeof isActive === "boolean" ? { isActive } : {}),
            },
        });

        await createAuditLog({
            req,
            action: `CMS_CHAIR_UPDATE:${id}`,
            userId: res.locals.profile?.id,
        });

        return res.json({ success: true, data: updated });
    } catch (error) {
        console.error("CMS CHAIR UPDATE ERROR:", error);
        return res.status(500).json({ success: false, message: "Failed to update chair." });
    }
});

export default router;
