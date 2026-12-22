"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const supabaseAdmin_1 = __importDefault(require("../lib/supabaseAdmin"));
const prisma_1 = __importDefault(require("../lib/prisma"));
const updateInitialAdmin = async () => {
    const newEmail = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
    const newPassword = process.env.INITIAL_ADMIN_PASSWORD;
    if (!newEmail || !newPassword) {
        throw new Error("New admin email or password is missing.");
    }
    try {
        const admin = await prisma_1.default.user.findFirst({
            where: { role: "ClinicAdmin" },
        });
        if (!admin) {
            throw new Error("Existing Clinic Admin not found.");
        }
        const emailExists = await prisma_1.default.user.findFirst({
            where: {
                email: newEmail,
                NOT: { id: admin.id },
            },
        });
        if (emailExists) {
            throw new Error("This email is already used by another user.");
        }
        const { data, error } = await supabaseAdmin_1.default.auth.admin.updateUserById(admin.id, {
            email: newEmail,
            password: newPassword,
            email_confirm: true,
        });
        if (error) {
            throw new Error(error.message);
        }
        if (!data.user) {
            throw new Error("Supabase Admin account update failed.");
        }
        await prisma_1.default.user.update({
            where: { id: admin.id },
            data: { email: newEmail },
        });
        console.log("Clinic Admin updated successfully.");
        console.log(`Updated email: ${newEmail}`);
    }
    finally {
        await prisma_1.default.$disconnect();
    }
};
updateInitialAdmin().catch((error) => {
    console.error("Admin update failed:", error.message);
    process.exitCode = 1;
});
