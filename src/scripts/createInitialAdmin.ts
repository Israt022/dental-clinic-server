
import "dotenv/config";
import supabaseAdmin from "../lib/supabaseAdmin";
import prisma from "../lib/prisma";

const createInitialAdmin = async () => {
    const email = process.env.INITIAL_ADMIN_EMAIL;
    const password = process.env.INITIAL_ADMIN_PASSWORD;
    const name = process.env.INITIAL_ADMIN_NAME;

    if (!email || !password || !name) {
        throw new Error("Initial admin environment variables are missing.");
    }

    const normalizedEmail = email.trim().toLowerCase();

    try {
        const existingAdmin = await prisma.user.findFirst({
            where: { role: "ClinicAdmin" },
        });

        if (existingAdmin) {
            throw new Error("A Clinic Admin already exists. Seed cancelled.");
        }

        const { data, error } =
            await supabaseAdmin.auth.admin.createUser({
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
            await prisma.user.create({
                data: {
                    id: data.user.id,
                    name,
                    email: normalizedEmail,
                    role: "ClinicAdmin",
                },
            });
        } catch (dbError) {
            // Roll back the Supabase account if Prisma creation fails.
            await supabaseAdmin.auth.admin.deleteUser(data.user.id);
            throw dbError;
        }

        console.log("Initial Clinic Admin created successfully.");
        console.log(`Admin email: ${normalizedEmail}`);
    } finally {
        await prisma.$disconnect();
    }
};

createInitialAdmin().catch((error) => {
    console.error("Initial admin creation failed:", error.message);
    process.exitCode = 1;
});
