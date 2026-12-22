"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifyPhoneOtpToken = exports.createPhoneOtpToken = void 0;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const crypto_1 = require("crypto");
const secret = process.env.PHONE_OTP_JWT_SECRET;
if (!secret) {
    throw new Error("PHONE_OTP_JWT_SECRET is missing.");
}
const createPhoneOtpToken = (userId) => {
    const jti = (0, crypto_1.randomUUID)();
    const accessToken = jsonwebtoken_1.default.sign({
        userId,
        authMethod: "PHONE_OTP",
    }, secret, {
        expiresIn: "1d",
        jwtid: jti,
    });
    return {
        accessToken,
        jti,
    };
};
exports.createPhoneOtpToken = createPhoneOtpToken;
const verifyPhoneOtpToken = (token) => {
    return jsonwebtoken_1.default.verify(token, secret);
};
exports.verifyPhoneOtpToken = verifyPhoneOtpToken;
