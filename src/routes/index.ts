import { Router } from "express";
import appointmentRouter from "../services/appointment";
import userRouter from "../services/user";
import authRouter from "../services/auth";
import staffRouter from "../services/staff";

const router = Router();

router.use("/auth", authRouter);
router.use("/users", userRouter);
router.use("/staff", staffRouter);
router.use("/appointments", appointmentRouter);

export default router;