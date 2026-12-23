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

const CLINIC_TIMEZONE_OFFSET = "+06:00";
const SLOT_INTERVAL_MINS = 15;

const ACTIVE_APPOINTMENT_STATUSES = [
    "PendingLock",
    "Pending",
    "Confirmed",
    "CheckedIn",
    "InProgress",
];

const isValidDateString = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));

    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
};

const getClinicDayRange = (date: string) => {
    const start = new Date(`${date}T00:00:00${CLINIC_TIMEZONE_OFFSET}`);
    const end = new Date(start);

    end.setUTCDate(end.getUTCDate() + 1);

    return { start, end };
};

const overlaps = (
    startA: Date,
    endA: Date,
    startB: Date,
    endB: Date
) => startA < endB && endA > startB;

/**
 * GET - Active Branches for Public Booking
 * GET /appointments/branches
 */
router.get("/branches", async (_req: Request, res: Response) => {
    try {
        const branches = await prisma.branch.findMany({
            where: {
                isActive: true,
            },
            select: {
                id: true,
                name: true,
                slug: true,
                address: true,
                phone: true,
                timezone: true,
            },
            orderBy: {
                name: "asc",
            },
        });

        return res.status(200).json({
            success: true,
            message: "Booking branches retrieved successfully.",
            data: branches,
        });
    } catch (error) {
        console.error("GET BOOKING BRANCHES ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch booking branches.",
        });
    }
});

// POST - Create Appointment

