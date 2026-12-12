
// import { Request, Response, Router } from "express";
// import prisma from "../lib/prisma";

// const router = Router();

// // POST - Create Appointment
// router.post("/", async (req: Request, res: Response) => {
//     try {
//         const { patientId, dentistId, appointmentDate, reason } = req.body;

//         if (!patientId || !dentistId || !appointmentDate) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Patient, dentist, and appointment date are required",
//             });
//         }

//         const patient = await prisma.user.findUnique({
//             where: { id: patientId },
//         });

//         if (!patient || patient.role !== "Patient") {
//             return res.status(404).json({
//                 success: false,
//                 message: "Valid patient not found",
//             });
//         }

//         const dentist = await prisma.user.findUnique({
//             where: { id: dentistId },
//         });

//         if (!dentist || dentist.role !== "Dentist") {
//             return res.status(404).json({
//                 success: false,
//                 message: "Valid dentist not found",
//             });
//         }

//         const date = new Date(appointmentDate);

//         if (isNaN(date.getTime())) {
//             return res.status(400).json({
//                 success: false,
//                 message: "Invalid appointment date",
//             });
//         }

//         const appointment = await prisma.appointment.create({
//             data: {
//                 patientId,
//                 dentistId,
//                 appointmentDate: date,
//                 reason,
//             },
//             include: {
//                 patient: {
//                     select: {
//                         id: true,
//                         name: true,
//                         email: true,
//                     },
//                 },
//                 dentist: {
//                     select: {
//                         id: true,
//                         name: true,
//                         email: true,
//                     },
//                 },
//             },
//         });

//         return res.status(201).json({
//             success: true,
//             message: "Appointment created successfully!",
//             data: appointment,
//         });

//     } catch (error) {
//         console.error("CREATE APPOINTMENT ERROR:", error);

//         return res.status(500).json({
//             success: false,
//             message: "Failed to create appointment!",
//             error: error instanceof Error ? error.message : String(error),
//         });
//     }
// });


// // GET - All Appointments
// router.get("/", async (req: Request, res: Response) => {
//     try {
//         const appointments = await prisma.appointment.findMany({
//             orderBy: {
//                 appointmentDate: "desc",
//             },
//             include: {
//                 patient: {
//                     select: {
//                         id: true,
//                         name: true,
//                         email: true,
//                     },
//                 },
//                 dentist: {
//                     select: {
//                         id: true,
//                         name: true,
//                         email: true,
//                     },
//                 },
//             },
//         });

//         return res.status(200).json({
//             success: true,
//             message: "Appointments retrieved successfully!",
//             data: appointments,
//         });

//     } catch (error) {
//         console.error("GET APPOINTMENTS ERROR:", error);

//         return res.status(500).json({
//             success: false,
//             message: "Failed to retrieve appointments!",
//             error: error instanceof Error ? error.message : String(error),
//         });
//     }
// });

// export default router;
