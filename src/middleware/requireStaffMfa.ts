import { Request, Response, NextFunction } from "express";
import supabase from "../lib/supabase";

const STAFF_ROLES = ["Dentist", "Receptionist", "ClinicAdmin"];

const requireStaffMfa = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    try {
        const authMethod = res.locals.authMethod;
        const userRole = res.locals.userRole;
        const token = res.locals.accessToken;

        // Staff must authenticate through Supabase.
        if (
            authMethod !== "SUPABASE" ||
            !STAFF_ROLES.includes(userRole)
        ) {
            return res.status(403).json({
                success: false,
                message: "Staff MFA authentication is required.",
            });
        }

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Authentication token is missing.",
            });
        }

        // Verify the JWT and read its signed AAL claim.
        const { data, error } = await supabase.auth.getClaims(token);

        if (error || !data?.claims) {
            return res.status(401).json({
                success: false,
                message: "Unable to verify staff authentication level.",
            });
        }

        const claims = data.claims as Record<string, unknown>;

        if (claims.aal !== "aal2") {
            return res.status(403).json({
                success: false,
                message: "MFA verification is required to access this resource.",
                code: "MFA_REQUIRED",
            });
        }

        return next();
    } catch (error) {
        console.error("STAFF MFA VERIFICATION ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Staff MFA verification failed.",
        });
    }
};

export default requireStaffMfa;