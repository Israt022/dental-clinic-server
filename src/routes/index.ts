import { Router } from "express";
import appointmentRouter from "../services/appointment";
import userRouter from "../services/user";
import authRouter from "../services/auth";
import staffRouter from "../services/staff";
import cmsContentRouter from "../services/cmsContent";
import publicContentRouter from "../services/publicContent";
import patientProfileRouter from "../services/patientProfile";

const router = Router();

router.use("/auth", authRouter);
router.use("/users", userRouter);
router.use("/staff", staffRouter);
router.use("/appointments", appointmentRouter);
router.use("/cms/content", cmsContentRouter);
router.use("/public/content", publicContentRouter);
router.use("/patient", patientProfileRouter);

export default router;