router.post("/", authenticate, async (req: Request, res: Response) => {
    try {
        const userRole = res.locals.userRole;
        const profile = res.locals.profile;

        if (userRole !== "Patient" || !profile?.id) {
            return res.status(403).json({
                success: false,
                message: "Only logged-in patients can create appointments.",
            });
        }

        const { dentistId, appointmentDate, reason } = req.body;

        if (!dentistId || !appointmentDate) {
            return res.status(400).json({
                success: false,
                message: "Dentist and appointment date are required.",
            });
        }

        const dentist = await prisma.user.findUnique({
            where: { id: dentistId },
            select: {
                id: true,
                name: true,
                role: true,
                isActive: true,
            },
        });

        if (
            !dentist ||
            dentist.role !== "Dentist" ||
            !dentist.isActive
        ) {
            return res.status(404).json({
                success: false,
                message: "Valid active dentist not found.",
            });
        }

        const date = new Date(appointmentDate);

        if (isNaN(date.getTime()) || date <= new Date()) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid future appointment date.",
            });
        }

        const appointment = await prisma.appointment.create({
            data: {
                patientId: profile.id,
                dentistId,
                appointmentDate: date,
                reason: reason?.trim() || null,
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


/**
 * GET - Active Services for Public Booking
 * GET /appointments/services
 */
router.get("/services", async (_req: Request, res: Response) => {
    try {
        const services = await prisma.dentalService.findMany({
            where: {
                isActive: true,
            },
            select: {
                id: true,
                name: true,
                slug: true,
                category: true,
                shortDescription: true,
                durationMins: true,
                bufferMins: true,
                basePrice: true,
                depositAmount: true,
                iconName: true,
                isCalculatorEnabled: true,
            },
            orderBy: [
                { category: "asc" },
                { name: "asc" },
            ],
        });

        return res.status(200).json({
            success: true,
            message: "Booking services retrieved successfully.",
            data: services,
        });
    } catch (error) {
        console.error("GET BOOKING SERVICES ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch booking services.",
        });
    }
});

/**
 * GET - Live Appointment Availability
 *
 * GET /appointments/availability
 * Query:
 * branchId
 * dentistId
 * date=YYYY-MM-DD
 * serviceIds=id1,id2
 */
router.get("/availability", async (req: Request, res: Response) => {
    try {
        const { branchId, dentistId, date } = req.query;

        const serviceIds =
            typeof req.query.serviceIds === "string"
                ? req.query.serviceIds.split(",").filter(Boolean)
                : [];

        if (
            typeof branchId !== "string" ||
            typeof dentistId !== "string" ||
            typeof date !== "string" ||
            !isValidDateString(date) ||
            serviceIds.length === 0
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Branch, dentist, valid date and at least one service are required.",
            });
        }

        const branch = await prisma.branch.findFirst({
            where: {
                id: branchId,
                isActive: true,
            },
            select: {
                id: true,
                name: true,
                timezone: true,
            },
        });

        if (!branch) {
            return res.status(404).json({
                success: false,
                message: "Active branch not found.",
            });
        }

        const dentistAssignment = await prisma.dentistBranch.findFirst({
            where: {
                branchId,
                dentistId,
                dentist: {
                    role: "Dentist",
                    isActive: true,
                },
            },
        });

        if (!dentistAssignment) {
            return res.status(404).json({
                success: false,
                message: "Dentist is not assigned to this branch.",
            });
        }

        const services = await prisma.dentalService.findMany({
            where: {
                id: {
                    in: [...new Set(serviceIds)],
                },
                isActive: true,
            },
            select: {
                id: true,
                name: true,
                durationMins: true,
                bufferMins: true,
                basePrice: true,
            },
        });

        if (services.length !== new Set(serviceIds).size) {
            return res.status(400).json({
                success: false,
                message: "One or more selected services are invalid.",
            });
        }

        // Procedure duration + sanitization buffer.
        const totalDuration = services.reduce(
            (total, service) =>
                total +
                service.durationMins +
                Math.max(service.bufferMins, 10),
            0
        );

        const { start: dayStart, end: dayEnd } =
            getClinicDayRange(date);

        const dayOfWeek = new Date(
            `${date}T00:00:00Z`
        ).getUTCDay();

        const schedules = await prisma.dentistSchedule.findMany({
            where: {
                dentistId,
                branchId,
                dayOfWeek,
                isActive: true,
            },
            include: {
                breaks: true,
            },
            orderBy: {
                startMinute: "asc",
            },
        });

        if (schedules.length === 0) {
            return res.status(200).json({
                success: true,
                message: "No working schedule found for this date.",
                data: {
                    date,
                    durationMins: totalDuration,
                    slots: [],
                    groupedSlots: {
                        morning: [],
                        afternoon: [],
                        evening: [],
                    },
                },
            });
        }

        const [leaves, chairs, appointments] = await Promise.all([
            prisma.dentistLeave.findMany({
                where: {
                    dentistId,
                    startAt: {
                        lt: dayEnd,
                    },
                    endAt: {
                        gt: dayStart,
                    },
                },
                select: {
                    startAt: true,
                    endAt: true,
                },
            }),

            prisma.clinicChair.findMany({
                where: {
                    branchId,
                    isActive: true,
                },
                select: {
                    id: true,
                    name: true,
                    code: true,
                },
            }),

            prisma.appointment.findMany({
                where: {
                    dentistId,
                    branchId,
                    appointmentDate: {
                        lt: dayEnd,
                    },
                    status: {
                        in: ACTIVE_APPOINTMENT_STATUSES as never[],
                    },
                },
                select: {
                    id: true,
                    appointmentDate: true,
                    appointmentEnd: true,
                    chairId: true,
                    status: true,
                    lockExpiresAt: true,
                },
            }),
        ]);

        const now = new Date();

        const validAppointments = appointments.filter((appointment) => {
            if (
                appointment.status === "PendingLock" &&
                appointment.lockExpiresAt &&
                appointment.lockExpiresAt <= now
            ) {
                return false;
            }

            return true;
        });

        const slots: {
            startTime: string;
            endTime: string;
            availableChairs: number;
        }[] = [];

        if (chairs.length > 0) {
            for (const schedule of schedules) {
                for (
                    let minute = schedule.startMinute;
                    minute + totalDuration <= schedule.endMinute;
                    minute += SLOT_INTERVAL_MINS
                ) {
                    // Schedule minutes are local Bangladesh time.
                    const slotStart = new Date(
                        dayStart.getTime() + minute * 60_000
                    );

                    const slotEnd = new Date(
                        slotStart.getTime() + totalDuration * 60_000
                    );

                    if (slotStart <= now) continue;

                    // Break overlap check.
                    const breakConflict = schedule.breaks.some((item) => {
                        const breakStart = new Date(
                            dayStart.getTime() +
                            item.startMinute * 60_000
                        );

                        const breakEnd = new Date(
                            dayStart.getTime() +
                            item.endMinute * 60_000
                        );

                        return overlaps(
                            slotStart,
                            slotEnd,
                            breakStart,
                            breakEnd
                        );
                    });

                    if (breakConflict) continue;

                    // Dentist leave overlap check.
                    const leaveConflict = leaves.some((leave) =>
                        overlaps(
                            slotStart,
                            slotEnd,
                            leave.startAt,
                            leave.endAt
                        )
                    );

                    if (leaveConflict) continue;

                    // A dentist cannot handle two simultaneous appointments.
                    const dentistBusy = validAppointments.some(
                        (appointment) => {
                            const appointmentEnd =
                                appointment.appointmentEnd ??
                                new Date(
                                    appointment.appointmentDate.getTime() +
                                    30 * 60_000
                                );

                            return overlaps(
                                slotStart,
                                slotEnd,
                                appointment.appointmentDate,
                                appointmentEnd
                            );
                        }
                    );

                    if (dentistBusy) continue;

                    // Check chair availability.
                    const busyChairIds = new Set(
                        validAppointments
                            .filter((appointment) => {
                                if (!appointment.chairId) return false;

                                const appointmentEnd =
                                    appointment.appointmentEnd ??
                                    new Date(
                                        appointment.appointmentDate.getTime() +
                                        30 * 60_000
                                    );

                                return overlaps(
                                    slotStart,
                                    slotEnd,
                                    appointment.appointmentDate,
                                    appointmentEnd
                                );
                            })
                            .map((appointment) => appointment.chairId)
                    );

                    const availableChairs = chairs.length - busyChairIds.size;

                    if (availableChairs <= 0) continue;

                    slots.push({
                        startTime: slotStart.toISOString(),
                        endTime: slotEnd.toISOString(),
                        availableChairs,
                    });
                }
            }
        }

        const groupedSlots = {
            morning: slots.filter(
                (slot) => new Date(slot.startTime).getUTCHours() < 6
            ),
            afternoon: slots.filter((slot) => {
                const hour = new Date(slot.startTime).getUTCHours();
                return hour >= 6 && hour < 12;
            }),
            evening: slots.filter(
                (slot) => new Date(slot.startTime).getUTCHours() >= 12
            ),
        };

        return res.status(200).json({
            success: true,
            message: "Live availability retrieved successfully.",
            data: {
                date,
                branch,
                dentistId,
                services,
                durationMins: totalDuration,
                slots,
                groupedSlots,
            },
        });
    } catch (error) {
        console.error("GET APPOINTMENT AVAILABILITY ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch appointment availability.",
        });
    }
});

