"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const prisma_1 = __importDefault(require("../lib/prisma"));
const supabase_1 = __importDefault(require("../lib/supabase"));
const router = (0, express_1.Router)();
// POST - Patient Registration
router.post("/register", async (req, res) => {
    try {
        const { name, email, phone, password, dateOfBirth, gender, drugAllergies, hasBloodPressure, hasDiabetes, isPregnant, currentMedications, privacyConsent, } = req.body;
        // Required fields
        if (!name?.trim() ||
            !email?.trim() ||
            !phone?.trim() ||
            !password ||
            !dateOfBirth ||
            !gender) {
            return res.status(400).json({
                success: false,
                message: "Please provide all required personal information.",
            });
        }
        const normalizedEmail = email.trim().toLowerCase();
        // const normalizedPhone = phone.trim();
        const rawPhone = phone.trim();
        let normalizedPhone = rawPhone;
        if (/^01[3-9]\d{8}$/.test(rawPhone)) {
            // Bangladesh local number
            normalizedPhone = `+88${rawPhone}`;
        }
        else if (/^\+[1-9]\d{7,14}$/.test(rawPhone)) {
            // International number: keep unchanged
            normalizedPhone = rawPhone;
        }
        else {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid international phone number.",
            });
        }
        // Email validation
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(normalizedEmail)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address.",
            });
        }
        // Password validation
        if (password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "Password must be at least 8 characters.",
            });
        }
        // Phone validation
        // if (!/^\+?[0-9]{10,15}$/.test(normalizedPhone)) {
        //     return res.status(400).json({
        //         success: false,
        //         message: "Please provide a valid phone number.",
        //     });
        // }
        // Gender validation
        const validGenders = [
            "Male",
            "Female",
            "Other",
            "PreferNotToSay",
        ];
        if (!validGenders.includes(gender)) {
            return res.status(400).json({
                success: false,
                message: "Invalid gender value.",
            });
        }
        // Date of birth validation
        const dob = new Date(dateOfBirth);
        if (Number.isNaN(dob.getTime()) ||
            dob >= new Date()) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid date of birth.",
            });
        }
        // Privacy consent
        if (privacyConsent !== true) {
            return res.status(400).json({
                success: false,
                message: "Privacy consent is required.",
            });
        }
        // Medical intake validation
        if (typeof hasBloodPressure !== "boolean" ||
            typeof hasDiabetes !== "boolean" ||
            (isPregnant !== null && typeof isPregnant !== "boolean")) {
            return res.status(400).json({
                success: false,
                message: "Invalid medical intake information.",
            });
        }
        // Check existing Prisma profile
        const existingUser = await prisma_1.default.user.findFirst({
            where: {
                OR: [
                    { email: normalizedEmail },
                    { phone: normalizedPhone },
                ],
            },
            select: {
                email: true,
                phone: true,
            },
        });
        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "An account with this email or phone already exists.",
            });
        }
        // Create Supabase Auth account
        const { data, error } = await supabase_1.default.auth.signUp({
            email: normalizedEmail,
            password,
            options: {
                data: {
                    name: name.trim(),
                    phone: normalizedPhone,
                },
            },
        });
        if (error || !data.user) {
            return res.status(400).json({
                success: false,
                message: error?.message || "Registration failed.",
            });
        }
        // Create Prisma profile and medical intake
        const user = await prisma_1.default.user.create({
            data: {
                id: data.user.id,
                name: name.trim(),
                email: normalizedEmail,
                phone: normalizedPhone,
                dateOfBirth: dob,
                gender,
                role: "Patient",
                medicalIntake: {
                    create: {
                        drugAllergies: drugAllergies?.trim() || null,
                        hasBloodPressure,
                        hasDiabetes,
                        isPregnant: isPregnant ?? null,
                        currentMedications: currentMedications?.trim() || null,
                        privacyConsent: true,
                        consentedAt: new Date(),
                    },
                },
            },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
                createdAt: true,
            },
        });
        return res.status(201).json({
            success: true,
            message: "Patient registered successfully.",
            data: {
                user,
                requiresEmailVerification: !data.session,
            },
        });
    }
    catch (error) {
        console.error("PATIENT REGISTRATION ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Patient registration failed.",
        });
    }
});
exports.default = router;
