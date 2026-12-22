"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const prisma_1 = __importDefault(require("../lib/prisma"));
const DEMO_BLOG_POSTS = [
    {
        slug: "how-3d-cbct-improves-implant-safety",
        title: "How 3D CBCT Scanning Improves Dental Implant Precision",
        category: "Implants & Diagnostics",
        authorName: "Dr. Ariful Hassan",
        excerpt: "Learn why three-dimensional cone-beam imaging replaces guesswork with millimeter-accurate surgical planning.",
        content: "Traditional 2D dental X-rays flatten bone structures into a single plane. By contrast, 3D CBCT imaging captures bone thickness, sinus proximity, and nerve pathways in full volumetric detail.\n\nBefore any implant procedure begins, your specialist maps the exact angle and depth digitally—shortening chair time and supporting smoother recovery.",
        coverImageUrl: "/images/blog/cbct-scan.jpg",
        readTimeMins: 4,
        isPublished: true,
    },
    {
        slug: "clear-aligners-vs-ceramic-braces",
        title: "Clear Aligners vs. Ceramic Braces: Choosing Your Orthodontic Path",
        category: "Orthodontics",
        authorName: "Dr. Nadia Rahman",
        excerpt: "A practical comparison of wearability, hygiene routines, and treatment timelines for adults and teens.",
        content: "Both removable clear aligners and low-profile ceramic braces deliver predictable tooth movement when guided by digital bite planning.\n\nClear aligners excel for easy brushing and meals, while ceramic brackets can be ideal for complex vertical movements without relying on daily tray wear compliance.",
        coverImageUrl: "/images/blog/aligners-vs-braces.jpg",
        readTimeMins: 5,
        isPublished: true,
    },
    {
        slug: "post-root-canal-care-checklist",
        title: "24-Hour Care Checklist After a Single-Visit Root Canal",
        category: "Endodontics",
        authorName: "Dr. Tariq Mahmud",
        excerpt: "Simple steps to protect your treated tooth while numbness wears off and until your permanent crown is placed.",
        content: "Wait until local anesthesia wears off completely before eating to avoid accidental cheek or lip biting.\n\nChew on the opposite side for the first few days and schedule your definitive crown restoration promptly to prevent hairline fractures.",
        coverImageUrl: "/images/blog/post-op-care.jpg",
        readTimeMins: 3,
        isPublished: false,
    },
];
const DEMO_HERO_BANNERS = [
    {
        heading: "Calm, Precision Dental Care Built Around Your Schedule",
        description: "Explore transparent treatment pricing, inspect standardized Before & After smile cases, and reserve chair time slots with our specialists.",
        imageUrl: "/images/hero/clinic-hero.jpg",
        ctaLabel: "Book Appointment",
        ctaLink: "/book",
        displayOrder: 1,
        isActive: true,
    },
];
const DEMO_FAQS = [
    {
        question: "How often should I schedule a preventive cleaning?",
        answer: "Most patients benefit from an exam and ultrasonic cleaning every 6 months.",
        category: "Preventive",
        displayOrder: 1,
        isActive: true,
    },
    {
        question: "Does ultrasonic scaling hurt?",
        answer: "It uses gentle water-cooled vibrations; topical desensitizing gel is used if needed.",
        category: "Preventive",
        displayOrder: 2,
        isActive: true,
    },
    {
        question: "How long do porcelain veneers last?",
        answer: "With proper oral hygiene and regular checkups, porcelain veneers typically last 10–15 years.",
        category: "Cosmetic",
        displayOrder: 3,
        isActive: true,
    },
    {
        question: "How many hours a day must clear aligners be worn?",
        answer: "20 to 22 hours per day for predictable movement.",
        category: "Orthodontics",
        displayOrder: 4,
        isActive: true,
    },
];
async function seedCmsContent() {
    // 1. Seed Blog Posts idempotently without overwriting Admin edits
    for (const post of DEMO_BLOG_POSTS) {
        const existing = await prisma_1.default.blogPost.findUnique({
            where: { slug: post.slug },
        });
        if (!existing) {
            await prisma_1.default.blogPost.create({
                data: {
                    ...post,
                    publishedAt: post.isPublished ? new Date() : null,
                },
            });
        }
    }
    // 2. Seed Hero Banners only if table is empty (or matching heading doesn't exist)
    for (const banner of DEMO_HERO_BANNERS) {
        const existing = await prisma_1.default.heroBanner.findFirst({
            where: { heading: banner.heading },
        });
        if (!existing) {
            await prisma_1.default.heroBanner.create({ data: banner });
        }
    }
    // 3. Seed FAQs idempotently without overwriting Admin edits
    for (const faq of DEMO_FAQS) {
        const existing = await prisma_1.default.faqItem.findUnique({
            where: { question: faq.question },
        });
        if (!existing) {
            await prisma_1.default.faqItem.create({ data: faq });
        }
    }
    console.log("CMS Content seed completed idempotently.");
}
seedCmsContent()
    .catch((err) => {
    console.error("CMS SEED ERROR:", err);
    process.exit(1);
})
    .finally(async () => {
    await prisma_1.default.$disconnect();
});
