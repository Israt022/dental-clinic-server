import { Router } from "express";
import appointmentRouter from "../services/appointment";
import userRouter from "../services/user";

const router = Router();

router.use("/appointments", appointmentRouter);
router.use("/users", userRouter);

export default router;