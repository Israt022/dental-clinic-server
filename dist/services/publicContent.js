"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = __importDefault(require("../lib/prisma"));
const router = (0, express_1.Router)();
// Public: Published blog posts only
router.get("/blog", async (_req, res) => {
    try {
        const posts = await prisma_1.default.blogPost.findMany({
            where: { isPublished: true },
            orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
        });
        return res.status(200).json({ success: true, data: posts });
    }
    catch (error) {
        console.error("PUBLIC BLOG FETCH ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch published blog posts.",
        });
    }
});
// Public: Active homepage hero banners ordered by displayOrder
router.get("/hero", async (_req, res) => {
    try {
        const banners = await prisma_1.default.heroBanner.findMany({
            where: { isActive: true },
            orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        });
        return res.status(200).json({ success: true, data: banners });
    }
    catch (error) {
        console.error("PUBLIC HERO FETCH ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch active hero banners.",
        });
    }
});
// Public: Active dental services for treatments directory
router.get("/services", async (_req, res) => {
    try {
        const services = await prisma_1.default.dentalService.findMany({
            where: { isActive: true },
            orderBy: [{ createdAt: "desc" }],
        });
        return res.status(200).json({
            success: true,
            data: services,
        });
    }
    catch (error) {
        console.error("PUBLIC SERVICES FETCH ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch active dental services.",
        });
    }
});
// Public: Active clinical FAQs ordered by displayOrder
router.get("/faqs", async (_req, res) => {
    try {
        const faqs = await prisma_1.default.faqItem.findMany({
            where: { isActive: true },
            orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        });
        return res.status(200).json({ success: true, data: faqs });
    }
    catch (error) {
        console.error("PUBLIC FAQ FETCH ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch active FAQs.",
        });
    }
});
exports.default = router;
