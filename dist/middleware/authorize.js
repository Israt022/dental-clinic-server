"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const authorize = (...allowedRoles) => {
    return (req, res, next) => {
        const user = res.locals.user;
        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Authentication required.",
            });
        }
        const userRole = res.locals.userRole;
        if (!userRole || !allowedRoles.includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to access this resource.",
            });
        }
        next();
    };
};
exports.default = authorize;
