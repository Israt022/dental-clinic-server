
import { Request } from "express";
import prisma from "../lib/prisma";

interface AuditLogParams {
    req: Request;
    action: string;
    userId?: string;
}

const createAuditLog = async ({
    req,
    action,
    userId,
}: AuditLogParams): Promise<void> => {
    try {
        await prisma.auditLog.create({
            data: {
                userId: userId ?? null,
                action,
                ipAddress: req.ip ?? null,
                device: req.get("user-agent") ?? null,
            },
        });
    } catch (error) {
        console.error("AUDIT LOG ERROR:", error);
    }
};

export default createAuditLog;
