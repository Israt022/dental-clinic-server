
import { Request, Response, Router } from "express";
import prisma from "../lib/prisma";
import bcrypt from "bcryptjs";

const router = Router();

// POST - Create User
router.post("/", async (req: Request, res: Response) => {
    try {
        const { name, email, password, role } = req.body;

        if (!name || !email || !password || !role) {
            return res.status(400).json({
                success: false,
                message: "Name, email, password, and role are required",
            });
        }

        if (!["Patient", "Dentist", "Admin"].includes(role)) {
            return res.status(400).json({
                success: false,
                message: "Invalid user role",
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const user = await prisma.user.create({
            data: {
                name,
                email,
                password: hashedPassword,
                role,
            },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                createdAt: true,
            },
        });

        return res.status(201).json({
            success: true,
            message: "User created successfully!",
            data: user,
        });

    } catch (error) {
        console.error("CREATE USER ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to create user!",
            error: error instanceof Error ? error.message : String(error),
        });
    }
});


// GET - All Users
router.get("/", async (req: Request, res: Response) => {
    try {
        const users = await prisma.user.findMany({
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                avatar: true,
                role: true,
                createdAt: true,
            },
        });

        return res.status(200).json({
            success: true,
            message: "Users retrieved successfully!",
            data: users,
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Failed to retrieve users!",
            error: error instanceof Error ? error.message : String(error),
        });
    }
});

export default router;
