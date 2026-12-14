import { Request, Response, Router } from "express";
import supabase from "../lib/supabase";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import createAuditLog from "./audit";
import { createClient } from "@supabase/supabase-js";
import authorize from "../middleware/authorize";
import { randomInt, createHash, timingSafeEqual } from "crypto";
import { createPhoneOtpToken } from "../utils/phoneOtpToken";

const router = Router();


const createUserSupabaseClient = (accessToken?: string) => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY;

    if (!url || !key) {
        throw new Error("Supabase configuration is missing.");
    }

    return createClient(url, key, {
        auth: {
            autoRefreshToken: false,
            persistSession: false,
            detectSessionInUrl: false,
        },
        ...(accessToken
            ? {
                global: {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                    },
                },
            }
            : {}),
    });
};

const isStaffRole = (role: string) =>
    ["Dentist", "Receptionist", "ClinicAdmin"].includes(role);

// Patient Login - Email & Password
router.post("/login", async (req: Request, res: Response) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required.",
            });
        }

        const { data, error } = await supabase.auth.signInWithPassword({
            email,
            password,
        });

        if (error || !data.user || !data.session) {
            return res.status(401).json({
                success: false,
                message: error?.message || "Invalid login credentials.",
            });
        }

        const user = await prisma.user.findUnique({
            where: { id: data.user.id },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
            },
        });

        if (!user) {
            return res.status(403).json({
                success: false,
                message: "User profile not found.",
            });
        }

        if (user.role !== "Patient") {
            return res.status(403).json({
                success: false,
                message: "Please use the staff login portal.",
            });
        }

        await createAuditLog({
            req,
            action: "PATIENT_LOGIN",
            userId: user.id,
        });

        return res.status(200).json({
            success: true,
            message: "Login successful.",
            data: {
                user,
                session: data.session,
            },
        });
    } catch (error) {
        console.error("PATIENT LOGIN ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Login failed.",
        });
    }
});



const normalizePhone = (phone: unknown): string | null => {
    if (typeof phone !== "string") return null;

    const normalized = phone.trim();

    return /^\+[1-9]\d{7,14}$/.test(normalized)
        ? normalized
        : null;
};

const hashOtp = (phone: string, otp: string) =>
    createHash("sha256")
        .update(`${phone}:${otp}`)
        .digest("hex");

// Patient - Send Backend Generated OTP
router.post("/otp/send", async (req: Request, res: Response) => {
    try {
        const phone = normalizePhone(req.body.phone);

        if (!phone) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid international phone number.",
            });
        }

        const patient = await prisma.user.findFirst({
            where: { phone, role: "Patient" },
            select: { id: true },
        });

        if (!patient) {
            return res.status(200).json({
                success: true,
                message: "If this number is registered, an OTP will be available.",
            });
        }

        const now = new Date();

        // Remove previous unused OTPs for this phone
        await prisma.otpVerification.deleteMany({
            where: {
                phone,
                purpose: "LOGIN",
                consumedAt: null,
            },
        });

        const otp = randomInt(100000, 1000000).toString();

        await prisma.otpVerification.create({
            data: {
                phone,
                codeHash: hashOtp(phone, otp),
                purpose: "LOGIN",
                expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
            },
        });

        // Development only: show OTP in backend terminal
        if (process.env.NODE_ENV !== "production") {
            console.log(`[DEV OTP] ${phone}: ${otp}`);
        }

        return res.status(200).json({
            success: true,
            message: "If this number is registered, an OTP will be available.",
        });
    } catch (error) {
        console.error("OTP SEND ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to generate OTP.",
        });
    }
});


