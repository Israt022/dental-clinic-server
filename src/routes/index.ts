import { Router } from "express";
import appointmentRouter from "../services/appointment";
import userRouter from "../services/user";
import authRouter from "../services/auth";
import staffRouter from "../services/staff";
import cmsContentRouter from "../services/cmsContent";
import publicContentRouter from "../services/publicContent";
import paymentRouter from "../services/payment";
import patientProfileRouter from "../services/patientProfile";
import patientRecordsRouter from "../services/patientRecords";
import doctorProfileRouter from "../services/doctorProfile";
import doctorClinicalRouter from "../services/doctorClinical";
import cmsClinicRouter from "../services/cmsClinic";
import doctorTreatmentRouter from "../services/doctorTreatment";
import doctorTreatmentExtrasRouter from "../services/doctorTreatmentExtras";
import doctorAvailabilityRouter from "../services/doctorAvailability";

const router = Router();

router.use("/auth", authRouter);
router.use("/users", userRouter);
router.use("/staff", staffRouter);
router.use("/appointments", appointmentRouter);
router.use("/cms/content", cmsContentRouter);
router.use("/cms/clinic", cmsClinicRouter);
router.use("/public/content", publicContentRouter);
router.use("/payments", paymentRouter);
router.use("/patient", patientProfileRouter);
router.use("/patient-records", patientRecordsRouter);
router.use("/doctor", doctorProfileRouter);
router.use("/doctor/clinical", doctorClinicalRouter);
router.use("/doctor", doctorTreatmentRouter);
router.use("/", doctorTreatmentExtrasRouter);
router.use("/doctor/availability", doctorAvailabilityRouter);

export default router;