"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const supabase_1 = __importDefault(require("../lib/supabase"));
const prisma_1 = __importDefault(require("../lib/prisma"));
const phoneOtpToken_1 = require("../utils/phoneOtpToken");
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const authenticate = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Authentication token is required.",
            });
        }
        const token = authHeader.split(" ")[1];
        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Invalid authentication token.",
            });
        }
        let userId;
        let authUser;
        const decoded = jsonwebtoken_1.default.decode(token);
        if (decoded &&
            typeof decoded !== "string" &&
            decoded.authMethod === "PHONE_OTP") {
            let payload;
            try {
                payload = (0, phoneOtpToken_1.verifyPhoneOtpToken)(token);
            }
            catch {
                return res.status(401).json({
                    success: false,
                    message: "Invalid or expired Phone OTP token.",
                });
            }
            if (!payload.jti || !payload.userId) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid Phone OTP token.",
                });
            }
            const activeSession = await prisma_1.default.phoneOtpSession.findFirst({
                where: {
                    jti: payload.jti,
                    userId: payload.userId,
                    revokedAt: null,
                    expiresAt: { gt: new Date() },
                },
            });
            if (!activeSession) {
                return res.status(401).json({
                    success: false,
                    message: "Session expired or revoked. Please login again.",
                });
            }
            userId = payload.userId;
            authUser = { id: userId };
            res.locals.authMethod = "PHONE_OTP";
            res.locals.phoneOtpSessionId = activeSession.id;
        }
        else {
            const { data, error } = await supabase_1.default.auth.getUser(token);
            if (error || !data.user) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid or expired authentication token.",
                });
            }
            userId = data.user.id;
            authUser = data.user;
            res.locals.authMethod = "SUPABASE";
        }
        const user = await prisma_1.default.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
                isActive: true,
            },
        });
        if (!user) {
            return res.status(403).json({
                success: false,
                message: "User profile not found.",
            });
        }
        if (!user.isActive) {
            return res.status(403).json({
                success: false,
                message: "Your account has been deactivated. Please contact the clinic administrator.",
            });
        }
        res.locals.user = authUser;
        const { isActive, ...profile } = user;
        res.locals.profile = profile;
        res.locals.userRole = user.role;
        res.locals.accessToken = token;
        return next();
    }
    catch (error) {
        console.error("AUTHENTICATION ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Authentication verification failed.",
        });
    }
};
exports.default = authenticate;
