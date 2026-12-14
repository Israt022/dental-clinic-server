
import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";

const secret = process.env.PHONE_OTP_JWT_SECRET;

if (!secret) {
    throw new Error("PHONE_OTP_JWT_SECRET is missing.");
}

export const createPhoneOtpToken = (userId: string) => {
    const jti = randomUUID();

    const accessToken = jwt.sign(
        {
            userId,
            authMethod: "PHONE_OTP",
        },
        secret,
        {
            expiresIn: "1d",
            jwtid: jti,
        }
    );

    return {
        accessToken,
        jti,
    };
};

export const verifyPhoneOtpToken = (token: string) => {
    return jwt.verify(token, secret) as {
        userId: string;
        authMethod: "PHONE_OTP";
        jti: string;
        iat: number;
        exp: number;
    };
};
