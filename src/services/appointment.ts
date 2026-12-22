import { Request, Response, Router } from "express";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";

type DoctorScheduleAppointment = {
    id: string;
    appointmentDate: Date;
    status: string;
    reason: string | null;
    guestName: string | null;
    guestEmail: string | null;
    guestPhone: string | null;

    patient: {
        id: string;
        name: string;
        email: string | null;
        phone: string | null;
        avatar: string | null;
        dateOfBirth: Date | null;
        bloodGroup: string | null;
    } | null;

    service: {
        id: string;
        name: string;
        category: string;
        durationMins: number;
    } | null;
};


const router = Router();

// POST - Create Appointment
router.post("/", async (req: Request, res: Response) => {
    try {
        const { patientId, dentistId, appointmentDate, reason } = req.body;

        if (!patientId || !dentistId || !appointmentDate) {
            return res.status(400).json({
                success: false,
                message: "Patient, dentist, and appointment date are required",
            });
        }

        const patient = await prisma.user.findUnique({
            where: { id: patientId },
        });

        if (!patient || patient.role !== "Patient") {
            return res.status(404).json({
                success: false,
                message: "Valid patient not found",
            });
        }

        const dentist = await prisma.user.findUnique({
            where: { id: dentistId },
        });

        if (!dentist || dentist.role !== "Dentist") {
            return res.status(404).json({
                success: false,
                message: "Valid dentist not found",
            });
        }

        const date = new Date(appointmentDate);

        if (isNaN(date.getTime())) {
            return res.status(400).json({
                success: false,
                message: "Invalid appointment date",
            });
        }

        const appointment = await prisma.appointment.create({
            data: {
                patientId,
                dentistId,
                appointmentDate: date,
                reason,
            },
            include: {
                patient: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                    },
                },
                dentist: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                    },
                },
            },
        });

        return res.status(201).json({
            success: true,
            message: "Appointment created successfully!",
            data: appointment,
        });

    } catch (error) {
        console.error("CREATE APPOINTMENT ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to create appointment!",
            error: error instanceof Error ? error.message : String(error),
        });
    }
});


// GET - All Appointments
router.get("/", async (req: Request, res: Response) => {
    try {
        const appointments = await prisma.appointment.findMany({
            orderBy: {
                appointmentDate: "desc",
            },
            include: {
                patient: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                    },
                },
                dentist: {
                    select: {
                        id: true,
                        name: true,
                        email: true,
                    },
                },
            },
        });

        return res.status(200).json({
            success: true,
            message: "Appointments retrieved successfully!",
            data: appointments,
        });

    } catch (error) {
        console.error("GET APPOINTMENTS ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve appointments!",
            error: error instanceof Error ? error.message : String(error),
        });
    }
});


/**
 * GET - Logged-in Dentist's Daily Schedule
 * GET /appointments/doctor/schedule?date=YYYY-MM-DD
 */
router.get(
    "/doctor/schedule",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const userRole = res.locals.userRole;
            const profile = res.locals.profile;

            if (userRole !== "Dentist" || !profile?.id) {
                return res.status(403).json({
                    success: false,
                    message: "Only dentists can access their schedule.",
                });
            }

            const date = req.query.date;

            if (
                typeof date !== "string" ||
                !/^\d{4}-\d{2}-\d{2}$/.test(date)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "A valid date in YYYY-MM-DD format is required.",
                });
            }

            // Clinic timezone: Bangladesh (UTC+6)
            const [year, month, day] = date.split("-").map(Number);
            const calendarDate = new Date(Date.UTC(year, month - 1, day));

            if (
                calendarDate.getUTCFullYear() !== year ||
                calendarDate.getUTCMonth() !== month - 1 ||
                calendarDate.getUTCDate() !== day
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid calendar date.",
                });
            }

            // Clinic timezone: Bangladesh (UTC+6)
            const startDate = new Date(`${date}T00:00:00+06:00`);
            const endDate = new Date(startDate);
            endDate.setUTCDate(endDate.getUTCDate() + 1);

            const now = new Date();

            const appointments: DoctorScheduleAppointment[] =
                await prisma.appointment.findMany({
                    where: {
                        dentistId: profile.id,
                        appointmentDate: {
                            gte: startDate,
                            lt: endDate,
                        },
                    },
                    orderBy: {
                        appointmentDate: "asc",
                    },
                    include: {
                        patient: {
                            select: {
                                id: true,
                                name: true,
                                email: true,
                                phone: true,
                                avatar: true,
                                dateOfBirth: true,
                                bloodGroup: true,
                            },
                        },
                        service: {
                            select: {
                                id: true,
                                name: true,
                                category: true,
                                durationMins: true,
                            },
                        },
                    },
                });

            const waitingAppointments = appointments.filter(
                (appointment) => appointment.status === "CheckedIn"
            );

            const nextAppointment = appointments.find(
                (appointment) =>
                    appointment.appointmentDate >= now &&
                    !["Completed", "Cancelled"].includes(appointment.status)
            );

            const stats = {
                total: appointments.length,
                waiting: waitingAppointments.length,
                completed: appointments.filter(
                    (appointment) => appointment.status === "Completed"
                ).length,
            };

            const schedule = appointments.map((appointment) => ({
                id: appointment.id,
                appointmentDate: appointment.appointmentDate,
                status: appointment.status,
                reason: appointment.reason,

                patient: appointment.patient
                    ? {
                        ...appointment.patient,
                        isGuest: false,
                    }
                    : {
                        id: null,
                        name: appointment.guestName,
                        email: appointment.guestEmail,
                        phone: appointment.guestPhone,
                        avatar: null,
                        dateOfBirth: null,
                        bloodGroup: null,
                        isGuest: true,
                    },

                service: appointment.service,
                procedure:
                    appointment.service?.name ||
                    appointment.reason ||
                    "General Consultation",
            }));

            return res.status(200).json({
                success: true,
                message: "Doctor schedule retrieved successfully.",
                data: {
                    date,
                    stats,
                    nextPatient: nextAppointment
                        ? {
                            appointmentId: nextAppointment.id,
                            appointmentDate:
                                nextAppointment.appointmentDate,
                            patientName:
                                nextAppointment.patient?.name ||
                                nextAppointment.guestName,
                        }
                        : null,
                    waitingQueue: schedule.filter(
                        (appointment) => appointment.status === "CheckedIn"
                    ),
                    appointments: schedule,
                },
            });
        } catch (error) {
            console.error("GET DOCTOR SCHEDULE ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to retrieve doctor schedule.",
            });
        }
    }
);


