
import { Request, Response, Router } from "express";
import supabase from "../lib/supabase";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import createAuditLog from "./audit";
import { createClient } from "@supabase/supabase-js";
import authorize from "../middleware/authorize";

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


// Patient - Send SMS OTP
router.post("/otp/send", async (req: Request, res: Response) => {
    try {
        const { phone } = req.body;

        if (typeof phone !== "string") {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid phone number.",
            });
        }

        const rawPhone = phone.trim();

        let normalizedPhone = rawPhone;

        if (/^01[3-9]\d{8}$/.test(rawPhone)) {
            normalizedPhone = `+88${rawPhone}`;
        } else if (/^\+8801[3-9]\d{8}$/.test(rawPhone)) {
            normalizedPhone = rawPhone;
        } else {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid Bangladeshi phone number.",
            });
        }

        // Check whether this phone belongs to an existing patient
        const patient = await prisma.user.findFirst({
            where: {
                phone: normalizedPhone,
                role: "Patient",
            },
            select: {
                id: true,
            },
        });

        // Keep the response generic to avoid revealing registered numbers
        if (!patient) {
            return res.status(200).json({
                success: true,
                message:
                    "If this number is registered, an OTP will be sent.",
            });
        }

        // Send OTP without creating a new Supabase Auth user
        const { error } = await supabase.auth.signInWithOtp({
            phone: normalizedPhone,
            options: {
                shouldCreateUser: false,
            },
        });

        if (error) {
            console.error("SUPABASE OTP ERROR:", error.message);

            return res.status(400).json({
                success: false,
                message: "Unable to send OTP. Please try again.",
            });
        }

        return res.status(200).json({
            success: true,
            message: "OTP sent successfully.",
        });
    } catch (error) {
        console.error("OTP SEND ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to send OTP.",
        });
    }
});



// Patient - Verify SMS OTP
router.post("/otp/verify", async (req: Request, res: Response) => {
    try {
        const { phone, token } = req.body;

        if (
            typeof phone !== "string" ||
            !/^\+?[0-9]{10,15}$/.test(phone.trim())
        ) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid phone number.",
            });
        }

        if (
            typeof token !== "string" ||
            !/^[0-9]{6}$/.test(token.trim())
        ) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid 6-digit OTP.",
            });
        }

        const normalizedPhone = phone.trim();

        const { data, error } = await supabase.auth.verifyOtp({
            phone: normalizedPhone,
            token: token.trim(),
            type: "sms",
        });

        if (error || !data.user || !data.session) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired OTP.",
            });
        }

        const user = await prisma.user.findUnique({
            where: {
                id: data.user.id,
            },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
            },
        });

        if (
            !user ||
            user.role !== "Patient" ||
            user.phone !== normalizedPhone
        ) {
            // Do not leave an authenticated session for an invalid profile
            await supabase.auth.signOut({ scope: "local" });

            return res.status(403).json({
                success: false,
                message: "Patient profile not found.",
            });
        }

        await createAuditLog({
            req,
            action: "PATIENT_OTP_LOGIN",
            userId: user.id,
        });

        return res.status(200).json({
            success: true,
            message: "OTP verification successful.",
            data: {
                user,
                session: data.session,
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


// Reset Password - Requires a valid authenticated recovery session
router.post(
    "/reset-password",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const { password } = req.body;

            // Strong password validation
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

            // Use the authenticated user's Supabase client
            const authClient = createUserSupabaseClient(
                res.locals.accessToken
            );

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

            // Revoke all active sessions after password reset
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
