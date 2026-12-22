"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const prisma_1 = __importDefault(require("../lib/prisma"));
const createAuditLog = async ({ req, action, userId, }) => {
    try {
        await prisma_1.default.auditLog.create({
            data: {
                userId: userId ?? null,
                action,
                ipAddress: req.ip ?? null,
                device: req.get("user-agent") ?? null,
            },
        });
    }
    catch (error) {
        console.error("AUDIT LOG ERROR:", error);
    }
};
exports.default = createAuditLog;