/**
 * GET - Active Dentists for Public Booking
 * GET /appointments/doctors?branchId=...
 */
router.get("/doctors", async (req: Request, res: Response) => {
    try {
        const branchId =
            typeof req.query.branchId === "string"
                ? req.query.branchId
                : undefined;

        if (branchId) {
            const branch = await prisma.branch.findFirst({
                where: {
                    id: branchId,
                    isActive: true,
                },
                select: {
                    id: true,
                },
            });

            if (!branch) {
                return res.status(404).json({
                    success: false,
                    message: "Active branch not found.",
                });
            }

            const assignments = await prisma.dentistBranch.findMany({
                where: {
                    branchId,
                    dentist: {
                        role: "Dentist",
                        isActive: true,
                    },
                },
                select: {
                    dentist: {
                        select: {
                            id: true,
                            name: true,
                            avatar: true,
                            email: true,
                            phone: true,
                        },
                    },
                },
            });

            return res.status(200).json({
                success: true,
                message: "Branch dentists retrieved successfully.",
                data: assignments.map((item) => item.dentist),
            });
        }

        const doctors = await prisma.user.findMany({
            where: {
                role: "Dentist",
                isActive: true,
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
            message: "Active dentists retrieved successfully.",
            data: doctors,
        });
    } catch (error) {
        console.error("GET BOOKING DOCTORS ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to fetch booking doctors.",
        });
    }
});

export default router;
