"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendStaffInvitationEmail = sendStaffInvitationEmail;
const nodemailer_1 = __importDefault(require("nodemailer"));
async function sendStaffInvitationEmail({ name, email, inviteUrl, }) {
    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, } = process.env;
    if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) {
        throw new Error("SMTP configuration is incomplete.");
    }
    const transporter = nodemailer_1.default.createTransport({
        host: SMTP_HOST,
        port: Number(SMTP_PORT),
        secure: Number(SMTP_PORT) === 465,
        auth: {
            user: SMTP_USER,
            pass: SMTP_PASS,
        },
    });
    const safeName = name.replace(/[&<>"']/g, (char) => {
        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
        };
        return entities[char];
    });
    return transporter.sendMail({
        from: SMTP_FROM,
        to: email,
        subject: "You're invited to join our clinic team",
        text: `Hello ${name},\n\nYou have been invited to join our clinic team. Open this link to accept your invitation:\n${inviteUrl}\n\nIf you were not expecting this invitation, you can ignore this email.`,
        html: `
            <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#172033">
                <h2>You're invited to join our clinic team</h2>
                <p>Hello ${safeName},</p>
                <p>You have been invited to join our clinic team. Click below to accept your invitation.</p>
                <p style="margin:28px 0">
                    <a href="${inviteUrl}" style="background:#0d9488;color:#ffffff;padding:12px 22px;text-decoration:none;border-radius:6px;display:inline-block">
                        Accept Invitation
                    </a>
                </p>
                <p>If the button doesn't work, copy this link into your browser:</p>
                <p style="word-break:break-all">${inviteUrl}</p>
                <p>If you were not expecting this invitation, you can ignore this email.</p>
            </div>
        `,
    });
}
