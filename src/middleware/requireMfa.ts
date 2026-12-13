import { Request, Response, NextFunction } from "express";
import { createClient } from "@supabase/supabase-js";

const requireMfa = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const accessToken = res.locals.accessToken;

        if (!accessToken) {
            return res.status(401).json({
                success: false,
                message: "Authentication token is required.",
            });
        }

        const supabaseUrl = process.env.SUPABASE_URL;
        const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;

        if (!supabaseUrl || !supabaseKey) {
            throw new Error("Supabase configuration is missing.");
        }

        const authClient = createClient(
            supabaseUrl,
            supabaseKey,
            {
                global: {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                    },
                },
                auth: {
                    autoRefreshToken: false,
                    persistSession: false,
                    detectSessionInUrl: false,
                },
            }
        );

        const { data, error } =
            await authClient.auth.mfa.getAuthenticatorAssuranceLevel();

        if (error) {
            return res.status(401).json({
                success: false,
                message: "Unable to verify MFA status.",
            });
        }

        if (data.currentLevel !== "aal2") {
            return res.status(403).json({
                success: false,
                message: "MFA verification is required.",
                mfaRequired: true,
            });
        }

        next();
    } catch (error) {
        console.error("MFA VERIFICATION ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "MFA verification failed.",
        });
    }
};

export default requireMfa;