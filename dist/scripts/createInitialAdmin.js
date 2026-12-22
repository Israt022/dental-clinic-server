"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const supabaseAdmin_1 = __importDefault(require("../lib/supabaseAdmin"));
const prisma_1 = __importDefault(require("../lib/prisma"));
const createInitialAdmin = async () => {
    const email = process.env.INITIAL_ADMIN_EMAIL;
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    const name = process.env.INITIAL_ADMIN_NAME;
    if (!email || !password || !name) {
        throw new Error("Initial admin environment variables are missing.");
    }
    const normalizedEmail = email.trim().toLowerCase();
    try {
        const existingAdmin = await prisma_1.default.user.findFirst({
            where: { role: "ClinicAdmin" },
        });
        if (existingAdmin) {
            throw new Error("A Clinic Admin already exists. Seed cancelled.");
        }
        const { data, error } = await supabaseAdmin_1.default.auth.admin.createUser({
            email: normalizedEmail,
            password,
            email_confirm: true,
            user_metadata: { name },
        });
        if (error) {
            throw new Error(error.message);
        }
        if (!data.user) {
            throw new Error("Supabase did not return an admin user.");
        }
        try {
            await prisma_1.default.user.create({
                data: {
                    id: data.user.id,
                    name,
                    email: normalizedEmail,
                    role: "ClinicAdmin",
                },
            });
        }
        catch (dbError) {
            // Roll back the Supabase account if Prisma creation fails.
            await supabaseAdmin_1.default.auth.admin.deleteUser(data.user.id);
            throw dbError;
        }
        console.log("Initial Clinic Admin created successfully.");
        console.log(`Admin email: ${normalizedEmail}`);
    }
    finally {
        await prisma_1.default.$disconnect();
    }
};
createInitialAdmin().catch((error) => {
    console.error("Initial admin creation failed:", error.message);
    process.exitCode = 1;
});
