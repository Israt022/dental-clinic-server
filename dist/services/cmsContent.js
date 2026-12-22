"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const auth_1 = __importDefault(require("../middleware/auth"));
const authorize_1 = __importDefault(require("../middleware/authorize"));
const requireMfa_1 = __importDefault(require("../middleware/requireMfa"));
const prisma_1 = __importDefault(require("../lib/prisma"));
const audit_1 = __importDefault(require("../services/audit"));
const cloudinary_1 = require("../lib/cloudinary");
const router = (0, express_1.Router)();
const upload = (0, multer_1.default)({
    storage: multer_1.default.memoryStorage(),
    limits: { fileSize: cloudinary_1.MAX_CMS_IMAGE_BYTES },
});
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function getParamId(req) {
    return Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
}
function isValidImagePath(value) {
    return (typeof value === "string" &&
        value.trim().length > 0 &&
        (value.trim().startsWith("/") || value.trim().startsWith("https://")));
}
// Guard every Admin CMS Content route
router.use(auth_1.default, (0, authorize_1.default)("ClinicAdmin"), requireMfa_1.default);
// ============================================================================
// 1. CLOUDINARY IMAGE UPLOAD (Blog & Hero)
// ============================================================================
router.post("/upload", upload.single("image"), async (req, res) => {
    try {
        const folderKey = typeof req.body?.folder === "string" ? req.body.folder : "";
        const folderMap = {
            blog: "dental-clinic/blog",
            hero: "dental-clinic/hero",
        };
        const targetFolder = folderMap[folderKey];
        if (!targetFolder) {
            return res.status(400).json({
                success: false,
                message: "Invalid upload folder. Must be 'blog' or 'hero'.",
            });
        }
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Image file is required.",
            });
        }
        const validationError = (0, cloudinary_1.validateCmsImageFile)(req.file);
        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError,
            });
        }
        const uploaded = await (0, cloudinary_1.uploadImageBufferToCloudinary)({
            buffer: req.file.buffer,
            folder: targetFolder,
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_MEDIA_UPLOAD:${targetFolder}:${uploaded.publicId}`,
            userId: res.locals.profile?.id,
        });
        return res.status(201).json({
            success: true,
            message: "Image uploaded successfully.",
            data: uploaded,
        });
    }
    catch (error) {
        console.error("CMS IMAGE UPLOAD ERROR:", error);
        return res.status(500).json({
            success: false,
            message: error instanceof Error
                ? error.message
                : "Failed to upload image.",
        });
    }
});
// ============================================================================
// 2. BLOG POSTS MANAGEMENT
// ============================================================================
router.get("/blog", async (req, res) => {
    try {
        const search = typeof req.query.search === "string"
            ? req.query.search.trim()
            : "";
        const status = typeof req.query.status === "string" ? req.query.status : "All";
        const posts = await prisma_1.default.blogPost.findMany({
            where: {
                ...(status === "Published"
                    ? { isPublished: true }
                    : status === "Draft"
                        ? { isPublished: false }
                        : {}),
                ...(search
                    ? {
                        OR: [
                            {
                                title: {
                                    contains: search,
                                    mode: "insensitive",
                                },
                            },
                            {
                                category: {
                                    contains: search,
                                    mode: "insensitive",
                                },
                            },
                            {
                                authorName: {
                                    contains: search,
                                    mode: "insensitive",
                                },
                            },
                        ],
                    }
                    : {}),
            },
            orderBy: [{ createdAt: "desc" }],
        });
        return res.status(200).json({ success: true, data: posts });
    }
    catch (error) {
        console.error("CMS BLOG LIST ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch blog posts.",
        });
    }
});
router.post("/blog", async (req, res) => {
    try {
        const { title, slug, category, authorName, authorId, excerpt, content, coverImageUrl, coverImagePublicId, readTimeMins, isPublished, } = req.body;
        if (typeof title !== "string" ||
            !title.trim() ||
            typeof slug !== "string" ||
            !slug.trim() ||
            typeof category !== "string" ||
            !category.trim() ||
            typeof authorName !== "string" ||
            !authorName.trim() ||
            typeof excerpt !== "string" ||
            !excerpt.trim() ||
            typeof content !== "string" ||
            !content.trim() ||
            !isValidImagePath(coverImageUrl)) {
            return res.status(400).json({
                success: false,
                message: "Valid title, slug, category, authorName, excerpt, content, and coverImageUrl are required.",
            });
        }
        const normalizedSlug = slug.trim().toLowerCase();
        const existing = await prisma_1.default.blogPost.findUnique({
            where: { slug: normalizedSlug },
        });
        if (existing) {
            return res.status(409).json({
                success: false,
                message: "A blog post with this slug already exists.",
            });
        }
        const publishFlag = Boolean(isPublished);
        const parsedReadTime = typeof readTimeMins === "number" && readTimeMins >= 1
            ? Math.round(readTimeMins)
            : 4;
        const created = await prisma_1.default.blogPost.create({
            data: {
                title: title.trim(),
                slug: normalizedSlug,
                category: category.trim(),
                authorName: authorName.trim(),
                authorId: typeof authorId === "string" && authorId.trim()
                    ? authorId.trim()
                    : null,
                excerpt: excerpt.trim(),
                content: content.trim(),
                coverImageUrl: coverImageUrl.trim(),
                coverImagePublicId: typeof coverImagePublicId === "string" &&
                    coverImagePublicId.trim()
                    ? coverImagePublicId.trim()
                    : null,
                readTimeMins: parsedReadTime,
                isPublished: publishFlag,
                publishedAt: publishFlag ? new Date() : null,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_BLOG_CREATE:${created.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(201).json({
            success: true,
            message: "Blog post created successfully.",
            data: created,
        });
    }
    catch (error) {
        console.error("CMS BLOG CREATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create blog post.",
        });
    }
});
router.patch("/blog/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid blog post ID is required.",
            });
        }
        const existing = await prisma_1.default.blogPost.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Blog post not found.",
            });
        }
        const { title, slug, category, authorName, excerpt, content, coverImageUrl, coverImagePublicId, readTimeMins, isPublished, } = req.body;
        const nextSlug = typeof slug === "string" && slug.trim()
            ? slug.trim().toLowerCase()
            : existing.slug;
        if (nextSlug !== existing.slug) {
            const conflict = await prisma_1.default.blogPost.findUnique({
                where: { slug: nextSlug },
            });
            if (conflict) {
                return res.status(409).json({
                    success: false,
                    message: "Another blog post already uses this slug.",
                });
            }
        }
        if (coverImageUrl !== undefined && !isValidImagePath(coverImageUrl)) {
            return res.status(400).json({
                success: false,
                message: "Invalid coverImageUrl.",
            });
        }
        const nextPublished = typeof isPublished === "boolean"
            ? isPublished
            : existing.isPublished;
        const nextPublicId = coverImagePublicId !== undefined
            ? typeof coverImagePublicId === "string" &&
                coverImagePublicId.trim()
                ? coverImagePublicId.trim()
                : null
            : existing.coverImagePublicId;
        const updated = await prisma_1.default.blogPost.update({
            where: { id },
            data: {
                title: typeof title === "string" && title.trim()
                    ? title.trim()
                    : existing.title,
                slug: nextSlug,
                category: typeof category === "string" && category.trim()
                    ? category.trim()
                    : existing.category,
                authorName: typeof authorName === "string" && authorName.trim()
                    ? authorName.trim()
                    : existing.authorName,
                excerpt: typeof excerpt === "string" && excerpt.trim()
                    ? excerpt.trim()
                    : existing.excerpt,
                content: typeof content === "string" && content.trim()
                    ? content.trim()
                    : existing.content,
                coverImageUrl: typeof coverImageUrl === "string"
                    ? coverImageUrl.trim()
                    : existing.coverImageUrl,
                coverImagePublicId: nextPublicId,
                readTimeMins: typeof readTimeMins === "number" && readTimeMins >= 1
                    ? Math.round(readTimeMins)
                    : existing.readTimeMins,
                isPublished: nextPublished,
                publishedAt: nextPublished && !existing.publishedAt
                    ? new Date()
                    : existing.publishedAt,
            },
        });
        // Clean up previous Cloudinary image safely after DB update succeeds
        if (existing.coverImagePublicId &&
            existing.coverImagePublicId !== nextPublicId) {
            await (0, cloudinary_1.deleteCloudinaryAsset)(existing.coverImagePublicId);
        }
        await (0, audit_1.default)({
            req,
            action: `CMS_BLOG_UPDATE:${updated.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "Blog post updated successfully.",
            data: updated,
        });
    }
    catch (error) {
        console.error("CMS BLOG UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update blog post.",
        });
    }
});
router.patch("/blog/:id/publish", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid blog post ID is required.",
            });
        }
        const { isPublished } = req.body;
        if (typeof isPublished !== "boolean") {
            return res.status(400).json({
                success: false,
                message: "isPublished boolean is required.",
            });
        }
        const existing = await prisma_1.default.blogPost.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Blog post not found.",
            });
        }
        const updated = await prisma_1.default.blogPost.update({
            where: { id },
            data: {
                isPublished,
                publishedAt: isPublished && !existing.publishedAt
                    ? new Date()
                    : existing.publishedAt,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_BLOG_PUBLISH_TOGGLE:${updated.id}:${isPublished}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: `Blog post ${isPublished ? "published" : "unpublished"} successfully.`,
            data: updated,
        });
    }
    catch (error) {
        console.error("CMS BLOG PUBLISH ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update publish status.",
        });
    }
});
router.delete("/blog/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid blog post ID is required.",
            });
        }
        const existing = await prisma_1.default.blogPost.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Blog post not found.",
            });
        }
        await prisma_1.default.blogPost.delete({ where: { id } });
        if (existing.coverImagePublicId) {
            await (0, cloudinary_1.deleteCloudinaryAsset)(existing.coverImagePublicId);
        }
        await (0, audit_1.default)({
            req,
            action: `CMS_BLOG_DELETE:${id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "Blog post deleted successfully.",
        });
    }
    catch (error) {
        console.error("CMS BLOG DELETE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete blog post.",
        });
    }
});
// 3. HOMEPAGE HERO BANNERS MANAGEMENT
router.get("/hero", async (req, res) => {
    try {
        const banners = await prisma_1.default.heroBanner.findMany({
            orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        });
        return res.status(200).json({ success: true, data: banners });
    }
    catch (error) {
        console.error("CMS HERO LIST ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch hero banners.",
        });
    }
});
router.post("/hero", async (req, res) => {
    try {
        const { heading, description, imageUrl, imagePublicId, ctaLabel, ctaLink, displayOrder, isActive, } = req.body;
        if (typeof heading !== "string" ||
            !heading.trim() ||
            typeof description !== "string" ||
            !description.trim() ||
            !isValidImagePath(imageUrl) ||
            typeof ctaLabel !== "string" ||
            !ctaLabel.trim() ||
            typeof ctaLink !== "string" ||
            (!ctaLink.trim().startsWith("/") &&
                !ctaLink.trim().startsWith("https://"))) {
            return res.status(400).json({
                success: false,
                message: "Valid heading, description, imageUrl, ctaLabel, and ctaLink are required.",
            });
        }
        const created = await prisma_1.default.heroBanner.create({
            data: {
                heading: heading.trim(),
                description: description.trim(),
                imageUrl: imageUrl.trim(),
                imagePublicId: typeof imagePublicId === "string" && imagePublicId.trim()
                    ? imagePublicId.trim()
                    : null,
                ctaLabel: ctaLabel.trim(),
                ctaLink: ctaLink.trim(),
                displayOrder: typeof displayOrder === "number" && displayOrder >= 1
                    ? Math.round(displayOrder)
                    : 1,
                isActive: typeof isActive === "boolean" ? isActive : true,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_HERO_CREATE:${created.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(201).json({
            success: true,
            message: "Hero banner created successfully.",
            data: created,
        });
    }
    catch (error) {
        console.error("CMS HERO CREATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create hero banner.",
        });
    }
});
router.patch("/hero/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid hero banner ID is required.",
            });
        }
        const existing = await prisma_1.default.heroBanner.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Hero banner not found.",
            });
        }
        const { heading, description, imageUrl, imagePublicId, ctaLabel, ctaLink, displayOrder, isActive, } = req.body;
        if (imageUrl !== undefined && !isValidImagePath(imageUrl)) {
            return res.status(400).json({
                success: false,
                message: "Invalid imageUrl.",
            });
        }
        const nextPublicId = imagePublicId !== undefined
            ? typeof imagePublicId === "string" && imagePublicId.trim()
                ? imagePublicId.trim()
                : null
            : existing.imagePublicId;
        const updated = await prisma_1.default.heroBanner.update({
            where: { id },
            data: {
                heading: typeof heading === "string" && heading.trim()
                    ? heading.trim()
                    : existing.heading,
                description: typeof description === "string" && description.trim()
                    ? description.trim()
                    : existing.description,
                imageUrl: typeof imageUrl === "string"
                    ? imageUrl.trim()
                    : existing.imageUrl,
                imagePublicId: nextPublicId,
                ctaLabel: typeof ctaLabel === "string" && ctaLabel.trim()
                    ? ctaLabel.trim()
                    : existing.ctaLabel,
                ctaLink: typeof ctaLink === "string" && ctaLink.trim()
                    ? ctaLink.trim()
                    : existing.ctaLink,
                displayOrder: typeof displayOrder === "number" && displayOrder >= 1
                    ? Math.round(displayOrder)
                    : existing.displayOrder,
                isActive: typeof isActive === "boolean"
                    ? isActive
                    : existing.isActive,
            },
        });
        if (existing.imagePublicId && existing.imagePublicId !== nextPublicId) {
            await (0, cloudinary_1.deleteCloudinaryAsset)(existing.imagePublicId);
        }
        await (0, audit_1.default)({
            req,
            action: `CMS_HERO_UPDATE:${updated.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "Hero banner updated successfully.",
            data: updated,
        });
    }
    catch (error) {
        console.error("CMS HERO UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update hero banner.",
        });
    }
});
router.delete("/hero/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid hero banner ID is required.",
            });
        }
        const existing = await prisma_1.default.heroBanner.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Hero banner not found.",
            });
        }
        await prisma_1.default.heroBanner.delete({ where: { id } });
        if (existing.imagePublicId) {
            await (0, cloudinary_1.deleteCloudinaryAsset)(existing.imagePublicId);
        }
        await (0, audit_1.default)({
            req,
            action: `CMS_HERO_DELETE:${id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "Hero banner deleted successfully.",
        });
    }
    catch (error) {
        console.error("CMS HERO DELETE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete hero banner.",
        });
    }
});
// 4. CLINICAL FAQS MANAGEMENT
router.get("/faqs", async (req, res) => {
    try {
        const faqs = await prisma_1.default.faqItem.findMany({
            orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        });
        return res.status(200).json({ success: true, data: faqs });
    }
    catch (error) {
        console.error("CMS FAQ LIST ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch FAQs.",
        });
    }
});
router.post("/faqs", async (req, res) => {
    try {
        const { question, answer, category, displayOrder, isActive } = req.body;
        if (typeof question !== "string" ||
            !question.trim() ||
            typeof answer !== "string" ||
            !answer.trim() ||
            typeof category !== "string" ||
            !category.trim()) {
            return res.status(400).json({
                success: false,
                message: "Question, answer, and category are required.",
            });
        }
        const normalizedQuestion = question.trim();
        const existing = await prisma_1.default.faqItem.findUnique({
            where: { question: normalizedQuestion },
        });
        if (existing) {
            return res.status(409).json({
                success: false,
                message: "An FAQ with this question already exists.",
            });
        }
        const created = await prisma_1.default.faqItem.create({
            data: {
                question: normalizedQuestion,
                answer: answer.trim(),
                category: category.trim(),
                displayOrder: typeof displayOrder === "number" && displayOrder >= 1
                    ? Math.round(displayOrder)
                    : 1,
                isActive: typeof isActive === "boolean" ? isActive : true,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_FAQ_CREATE:${created.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(201).json({
            success: true,
            message: "FAQ created successfully.",
            data: created,
        });
    }
    catch (error) {
        console.error("CMS FAQ CREATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create FAQ.",
        });
    }
});
router.patch("/faqs/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid FAQ ID is required.",
            });
        }
        const existing = await prisma_1.default.faqItem.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "FAQ not found.",
            });
        }
        const { question, answer, category, displayOrder, isActive } = req.body;
        const nextQuestion = typeof question === "string" && question.trim()
            ? question.trim()
            : existing.question;
        if (nextQuestion !== existing.question) {
            const conflict = await prisma_1.default.faqItem.findUnique({
                where: { question: nextQuestion },
            });
            if (conflict) {
                return res.status(409).json({
                    success: false,
                    message: "Another FAQ already uses this question.",
                });
            }
        }
        const updated = await prisma_1.default.faqItem.update({
            where: { id },
            data: {
                question: nextQuestion,
                answer: typeof answer === "string" && answer.trim()
                    ? answer.trim()
                    : existing.answer,
                category: typeof category === "string" && category.trim()
                    ? category.trim()
                    : existing.category,
                displayOrder: typeof displayOrder === "number" && displayOrder >= 1
                    ? Math.round(displayOrder)
                    : existing.displayOrder,
                isActive: typeof isActive === "boolean"
                    ? isActive
                    : existing.isActive,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_FAQ_UPDATE:${updated.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "FAQ updated successfully.",
            data: updated,
        });
    }
    catch (error) {
        console.error("CMS FAQ UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update FAQ.",
        });
    }
});
router.delete("/faqs/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid FAQ ID is required.",
            });
        }
        const existing = await prisma_1.default.faqItem.findUnique({ where: { id } });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "FAQ not found.",
            });
        }
        await prisma_1.default.faqItem.delete({ where: { id } });
        await (0, audit_1.default)({
            req,
            action: `CMS_FAQ_DELETE:${id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "FAQ deleted successfully.",
        });
    }
    catch (error) {
        console.error("CMS FAQ DELETE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete FAQ.",
        });
    }
});
// 5. DENTAL SERVICES & PRICING MANAGEMENT
router.get("/services", async (req, res) => {
    try {
        const search = typeof req.query.search === "string"
            ? req.query.search.trim()
            : "";
        const category = typeof req.query.category === "string"
            ? req.query.category.trim()
            : "";
        const status = typeof req.query.status === "string" ? req.query.status : "All";
        const services = await prisma_1.default.dentalService.findMany({
            where: {
                ...(status === "Active" ? { isActive: true } : {}),
                ...(status === "Inactive" ? { isActive: false } : {}),
                ...(category && category !== "All" ? { category } : {}),
                ...(search
                    ? {
                        OR: [
                            { name: { contains: search, mode: "insensitive" } },
                            { category: { contains: search, mode: "insensitive" } },
                            { slug: { contains: search, mode: "insensitive" } },
                        ],
                    }
                    : {}),
            },
            orderBy: [{ createdAt: "desc" }],
        });
        return res.status(200).json({ success: true, data: services });
    }
    catch (error) {
        console.error("CMS SERVICES LIST ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch dental services.",
        });
    }
});
router.post("/services", async (req, res) => {
    try {
        const { name, slug, category, shortDescription, overview, anesthesiaNote, durationMins, bufferMins, basePrice, depositAmount, iconName, isActive, isCalculatorEnabled, symptoms, steps, faqs, contraindications, calculatorMeta, postOpSummary, } = req.body;
        if (typeof name !== "string" || !name.trim() ||
            typeof slug !== "string" || !slug.trim() ||
            typeof category !== "string" || !category.trim() ||
            typeof shortDescription !== "string" || !shortDescription.trim() ||
            typeof overview !== "string" || !overview.trim() ||
            !Number.isInteger(durationMins) || durationMins <= 0 ||
            !Number.isFinite(Number(basePrice)) || Number(basePrice) < 0 ||
            (bufferMins !== undefined &&
                (!Number.isInteger(bufferMins) || bufferMins < 0)) ||
            (depositAmount !== undefined &&
                (!Number.isFinite(Number(depositAmount)) || Number(depositAmount) < 0))) {
            return res.status(400).json({
                success: false,
                message: "Please provide valid service details, duration, and pricing.",
            });
        }
        const normalizedSlug = slug.trim().toLowerCase();
        const existing = await prisma_1.default.dentalService.findUnique({
            where: { slug: normalizedSlug },
        });
        if (existing) {
            return res.status(409).json({
                success: false,
                message: "A service with this slug already exists.",
            });
        }
        const created = await prisma_1.default.dentalService.create({
            data: {
                name: name.trim(),
                slug: normalizedSlug,
                category: category.trim(),
                shortDescription: shortDescription.trim(),
                overview: overview.trim(),
                anesthesiaNote: typeof anesthesiaNote === "string" ? anesthesiaNote.trim() || null : null,
                durationMins,
                bufferMins: bufferMins ?? 0,
                basePrice: Number(basePrice),
                depositAmount: Number(depositAmount ?? 0),
                iconName: typeof iconName === "string" ? iconName.trim() || null : null,
                isActive: typeof isActive === "boolean" ? isActive : true,
                isCalculatorEnabled: typeof isCalculatorEnabled === "boolean"
                    ? isCalculatorEnabled
                    : true,
                symptoms: Array.isArray(symptoms) ? symptoms : [],
                steps: Array.isArray(steps) ? steps : [],
                faqs: Array.isArray(faqs) ? faqs : [],
                contraindications: Array.isArray(contraindications)
                    ? contraindications
                    : [],
                ...(calculatorMeta && typeof calculatorMeta === "object"
                    ? { calculatorMeta: calculatorMeta }
                    : {}),
                postOpSummary: typeof postOpSummary === "string"
                    ? postOpSummary.trim() || null
                    : null,
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_SERVICE_CREATE:${created.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(201).json({
            success: true,
            message: "Dental service created successfully.",
            data: created,
        });
    }
    catch (error) {
        console.error("CMS SERVICE CREATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create dental service.",
        });
    }
});
router.patch("/services/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid service ID is required.",
            });
        }
        const existing = await prisma_1.default.dentalService.findUnique({
            where: { id },
        });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Dental service not found.",
            });
        }
        const body = req.body;
        const nextSlug = typeof body.slug === "string" && body.slug.trim()
            ? body.slug.trim().toLowerCase()
            : existing.slug;
        if (nextSlug !== existing.slug) {
            const conflict = await prisma_1.default.dentalService.findUnique({
                where: { slug: nextSlug },
            });
            if (conflict) {
                return res.status(409).json({
                    success: false,
                    message: "Another service already uses this slug.",
                });
            }
        }
        if (body.durationMins !== undefined &&
            (!Number.isInteger(body.durationMins) || body.durationMins <= 0)) {
            return res.status(400).json({
                success: false,
                message: "durationMins must be a positive integer.",
            });
        }
        if (body.bufferMins !== undefined &&
            (!Number.isInteger(body.bufferMins) || body.bufferMins < 0)) {
            return res.status(400).json({
                success: false,
                message: "bufferMins must be a non-negative integer.",
            });
        }
        if (body.basePrice !== undefined &&
            (!Number.isFinite(Number(body.basePrice)) || Number(body.basePrice) < 0)) {
            return res.status(400).json({
                success: false,
                message: "Invalid base price.",
            });
        }
        if (body.depositAmount !== undefined &&
            (!Number.isFinite(Number(body.depositAmount)) || Number(body.depositAmount) < 0)) {
            return res.status(400).json({
                success: false,
                message: "Invalid deposit amount.",
            });
        }
        const updated = await prisma_1.default.dentalService.update({
            where: { id },
            data: {
                ...(typeof body.name === "string" && body.name.trim()
                    ? { name: body.name.trim() }
                    : {}),
                slug: nextSlug,
                ...(typeof body.category === "string" && body.category.trim()
                    ? { category: body.category.trim() }
                    : {}),
                ...(typeof body.shortDescription === "string"
                    ? { shortDescription: body.shortDescription.trim() }
                    : {}),
                ...(typeof body.overview === "string"
                    ? { overview: body.overview.trim() }
                    : {}),
                ...(body.anesthesiaNote !== undefined
                    ? { anesthesiaNote: body.anesthesiaNote || null }
                    : {}),
                ...(body.durationMins !== undefined
                    ? { durationMins: body.durationMins }
                    : {}),
                ...(body.bufferMins !== undefined
                    ? { bufferMins: body.bufferMins }
                    : {}),
                ...(body.basePrice !== undefined
                    ? { basePrice: Number(body.basePrice) }
                    : {}),
                ...(body.depositAmount !== undefined
                    ? { depositAmount: Number(body.depositAmount) }
                    : {}),
                ...(body.iconName !== undefined
                    ? { iconName: body.iconName || null }
                    : {}),
                ...(typeof body.isActive === "boolean"
                    ? { isActive: body.isActive }
                    : {}),
                ...(typeof body.isCalculatorEnabled === "boolean"
                    ? { isCalculatorEnabled: body.isCalculatorEnabled }
                    : {}),
                ...(Array.isArray(body.symptoms)
                    ? { symptoms: body.symptoms }
                    : {}),
                ...(Array.isArray(body.steps)
                    ? { steps: body.steps }
                    : {}),
                ...(Array.isArray(body.faqs)
                    ? { faqs: body.faqs }
                    : {}),
                ...(Array.isArray(body.contraindications)
                    ? { contraindications: body.contraindications }
                    : {}),
                ...(body.calculatorMeta !== undefined
                    ? { calculatorMeta: body.calculatorMeta }
                    : {}),
                ...(body.postOpSummary !== undefined
                    ? { postOpSummary: body.postOpSummary || null }
                    : {}),
            },
        });
        await (0, audit_1.default)({
            req,
            action: `CMS_SERVICE_UPDATE:${updated.id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "Dental service updated successfully.",
            data: updated,
        });
    }
    catch (error) {
        console.error("CMS SERVICE UPDATE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update dental service.",
        });
    }
});
router.delete("/services/:id", async (req, res) => {
    try {
        const id = getParamId(req);
        if (!id || !UUID_REGEX.test(id)) {
            return res.status(400).json({
                success: false,
                message: "Valid service ID is required.",
            });
        }
        const existing = await prisma_1.default.dentalService.findUnique({
            where: { id },
        });
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Dental service not found.",
            });
        }
        await prisma_1.default.dentalService.delete({ where: { id } });
        await (0, audit_1.default)({
            req,
            action: `CMS_SERVICE_DELETE:${id}`,
            userId: res.locals.profile?.id,
        });
        return res.status(200).json({
            success: true,
            message: "Dental service deleted successfully.",
        });
    }
    catch (error) {
        console.error("CMS SERVICE DELETE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete dental service.",
        });
    }
});
exports.default = router;
