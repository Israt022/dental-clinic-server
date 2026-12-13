import { Request, Response, NextFunction } from "express";
import supabase from "../lib/supabase";
import prisma from "../lib/prisma";
import { verifyPhoneOtpToken } from "../utils/phoneOtpToken";

const authenticate = async (
    req: Request,
    res: Response,
    next: NextFunction
) => {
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

        let userId: string;
        let authUser: any;

        try {
            const payload = verifyPhoneOtpToken(token);

            if (payload.authMethod !== "PHONE_OTP") {
                throw new Error("Invalid token type.");
            }

            userId = payload.userId;
            authUser = { id: userId };
            res.locals.authMethod = "PHONE_OTP";
        } catch {
            const { data, error } = await supabase.auth.getUser(token);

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

        const user = await prisma.user.findUnique({
            where: { id: userId },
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

        res.locals.user = authUser;
        res.locals.profile = user;
        res.locals.userRole = user.role;
        res.locals.accessToken = token;

        return next();
    } catch (error) {
        console.error("AUTHENTICATION ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Authentication verification failed.",
        });
    }
};

export default authenticate;
