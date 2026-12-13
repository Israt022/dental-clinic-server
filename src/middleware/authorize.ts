
import { Request, Response, NextFunction } from "express";
import { UserRole } from "../generated/prisma/client";

const authorize = (...allowedRoles: UserRole[]) => {
    return (
        req: Request,
        res: Response,
        next: NextFunction
    ) => {
        const user = res.locals.user;

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required.",
            });
        }

        const userRole = res.locals.userRole as UserRole | undefined;

        if (!userRole || !allowedRoles.includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to access this resource.",
            });
        }

        next();
    };
};

export default authorize;