// Patient - Verify Backend Generated OTP
router.post("/otp/verify", async (req: Request, res: Response) => {
    try {
        const phone = normalizePhone(req.body.phone);
        const { token } = req.body;

        if (!phone) {
            return res.status(400).json({
                success: false,
                message: "Invalid phone number.",
            });
        }

        if (typeof token !== "string" || !/^\d{6}$/.test(token.trim())) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid 6-digit OTP.",
            });
        }

        const otpRecord = await prisma.otpVerification.findFirst({
            where: {
                phone,
                purpose: "LOGIN",
                consumedAt: null,
                expiresAt: { gt: new Date() },
                attempts: { lt: 5 },
            },
            orderBy: { createdAt: "desc" },
        });

        if (!otpRecord) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired OTP.",
            });
        }

        const submittedHash = Buffer.from(hashOtp(phone, token.trim()), "hex");
        const savedHash = Buffer.from(otpRecord.codeHash, "hex");

        const isValid =
            submittedHash.length === savedHash.length &&
            timingSafeEqual(submittedHash, savedHash);

        if (!isValid) {
            await prisma.otpVerification.update({
                where: { id: otpRecord.id },
                data: { attempts: { increment: 1 } },
            });

            return res.status(401).json({
                success: false,
                message: "Invalid or expired OTP.",
            });
        }

        // Consume OTP only once
        const consumed = await prisma.otpVerification.updateMany({
            where: {
                id: otpRecord.id,
                consumedAt: null,
                attempts: { lt: 5 },
                expiresAt: { gt: new Date() },
            },
            data: { consumedAt: new Date() },
        });

        if (consumed.count !== 1) {
            return res.status(401).json({
                success: false,
                message: "OTP has already been used or expired.",
            });
        }

        const user = await prisma.user.findFirst({
            where: {
                phone,
                role: "Patient",
            },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
            },
        });

        if (!user) {
            return res.status(403).json({
                success: false,
                message: "Patient profile not found.",
            });
        }
        // Link previous guest appointments to the verified patient
        const linkedAppointments = await prisma.appointment.updateMany({
            where: {
                patientId: null,
                guestPhone: user.phone,
            },
            data: {
                patientId: user.id,
            },
        });
        const accessToken = createPhoneOtpToken(user.id);

        await createAuditLog({
            req,
            action: "PATIENT_OTP_LOGIN",
            userId: user.id,
        });

        return res.status(200).json({
            success: true,
            message: "Phone OTP login successful.",
            data: {
                user,
                accessToken,
                tokenType: "Bearer",
                expiresIn: 86400,
            },
        });
    } catch (error) {
        console.error("OTP VERIFY ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "OTP verification failed.",
        });
    }
});



// Patient - Send Phone Verification OTP
router.post("/phone/send", authenticate, async (req: Request, res: Response) => {
    try {
        const { phone } = req.body;
        const profile = res.locals.profile;

        if (profile.role !== "Patient") {
            return res.status(403).json({
                success: false,
                message: "Only patients can verify phone numbers.",
            });
        }

        if (typeof phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(phone.trim())) {
            return res.status(400).json({
                success: false,
                message: "Phone number must be in international format, e.g. +8801XXXXXXXXX.",
            });
        }

        const normalizedPhone = phone.trim();

        if (profile.phone !== normalizedPhone) {
            return res.status(400).json({
                success: false,
                message: "Phone number must match your registered phone number.",
            });
        }

        const existingUser = await prisma.user.findFirst({
            where: {
                phone: normalizedPhone,
                id: { not: profile.id },
            },
        });

        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "This phone number is already associated with another account.",
            });
        }

        const authClient = createUserSupabaseClient(res.locals.accessToken);

        const { error } = await authClient.auth.updateUser({
            phone: normalizedPhone,
        });

        if (error) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        return res.status(200).json({
            success: true,
            message: "Phone verification OTP sent successfully.",
        });
    } catch (error) {
        console.error("PHONE OTP SEND ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to send phone verification OTP.",
        });
    }
});


// Patient - Verify Phone Number
router.post("/phone/verify", authenticate, async (req: Request, res: Response) => {
    try {
        const { phone, token } = req.body;
        const profile = res.locals.profile;

        if (profile.role !== "Patient") {
            return res.status(403).json({
                success: false,
                message: "Only patients can verify phone numbers.",
            });
        }

        if (
            typeof phone !== "string" ||
            !/^\+[1-9]\d{7,14}$/.test(phone.trim())
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid phone number.",
            });
        }

        if (
            typeof token !== "string" ||
            !/^\d{6}$/.test(token.trim())
        ) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid 6-digit OTP.",
            });
        }

        const normalizedPhone = phone.trim();

        if (profile.phone !== normalizedPhone) {
            return res.status(400).json({
                success: false,
                message: "Phone number does not match your registered number.",
            });
        }

        const authClient = createUserSupabaseClient(
            res.locals.accessToken
        );

        const { data, error } = await authClient.auth.verifyOtp({
            phone: normalizedPhone,
            token: token.trim(),
            type: "phone_change",
        });

        if (error || !data.user) {
            return res.status(400).json({
                success: false,
                message: "Invalid or expired OTP.",
            });
        }

        if (data.user.id !== profile.id || data.user.phone !== normalizedPhone) {
            return res.status(403).json({
                success: false,
                message: "Phone verification could not be confirmed.",
            });
        }

        await createAuditLog({
            req,
            action: "PATIENT_PHONE_VERIFIED",
            userId: profile.id,
        });

        return res.status(200).json({
            success: true,
            message: "Phone number verified successfully.",
        });
    } catch (error) {
        console.error("PHONE OTP VERIFY ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Phone verification failed.",
        });
    }
});