// GET - Logged-in Patient's Appointments
router.get(
    "/mine",
    authenticate,
    async (_req: Request, res: Response) => {
        try {
            const userRole = res.locals.userRole;
            const profile = res.locals.profile;

            if (userRole !== "Patient" || !profile?.id) {
                return res.status(403).json({
                    success: false,
                    message: "Only patients can access their appointments.",
                });
            }

            const now = new Date();

            const appointments = await prisma.appointment.findMany({
                where: {
                    patientId: profile.id,
                },
                orderBy: {
                    appointmentDate: "desc",
                },
                include: {
                    dentist: {
                        select: {
                            id: true,
                            name: true,
                            avatar: true,
                        },
                    },
                },
            });

            const upcomingAppointments = appointments
                .filter(
                    (appointment) =>
                        appointment.appointmentDate >= now &&
                        ["Pending", "Confirmed", "CheckedIn", "InProgress"].includes(appointment.status)
                )
                .sort(
                    (a, b) =>
                        a.appointmentDate.getTime() -
                        b.appointmentDate.getTime()
                );

            const pastAppointments = appointments.filter(
                (appointment) =>
                    appointment.appointmentDate < now ||
                    ["Completed", "Cancelled"].includes(appointment.status)
            );

            const stats = {
                total: appointments.length,
                upcoming: upcomingAppointments.length,
                completed: appointments.filter(
                    (appointment) => appointment.status === "Completed"
                ).length,
            };

            return res.status(200).json({
                success: true,
                message: "Patient appointments retrieved successfully.",
                data: {
                    stats,
                    upcomingAppointments,
                    pastAppointments,
                },
            });
        } catch (error) {
            console.error("GET PATIENT APPOINTMENTS ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to retrieve patient appointments.",
            });
        }
    }
);

// POST - Create Guest Appointment
router.post("/guest", async (req: Request, res: Response) => {
    try {
        const {
            name,
            email,
            phone,
            dentistId,
            appointmentDate,
            reason,
        } = req.body;

        if (
            !name?.trim() ||
            !phone?.trim() ||
            !dentistId ||
            !appointmentDate
        ) {
            return res.status(400).json({
                success: false,
                message: "Name, phone, dentist, and appointment date are required.",
            });
        }

        const dentist = await prisma.user.findUnique({
            where: { id: dentistId },
        });

        if (!dentist || dentist.role !== "Dentist") {
            return res.status(404).json({
                success: false,
                message: "Valid dentist not found.",
            });
        }

        const date = new Date(appointmentDate);

        if (isNaN(date.getTime()) || date <= new Date()) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid future appointment date.",
            });
        }

        const guestAppointment = await prisma.appointment.create({
            data: {
                guestName: name.trim(),
                guestEmail: email?.trim().toLowerCase() || null,
                guestPhone: phone.trim(),
                dentistId,
                appointmentDate: date,
                reason: reason?.trim() || null,
            },
            include: {
                dentist: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
        });

        return res.status(201).json({
            success: true,
            message: "Guest appointment created successfully.",
            data: guestAppointment,
        });
    } catch (error) {
        console.error("GUEST APPOINTMENT ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to create guest appointment.",
        });
    }
});

// POST - Guest Booking Lookup
router.post("/guest/lookup", async (req: Request, res: Response) => {
    try {
        const { appointmentId, phone } = req.body;

        if (
            typeof appointmentId !== "string" ||
            !appointmentId.trim() ||
            typeof phone !== "string" ||
            !phone.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Appointment ID and phone number are required.",
            });
        }

        const appointment = await prisma.appointment.findFirst({
            where: {
                id: appointmentId.trim(),
                guestPhone: phone.trim(),
            },
            select: {
                id: true,
                guestName: true,
                guestEmail: true,
                guestPhone: true,
                appointmentDate: true,
                reason: true,
                status: true,
                createdAt: true,
                dentist: {
                    select: {
                        name: true,
                    },
                },
            },
        });

        if (!appointment) {
            return res.status(404).json({
                success: false,
                message: "No appointment found. Please check your appointment ID and phone number.",
            });
        }

        return res.status(200).json({
            success: true,
            message: "Appointment found successfully.",
            data: appointment,
        });

    } catch (error) {
        console.error("GUEST BOOKING LOOKUP ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to look up appointment.",
        });
    }
});

// Get all active Dentist profiles
router.get("/doctors", async (req: Request, res: Response) => {
    try {
        const doctors = await prisma.user.findMany({
            where: {
                role: "Dentist",
            },
            select: {
                id: true,
                name: true,
                avatar: true,
                email: true,
                phone: true,
            },
            orderBy: {
                name: "asc",
            },
        });

        return res.status(200).json({
            success: true,
            data: doctors,
        });
    } catch (error) {
        console.error("GET DOCTORS ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch doctors.",
        });
    }
});

export default router;
