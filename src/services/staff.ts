import { Request, Response, Router } from "express";
import authenticate from "../middleware/auth";
import authorize from "../middleware/authorize";
import requireMfa from "../middleware/requireMfa";

const router = Router();

router.get(
    "/clinical",
    authenticate,
    authorize("Dentist", "Receptionist", "ClinicAdmin"),
    requireMfa,
    async (req: Request, res: Response) => {
        return res.status(200).json({
            success: true,
            message: "Staff access granted.",
        });
    }
);

export default router;