// Patient - Google OAuth URL
router.get("/google", async (req: Request, res: Response) => {
    try {
        const { data, error } = await supabase.auth.signInWithOAuth({
            provider: "google",
            options: {
                redirectTo: process.env.GOOGLE_AUTH_REDIRECT_URL,
            },
        });

        if (error) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        return res.status(200).json({
            success: true,
            data: {
                url: data.url,
            },
        });
    } catch (error) {
        console.error("GOOGLE AUTH ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Google authentication failed.",
        });
    }
});

// Forgot Password - Send Email Reset Link
router.post("/forgot-password", async (req: Request, res: Response) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({
                success: false,
                message: "Email is required.",
            });
        }

        const { error } = await supabase.auth.resetPasswordForEmail(email, {
            redirectTo: process.env.PASSWORD_RESET_REDIRECT_URL,
        });

        if (error) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        return res.status(200).json({
            success: true,
            message: "If the account exists, a password reset link has been sent.",
        });
    } catch (error) {
        console.error("FORGOT PASSWORD ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Password reset request failed.",
        });
    }
});



// Reset Password - Recovery Session Only
router.post(
    "/reset-password",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            // Reject custom phone OTP and other non-Supabase sessions.
            if (res.locals.authMethod !== "SUPABASE") {
                return res.status(403).json({
                    success: false,
                    message: "A valid password recovery session is required.",
                });
            }

            const accessToken = res.locals.accessToken;

            if (!accessToken) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication token is required.",
                });
            }

            // Verify the JWT and inspect its signed claims.
            const { data, error: claimsError } =
                await supabase.auth.getClaims(accessToken);

            if (claimsError || !data?.claims) {
                return res.status(401).json({
                    success: false,
                    message: "Unable to verify recovery session.",
                });
            }

            const claims = data.claims as Record<string, unknown>;

            console.log(
                "PASSWORD RESET AMR:",
                JSON.stringify(claims.amr)
            );

            // Ensure the verified token belongs to the authenticated profile.
            if (claims.sub !== res.locals.profile.id) {
                return res.status(403).json({
                    success: false,
                    message: "Recovery session does not match the user.",
                });
            }

            // Only allow a token issued through account recovery.
            const amr = claims.amr;

            const isRecoverySession =
                Array.isArray(amr) &&
                amr.some(
                    (item) =>
                        typeof item === "object" &&
                        item !== null &&
                        "method" in item &&
                        item.method === "recovery"
                );

            if (!isRecoverySession) {
                return res.status(403).json({
                    success: false,
                    message: "Password recovery verification is required.",
                    code: "RECOVERY_REQUIRED",
                });
            }

            // Password reset is for patient accounts only.
            if (res.locals.profile.role !== "Patient") {
                return res.status(403).json({
                    success: false,
                    message: "Only patient accounts can reset passwords here.",
                });
            }

            const { password } = req.body;

            const strongPasswordRegex =
                /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

            if (
                typeof password !== "string" ||
                !strongPasswordRegex.test(password)
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Password must be at least 8 characters and include uppercase, lowercase, number, and special character.",
                });
            }

            const authClient = createUserSupabaseClient(accessToken);

            const { error } = await authClient.auth.updateUser({
                password,
            });

            if (error) {
                return res.status(400).json({
                    success: false,
                    message: error.message,
                });
            }

            await createAuditLog({
                req,
                action: "PASSWORD_RESET",
                userId: res.locals.profile.id,
            });

            const { error: signOutError } =
                await authClient.auth.signOut({
                    scope: "global",
                });

            if (signOutError) {
                console.error(
                    "SESSION REVOCATION ERROR:",
                    signOutError
                );
            }

            return res.status(200).json({
                success: true,
                message:
                    "Password updated successfully. Please sign in again.",
            });
        } catch (error) {
            console.error("RESET PASSWORD ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Password reset failed.",
            });
        }
    }
);

