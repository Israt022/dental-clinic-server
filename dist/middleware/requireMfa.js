"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const supabase_1 = __importDefault(require("../lib/supabase"));
const STAFF_ROLES = ["Dentist", "Receptionist", "ClinicAdmin"];
const requireMfa = async (req, res, next) => {
    try {
        const accessToken = res.locals.accessToken;
        const authMethod = res.locals.authMethod;
        const userRole = res.locals.userRole;
        if (authMethod !== "SUPABASE" ||
            !STAFF_ROLES.includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: "Staff MFA authentication is required.",
            });
        }
        if (!accessToken) {
            return res.status(401).json({
                success: false,
                message: "Authentication token is required.",
            });
        }
        const { data, error } = await supabase_1.default.auth.getClaims(accessToken);
        if (error || !data?.claims) {
            return res.status(401).json({
                success: false,
                message: "Unable to verify authentication level.",
            });
        }
        if (data.claims.aal !== "aal2") {
            return res.status(403).json({
                success: false,
                message: "MFA verification is required.",
                code: "MFA_REQUIRED",
            });
        }
        return next();
    }
    catch (error) {
        console.error("MFA VERIFICATION ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "MFA verification failed.",
        });
    }
};
exports.default = requireMfa;
