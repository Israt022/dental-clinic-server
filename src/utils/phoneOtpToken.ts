
import jwt from "jsonwebtoken";

const secret = process.env.PHONE_OTP_JWT_SECRET;

if (!secret) {
    throw new Error("PHONE_OTP_JWT_SECRET is missing.");
}

export const createPhoneOtpToken = (userId: string) => {
    return jwt.sign(
        {
            userId,
            authMethod: "PHONE_OTP",
        },
        secret,
        {
            expiresIn: "1d",
        }
    );
};

export const verifyPhoneOtpToken = (token: string) => {
    return jwt.verify(token, secret) as {
        userId: string;
        authMethod: "PHONE_OTP";
        iat: number;
        exp: number;
    };
};