/* STAFF LOGIN - EMAIL & PASSWORD + MFA CHALLENGE */
router.post("/staff/login", async (req: Request, res: Response) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required.",
            });
        }

        const authClient = createUserSupabaseClient();

        const { data, error } =
            await authClient.auth.signInWithPassword({
                email,
                password,
            });

        if (error || !data.user || !data.session) {
            return res.status(401).json({
                success: false,
                message: "Invalid login credentials.",
            });
        }

        const user = await prisma.user.findUnique({
            where: { id: data.user.id },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
            },
        });

        if (!user || !isStaffRole(user.role)) {
            return res.status(403).json({
                success: false,
                message: "Staff account not found.",
            });
        }

        const { data: factors, error: factorError } =
            await authClient.auth.mfa.listFactors();

        if (factorError) {
            return res.status(400).json({
                success: false,
                message: factorError.message,
            });
        }

        const verifiedFactor = factors.totp.find(
            (factor) => factor.status === "verified"
        );

        await createAuditLog({
            req,
            action: "STAFF_PASSWORD_LOGIN",
            userId: user.id,
        });

        if (!verifiedFactor) {
            return res.status(200).json({
                success: true,
                message: "MFA setup is required.",
                mfaSetupRequired: true,
                data: {
                    user,
                    session: data.session,
                },
            });
        }

        const { data: challenge, error: challengeError } =
            await authClient.auth.mfa.challenge({
                factorId: verifiedFactor.id,
            });

        if (challengeError) {
            return res.status(400).json({
                success: false,
                message: challengeError.message,
            });
        }

        return res.status(200).json({
            success: true,
            message: "MFA verification required.",
            mfaRequired: true,
            data: {
                user,
                factorId: verifiedFactor.id,
                challengeId: challenge.id,
                session: data.session,
            },
        });
    } catch (error) {
        console.error("STAFF LOGIN ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Staff login failed.",
        });
    }
});


/* STAFF MFA - ENROLL AUTHENTICATOR */
router.post(
    "/staff/mfa/enroll",
    authenticate,
    authorize("Dentist", "Receptionist", "ClinicAdmin"),
    async (req: Request, res: Response) => {
        try {
            const authClient = createUserSupabaseClient(
                res.locals.accessToken
            );

            const { data, error } =
                await authClient.auth.mfa.enroll({
                    factorType: "totp",
                    friendlyName: "Dental Clinic Staff Authenticator",
                });

            if (error) {
                return res.status(400).json({
                    success: false,
                    message: error.message,
                });
            }

            return res.status(200).json({
                success: true,
                message: "Scan the QR code with your authenticator app.",
                data: {
                    factorId: data.id,
                    qrCode: data.totp.qr_code,
                    secret: data.totp.secret,
                    uri: data.totp.uri,
                },
            });
        } catch (error) {
            console.error("MFA ENROLL ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "MFA enrollment failed.",
            });
        }
    }
);


/* STAFF MFA - VERIFY AUTHENTICATOR CODE */
router.post(
    "/staff/mfa/verify",
    authenticate,
    authorize("Dentist", "Receptionist", "ClinicAdmin"),
    async (req: Request, res: Response) => {
        try {
            const { factorId, challengeId, code } = req.body;

            if (!factorId || !code) {
                return res.status(400).json({
                    success: false,
                    message: "Factor ID and authenticator code are required.",
                });
            }

            const authClient = createUserSupabaseClient(
                res.locals.accessToken
            );

            let challengeIdToVerify = challengeId;

            // During initial enrollment, create a challenge first.
            if (!challengeIdToVerify) {
                const { data: challenge, error: challengeError } =
                    await authClient.auth.mfa.challenge({
                        factorId,
                    });

                if (challengeError) {
                    return res.status(400).json({
                        success: false,
                        message: challengeError.message,
                    });
                }

                challengeIdToVerify = challenge.id;
            }

            const { data, error } =
                await authClient.auth.mfa.verify({
                    factorId,
                    challengeId: challengeIdToVerify,
                    code,
                });

            if (error || !data.user || !data.access_token) {
                return res.status(401).json({
                    success: false,
                    message: error?.message || "Invalid MFA code.",
                });
            }

            await createAuditLog({
                req,
                action: "STAFF_MFA_VERIFIED",
                userId: res.locals.profile.id,
            });

            return res.status(200).json({
                success: true,
                message: "Staff MFA verification successful.",
                data: {
                    accessToken: data.access_token,
                    refreshToken: data.refresh_token,
                    tokenType: data.token_type,
                    expiresIn: data.expires_in,
                    user: data.user,
                },
            });
        } catch (error) {
            console.error("STAFF MFA VERIFY ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "MFA verification failed.",
            });
        }
    }
);


// Logout
router.post("/logout", authenticate, async (req: Request, res: Response) => {
    try {
        const authClient = createUserSupabaseClient(
            res.locals.accessToken
        );

        const { error } = await authClient.auth.signOut({
            scope: "local",
        });

        if (error) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        await createAuditLog({
            req,
            action: "USER_LOGOUT",
            userId: res.locals.profile.id,
        });

        return res.status(200).json({
            success: true,
            message: "Logged out successfully.",
        });
    } catch (error) {
        console.error("LOGOUT ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Logout failed.",
        });
    }
});

export default router;
