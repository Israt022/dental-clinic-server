import { Request, Response, Router } from "express";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import createAuditLog from "../services/audit";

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

type CreateBookingInput = {
    branchId: string;
    dentistId: string;
    serviceIds: string[];
    appointmentDate: string;
    reason?: string;
    painScale?: number;
    hasMedicalAlert?: boolean;
    medicalAlertDetails?: string;
    paymentOption: "Deposit" | "PayAtClinic";
    guestName?: string;
    guestEmail?: string;
    guestPhone?: string;
};

const BOOKING_LOCK_MINUTES = 10;


const createBooking = async (
    input: CreateBookingInput,
    patientId: string | null
) => {
    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        typeof input.branchId !== "string" ||
        !input.branchId.trim() ||
        typeof input.dentistId !== "string" ||
        !input.dentistId.trim() ||
        !Array.isArray(input.serviceIds) ||
        input.serviceIds.length === 0 ||
        !input.serviceIds.every(
            (id) => typeof id === "string" && id.trim()
        ) ||
        typeof input.appointmentDate !== "string" ||
        !input.appointmentDate.trim() ||
        typeof input.paymentOption !== "string" ||
        !["Deposit", "PayAtClinic"].includes(input.paymentOption)
    ) {
        throw new Error("Invalid booking information.");
    }

    if (
        (input.reason !== undefined && typeof input.reason !== "string") ||
        (input.guestName !== undefined && typeof input.guestName !== "string") ||
        (input.guestEmail !== undefined && typeof input.guestEmail !== "string") ||
        (input.guestPhone !== undefined && typeof input.guestPhone !== "string") ||
        (input.medicalAlertDetails !== undefined &&
            typeof input.medicalAlertDetails !== "string") ||
        (input.hasMedicalAlert !== undefined &&
            typeof input.hasMedicalAlert !== "boolean")
    ) {
        throw new Error("Invalid booking field values.");
    }
    const {
        branchId,
        dentistId,
        serviceIds,
        appointmentDate,
        reason,
        painScale,
        hasMedicalAlert = false,
        medicalAlertDetails,
        paymentOption,
    } = input;

    if (
        !branchId ||
        !dentistId ||
        !Array.isArray(serviceIds) ||
        serviceIds.length === 0 ||
        !appointmentDate ||
        !["Deposit", "PayAtClinic"].includes(paymentOption)
    ) {
        throw new Error("Please provide all required booking information.");
    }

    if (
        !patientId &&
        (!input.guestName?.trim() || !input.guestPhone?.trim())
    ) {
        throw new Error("Guest name and phone number are required.");
    }

    if (
        painScale !== undefined &&
        (!Number.isInteger(painScale) || painScale < 1 || painScale > 10)
    ) {
        throw new Error("Pain scale must be between 1 and 10.");
    }

    const start = new Date(appointmentDate);

    if (
        Number.isNaN(start.getTime()) ||
        !appointmentDate.endsWith("Z") &&
        !/[+-]\d{2}:\d{2}$/.test(appointmentDate)
    ) {
        throw new Error("Please provide a valid appointment date with timezone.");
    }

    const now = new Date();

    if (start <= now) {
        throw new Error("Please select a future appointment time.");
    }

    const uniqueServiceIds = [...new Set(serviceIds)];

    if (uniqueServiceIds.length !== serviceIds.length) {
        throw new Error("Duplicate services are not allowed.");
    }

    const clinicDate = new Date(
        start.getTime() + 6 * 60 * 60 * 1000
    ).toISOString().slice(0, 10);

    const dayStart = new Date(`${clinicDate}T00:00:00+06:00`);

    const dayEnd = new Date(dayStart);
    dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

    await releaseExpiredBookingLocks();

    return prisma.$transaction(
        async (tx) => {
            const [branch, dentist, assignment, services] =
                await Promise.all([
                    tx.branch.findFirst({
                        where: { id: branchId, isActive: true },
                    }),
                    tx.user.findFirst({
                        where: {
                            id: dentistId,
                            role: "Dentist",
                            isActive: true,
                        },
                    }),
                    tx.dentistBranch.findUnique({
                        where: {
                            dentistId_branchId: {
                                dentistId,
                                branchId,
                            },
                        },
                    }),
                    tx.dentalService.findMany({
                        where: {
                            id: { in: uniqueServiceIds },
                            isActive: true,
                        },
                    }),
                ]);

            if (!branch) throw new Error("Active branch not found.");
            if (!dentist) throw new Error("Active dentist not found.");
            if (!assignment) {
                throw new Error("Dentist is not assigned to this branch.");
            }

            if (services.length !== uniqueServiceIds.length) {
                throw new Error("One or more selected services are unavailable.");
            }

            // Validate dentist's primary specialty against selected services.
            const requiredCategories = [
                ...new Set(
                    services.map((service) =>
                        service.category.trim().toLowerCase()
                    )
                ),
            ];

            if (requiredCategories.length > 1) {
                throw new Error(
                    "Selected treatments require different specialties. Please book them separately."
                );
            }

            if (
                requiredCategories.length === 1 &&
                dentist.specialty?.trim().toLowerCase() !== requiredCategories[0]
            ) {
                throw new Error(
                    "This dentist is not qualified for the selected treatment."
                );
            }

            // if (!branch) throw new Error("Active branch not found.");
            // if (!dentist) throw new Error("Active dentist not found.");
            // if (!assignment) {
            //     throw new Error("Dentist is not assigned to this branch.");
            // }

            // if (services.length !== uniqueServiceIds.length) {
            //     throw new Error("One or more selected services are unavailable.");
            // }

            const totalDuration = services.reduce(
                (total, service) =>
                    total +
                    service.durationMins +
                    Math.max(service.bufferMins, 10),
                0
            );

            const end = new Date(start.getTime() + totalDuration * 60_000);

            const dayOfWeek = new Date(
                `${clinicDate}T00:00:00Z`
            ).getUTCDay();

            const [schedules, leaves] = await Promise.all([
                tx.dentistSchedule.findMany({
                    where: {
                        dentistId,
                        branchId,
                        dayOfWeek,
                        isActive: true,
                    },
                    include: { breaks: true },
                }),
                tx.dentistLeave.findMany({
                    where: {
                        dentistId,
                        startAt: { lt: end },
                        endAt: { gt: start },
                    },
                }),
            ]);

            const startMinute = Math.floor(
                (start.getTime() - dayStart.getTime()) / 60_000
            );
            const endMinute = startMinute + totalDuration;

            const validSchedule = schedules.find((schedule) => {
                if (
                    startMinute < schedule.startMinute ||
                    endMinute > schedule.endMinute ||
                    (startMinute - schedule.startMinute) % SLOT_INTERVAL_MINS !== 0
                ) {
                    return false;
                }

                return !schedule.breaks.some(
                    (item) =>
                        startMinute < item.endMinute &&
                        endMinute > item.startMinute
                );
            });

            if (!validSchedule) {
                throw new Error("This time is outside the dentist's working schedule or overlaps a break.");
            }

            if (
                leaves.some((leave) =>
                    overlaps(start, end, leave.startAt, leave.endAt)
                )
            ) {
                throw new Error("The dentist is unavailable at this time.");
            }

            const activeBookingWhere = {
                OR: [
                    { status: { not: "PendingLock" as const } },
                    {
                        status: "PendingLock" as const,
                        lockExpiresAt: { gt: now },
                    },
                ],
            };

            const [dentistConflicts, chairs] = await Promise.all([
                tx.appointment.findMany({
                    where: {
                        dentistId,
                        AND: [
                            {
                                appointmentDate: { lt: end },
                            },
                            {
                                OR: [
                                    { appointmentEnd: { gt: start } },
                                    {
                                        appointmentEnd: null,
                                        appointmentDate: {
                                            gt: new Date(start.getTime() - 30 * 60_000),
                                        },
                                    },
                                ],
                            },
                        ],
                        status: {
                            in: ACTIVE_APPOINTMENT_STATUSES as never[],
                        },
                        ...activeBookingWhere,
                    },
                    select: {
                        id: true,
                    },
                }),
                tx.clinicChair.findMany({
                    where: {
                        branchId,
                        isActive: true,
                    },
                    orderBy: { name: "asc" },
                }),
            ]);

            if (dentistConflicts.length > 0) {
                throw new Error("This dentist's time slot has just been booked.");
            }

            if (chairs.length === 0) {
                throw new Error("No active chair is available at this branch.");
            }

            const chairConflicts = await tx.appointment.findMany({
                where: {
                    branchId,
                    chairId: { not: null },
                    AND: [
                        {
                            appointmentDate: { lt: end },
                        },
                        {
                            OR: [
                                { appointmentEnd: { gt: start } },
                                {
                                    appointmentEnd: null,
                                    appointmentDate: {
                                        gt: new Date(start.getTime() - 30 * 60_000),
                                    },
                                },
                            ],
                        },
                    ],
                    status: {
                        in: ACTIVE_APPOINTMENT_STATUSES as never[],
                    },
                    ...activeBookingWhere,
                },
                select: {
                    chairId: true,
                },
            });

            const busyChairIds = new Set(
                chairConflicts.map((item) => item.chairId)
            );

            const availableChair = chairs.find(
                (chair) => !busyChairIds.has(chair.id)
            );

            if (!availableChair) {
                throw new Error("No chair is available for this time slot.");
            }

            const totalAmount = services.reduce(
                (total, service) => total + Number(service.basePrice),
                0
            );

            const depositAmount = services.reduce(
                (total, service) => total + Number(service.depositAmount),
                0
            );

            const requiresDeposit =
                paymentOption === "Deposit" && depositAmount > 0;

            const lockExpiresAt = requiresDeposit
                ? new Date(Date.now() + BOOKING_LOCK_MINUTES * 60_000)
                : null;

            const appointment = await tx.appointment.create({
                data: {
                    patientId,
                    dentistId,
                    branchId,
                    chairId: availableChair.id,
                    serviceId: services[0].id,

                    guestName: patientId ? null : input.guestName!.trim(),
                    guestEmail: patientId
                        ? null
                        : input.guestEmail?.trim().toLowerCase() || null,
                    guestPhone: patientId ? null : input.guestPhone!.trim(),

                    appointmentDate: start,
                    appointmentEnd: end,
                    lockExpiresAt,

                    reason: reason?.trim() || null,
                    painScale: painScale ?? null,
                    hasMedicalAlert,
                    medicalAlertDetails: hasMedicalAlert
                        ? medicalAlertDetails?.trim() || null
                        : null,

                    paymentOption,
                    paymentStatus: requiresDeposit
                        ? "Pending"
                        : totalAmount > 0
                            ? "Pending"
                            : "NotRequired",
                    totalAmount,
                    depositAmount: requiresDeposit ? depositAmount : 0,

                    status: requiresDeposit ? "PendingLock" : "Confirmed",

                    appointmentServices: {
                        create: services.map((service) => ({
                            serviceId: service.id,
                            serviceName: service.name,
                            quantity: 1,
                            durationMins: service.durationMins,
                            bufferMins: Math.max(service.bufferMins, 10),
                            unitPrice: service.basePrice,
                        })),
                    },
                },
                include: {
                    branch: { select: { id: true, name: true } },
                    dentist: { select: { id: true, name: true } },
                    chair: { select: { id: true, name: true, code: true } },
                    appointmentServices: true,
                },
            });

            return {
                appointment,
                payment: {
                    required: requiresDeposit,
                    status: requiresDeposit
                        ? "Pending"
                        : totalAmount > 0
                            ? "Pending"
                            : "NotRequired",
                    lockExpiresAt,
                    message: requiresDeposit
                        ? "Booking slot temporarily reserved. Complete sandbox payment before the lock expires."
                        : "Appointment confirmed. Payment will be collected at the clinic.",
                },
            };
        },
        {
            isolationLevel: "Serializable",
        }
    );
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
const releaseExpiredBookingLocks = async () => {
    const result = await prisma.appointment.updateMany({
        where: {
            status: "PendingLock",
            lockExpiresAt: {
                lte: new Date(),
            },
        },
        data: {
            status: "Cancelled",
            lockExpiresAt: null,
        },
    });

    return result.count;
};

// POST /appointments/booking - Registered Patient
router.post(
    "/booking",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const profile = res.locals.profile;

            if (
                res.locals.userRole !== "Patient" ||
                !profile?.id
            ) {
                return res.status(403).json({
                    success: false,
                    message: "Only logged-in patients can book appointments.",
                });
            }

            const result = await createBooking(req.body, profile.id);

            return res.status(201).json({
                success: true,
                message: "Appointment booking created successfully.",
                data: result,
            });
        } catch (error) {
            console.error("PATIENT BOOKING ERROR:", error);

            const message =
                error instanceof Error ? error.message : "Booking failed.";

            const isPrismaConflict =
                typeof error === "object" &&
                error !== null &&
                "code" in error &&
                error.code === "P2034";

            const isConflict =
                isPrismaConflict ||
                message.includes("booked") ||
                message.includes("available") ||
                message.includes("unavailable");

            return res.status(isConflict ? 409 : 400).json({
                success: false,
                message: isPrismaConflict
                    ? "This slot is being booked by another patient. Please select another time."
                    : message,
            });
        }
    }
);

// POST /appointments/booking/guest - Guest
router.post(
    "/booking/guest",
    async (req: Request, res: Response) => {
        try {
            const result = await createBooking(req.body, null);

            return res.status(201).json({
                success: true,
                message: "Guest appointment booking created successfully.",
                data: result,
            });
        } catch (error) {
            console.error("GUEST BOOKING ERROR:", error);

            const message =
                error instanceof Error ? error.message : "Booking failed.";

            const isPrismaConflict =
                typeof error === "object" &&
                error !== null &&
                "code" in error &&
                error.code === "P2034";

            const isConflict =
                isPrismaConflict ||
                message.includes("booked") ||
                message.includes("available") ||
                message.includes("unavailable");

            return res.status(isConflict ? 409 : 400).json({
                success: false,
                message: isPrismaConflict
                    ? "This slot is being booked by another patient. Please select another time."
                    : message,
            });
        }
    }
);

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
router.get("/", authenticate, async (req: Request, res: Response) => {
    try {
        const userRole = res.locals.userRole;

        if (!["ClinicAdmin", "Receptionist"].includes(userRole)) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to view all appointments.",
            });
        }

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

// PATCH /appointments/doctor/:id/status - Start Consultation / Mark Completed
router.patch(
    "/doctor/:id/status",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const userRole = res.locals.userRole;
            const profile = res.locals.profile;
            const id = Array.isArray(req.params.id)
                ? req.params.id[0]
                : req.params.id;
            const nextStatus = req.body?.status;

            if (userRole !== "Dentist" || !profile?.id) {
                return res.status(403).json({
                    success: false,
                    message: "Only dentists can update appointment status.",
                });
            }

            if (!["InProgress", "Completed"].includes(nextStatus)) {
                return res.status(400).json({
                    success: false,
                    message: "Status must be InProgress or Completed.",
                });
            }

            const existing = await prisma.appointment.findUnique({
                where: { id },
            });

            if (!existing || existing.dentistId !== profile.id) {
                return res.status(404).json({
                    success: false,
                    message: "Appointment not found.",
                });
            }

            const allowedTransitions: Record<string, string[]> = {
                Pending: ["InProgress", "Completed"],
                Confirmed: ["InProgress", "Completed"],
                CheckedIn: ["InProgress", "Completed"],
                InProgress: ["Completed"],
            };

            if (!(allowedTransitions[existing.status] ?? []).includes(nextStatus)) {
                return res.status(400).json({
                    success: false,
                    message: `Cannot transition appointment from ${existing.status} to ${nextStatus}.`,
                });
            }

            const updated = await prisma.appointment.update({
                where: { id: existing.id },
                data: { status: nextStatus },
            });

            await createAuditLog({
                req,
                action: `DOCTOR_APPOINTMENT_STATUS:${updated.id}:${nextStatus}`,
                userId: profile.id,
            });

            return res.status(200).json({
                success: true,
                message:
                    nextStatus === "InProgress"
                        ? "Consultation started."
                        : "Appointment marked as completed.",
                data: updated,
            });
        } catch (error) {
            console.error("DOCTOR STATUS UPDATE ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to update appointment status.",
            });
        }
    }
);

// POST /appointments/doctor/follow-up - Book Follow-Up Visit
router.post(
    "/doctor/follow-up",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const userRole = res.locals.userRole;
            const profile = res.locals.profile;
            const { sourceAppointmentId, appointmentDate, reason } = req.body;

            if (userRole !== "Dentist" || !profile?.id) {
                return res.status(403).json({
                    success: false,
                    message: "Only dentists can book follow-up visits.",
                });
            }

            if (
                typeof sourceAppointmentId !== "string" ||
                !sourceAppointmentId.trim() ||
                typeof appointmentDate !== "string" ||
                !appointmentDate.trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Source appointment ID and follow-up date/time are required.",
                });
            }

            const source = await prisma.appointment.findUnique({
                where: { id: sourceAppointmentId.trim() },
            });

            if (!source || source.dentistId !== profile.id) {
                return res.status(404).json({
                    success: false,
                    message: "Source appointment not found.",
                });
            }

            const followUpDate = new Date(appointmentDate);
            if (Number.isNaN(followUpDate.getTime()) || followUpDate <= new Date()) {
                return res.status(400).json({
                    success: false,
                    message: "Please select a valid future date and time.",
                });
            }

            const followUpEnd = new Date(followUpDate.getTime() + 30 * 60_000);

            const created = await prisma.appointment.create({
                data: {
                    patientId: source.patientId,
                    dentistId: profile.id,
                    branchId: source.branchId,
                    serviceId: source.serviceId,
                    guestName: source.patientId ? null : source.guestName,
                    guestEmail: source.patientId ? null : source.guestEmail,
                    guestPhone: source.patientId ? null : source.guestPhone,
                    appointmentDate: followUpDate,
                    appointmentEnd: followUpEnd,
                    reason:
                        typeof reason === "string" && reason.trim()
                            ? reason.trim()
                            : "Follow-Up Visit",
                    status: "Confirmed",
                    paymentOption: "PayAtClinic",
                    paymentStatus: "NotRequired",
                },
            });

            await createAuditLog({
                req,
                action: `DOCTOR_BOOK_FOLLOWUP:${created.id}`,
                userId: profile.id,
            });

            return res.status(201).json({
                success: true,
                message: "Follow-up appointment booked successfully.",
                data: created,
            });
        } catch (error) {
            console.error("DOCTOR FOLLOW-UP ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to book follow-up appointment.",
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
                            specialty: true,
                        },
                    },
                    branch: {
                        select: {
                            id: true,
                            name: true,
                            address: true,
                        },
                    },
                    chair: {
                        select: {
                            id: true,
                            name: true,
                            code: true,
                        },
                    },
                    appointmentServices: {
                        select: {
                            id: true,
                            serviceId: true,
                            serviceName: true,
                            durationMins: true,
                            bufferMins: true,
                            unitPrice: true,
                        },
                    },
                    clinicalRecords: {
                        select: {
                            id: true,
                            recordType: true,
                            title: true,
                            createdAt: true,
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

            const canceledAppointments = appointments.filter(
                (appointment) => appointment.status === "Cancelled"
            );

            const pastAppointments = appointments.filter(
                (appointment) =>
                    appointment.status !== "Cancelled" &&
                    (appointment.appointmentDate < now ||
                        appointment.status === "Completed")
            );

            const stats = {
                total: appointments.length,
                upcoming: upcomingAppointments.length,
                completed: appointments.filter(
                    (appointment) => appointment.status === "Completed"
                ).length,
                canceled: canceledAppointments.length,
            };

            return res.status(200).json({
                success: true,
                message: "Patient appointments retrieved successfully.",
                data: {
                    stats,
                    upcomingAppointments,
                    pastAppointments,
                    canceledAppointments,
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

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

// POST /appointments/:id/reschedule - Patient Self-Service (12h Policy)
router.post(
    "/:id/reschedule",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const userRole = res.locals.userRole;
            const profile = res.locals.profile;
            const id = Array.isArray(req.params.id)
                ? req.params.id[0]
                : req.params.id;
            const { appointmentDate } = req.body;

            if (userRole !== "Patient" || !profile?.id) {
                return res.status(403).json({
                    success: false,
                    message: "Only patients can reschedule their appointments.",
                });
            }

            if (
                typeof appointmentDate !== "string" ||
                (!appointmentDate.endsWith("Z") &&
                    !/[+-]\d{2}:\d{2}$/.test(appointmentDate))
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Please provide a valid appointment date with timezone.",
                });
            }

            const newStart = new Date(appointmentDate);
            if (Number.isNaN(newStart.getTime()) || newStart <= new Date()) {
                return res.status(400).json({
                    success: false,
                    message: "Please select a future appointment slot.",
                });
            }

            await releaseExpiredBookingLocks();

            const updated = await prisma.$transaction(
                async (tx) => {
                    const existing = await tx.appointment.findUnique({
                        where: { id },
                        include: {
                            appointmentServices: true,
                            service: true,
                        },
                    });

                    if (!existing || existing.patientId !== profile.id) {
                        throw new Error("NOT_FOUND:Appointment not found.");
                    }

                    if (!["Pending", "Confirmed"].includes(existing.status)) {
                        throw new Error(
                            "POLICY:Only upcoming pending or confirmed appointments can be rescheduled."
                        );
                    }

                    if (
                        existing.appointmentDate.getTime() - Date.now() <
                        TWELVE_HOURS_MS
                    ) {
                        throw new Error(
                            "POLICY:Online rescheduling is only available up to 12 hours before the scheduled appointment. Please contact reception for assistance."
                        );
                    }

                    if (!existing.branchId) {
                        throw new Error(
                            "POLICY:This appointment is missing branch information. Please contact reception."
                        );
                    }

                    const totalDuration =
                        existing.appointmentServices.length > 0
                            ? existing.appointmentServices.reduce(
                                  (sum, s) =>
                                      sum +
                                      s.durationMins +
                                      Math.max(s.bufferMins, 10),
                                  0
                              )
                            : existing.service
                              ? existing.service.durationMins +
                                Math.max(existing.service.bufferMins, 10)
                              : 40;

                    const newEnd = new Date(
                        newStart.getTime() + totalDuration * 60_000
                    );

                    const clinicDate = new Date(
                        newStart.getTime() + 6 * 60 * 60 * 1000
                    )
                        .toISOString()
                        .slice(0, 10);
                    const dayStart = new Date(`${clinicDate}T00:00:00+06:00`);
                    const dayOfWeek = new Date(
                        `${clinicDate}T00:00:00Z`
                    ).getUTCDay();

                    const [schedules, leaves] = await Promise.all([
                        tx.dentistSchedule.findMany({
                            where: {
                                dentistId: existing.dentistId,
                                branchId: existing.branchId,
                                dayOfWeek,
                                isActive: true,
                            },
                            include: { breaks: true },
                        }),
                        tx.dentistLeave.findMany({
                            where: {
                                dentistId: existing.dentistId,
                                startAt: { lt: newEnd },
                                endAt: { gt: newStart },
                            },
                        }),
                    ]);

                    const startMinute = Math.floor(
                        (newStart.getTime() - dayStart.getTime()) / 60_000
                    );
                    const endMinute = startMinute + totalDuration;

                    const validSchedule = schedules.find((schedule) => {
                        if (
                            startMinute < schedule.startMinute ||
                            endMinute > schedule.endMinute ||
                            (startMinute - schedule.startMinute) %
                                SLOT_INTERVAL_MINS !==
                                0
                        ) {
                            return false;
                        }
                        return !schedule.breaks.some(
                            (b) =>
                                startMinute < b.endMinute &&
                                endMinute > b.startMinute
                        );
                    });

                    if (!validSchedule) {
                        throw new Error(
                            "CONFLICT:Selected time is outside the dentist's schedule or overlaps a break."
                        );
                    }

                    if (
                        leaves.some((leave) =>
                            overlaps(
                                newStart,
                                newEnd,
                                leave.startAt,
                                leave.endAt
                            )
                        )
                    ) {
                        throw new Error(
                            "CONFLICT:The dentist is unavailable at the selected time."
                        );
                    }

                    const now = new Date();
                    const activeBookingWhere = {
                        OR: [
                            { status: { not: "PendingLock" as const } },
                            {
                                status: "PendingLock" as const,
                                lockExpiresAt: { gt: now },
                            },
                        ],
                    };

                    const [dentistConflicts, chairs] = await Promise.all([
                        tx.appointment.findMany({
                            where: {
                                id: { not: existing.id },
                                dentistId: existing.dentistId,
                                AND: [
                                    { appointmentDate: { lt: newEnd } },
                                    {
                                        OR: [
                                            {
                                                appointmentEnd: {
                                                    gt: newStart,
                                                },
                                            },
                                            {
                                                appointmentEnd: null,
                                                appointmentDate: {
                                                    gt: new Date(
                                                        newStart.getTime() -
                                                            30 * 60_000
                                                    ),
                                                },
                                            },
                                        ],
                                    },
                                ],
                                status: {
                                    in: ACTIVE_APPOINTMENT_STATUSES as never[],
                                },
                                ...activeBookingWhere,
                            },
                            select: { id: true },
                        }),
                        tx.clinicChair.findMany({
                            where: {
                                branchId: existing.branchId,
                                isActive: true,
                            },
                            orderBy: { name: "asc" },
                        }),
                    ]);

                    if (dentistConflicts.length > 0) {
                        throw new Error(
                            "CONFLICT:This dentist's time slot is already booked."
                        );
                    }

                    const chairConflicts = await tx.appointment.findMany({
                        where: {
                            id: { not: existing.id },
                            branchId: existing.branchId,
                            chairId: { not: null },
                            AND: [
                                { appointmentDate: { lt: newEnd } },
                                {
                                    OR: [
                                        { appointmentEnd: { gt: newStart } },
                                        {
                                            appointmentEnd: null,
                                            appointmentDate: {
                                                gt: new Date(
                                                    newStart.getTime() -
                                                        30 * 60_000
                                                ),
                                            },
                                        },
                                    ],
                                },
                            ],
                            status: {
                                in: ACTIVE_APPOINTMENT_STATUSES as never[],
                            },
                            ...activeBookingWhere,
                        },
                        select: { chairId: true },
                    });

                    const busyChairIds = new Set(
                        chairConflicts.map((c) => c.chairId)
                    );
                    const availableChair = chairs.find(
                        (c) => !busyChairIds.has(c.id)
                    );

                    if (!availableChair) {
                        throw new Error(
                            "CONFLICT:No chair is available for the selected time slot."
                        );
                    }

                    return tx.appointment.update({
                        where: { id: existing.id },
                        data: {
                            appointmentDate: newStart,
                            appointmentEnd: newEnd,
                            chairId: availableChair.id,
                        },
                        include: {
                            dentist: {
                                select: {
                                    id: true,
                                    name: true,
                                    avatar: true,
                                    specialty: true,
                                },
                            },
                            branch: {
                                select: { id: true, name: true, address: true },
                            },
                            chair: {
                                select: { id: true, name: true, code: true },
                            },
                            appointmentServices: true,
                        },
                    });
                },
                { isolationLevel: "Serializable" }
            );

            await createAuditLog({
                req,
                action: `PATIENT_APPOINTMENT_RESCHEDULE:${updated.id}`,
                userId: profile.id,
            });

            return res.status(200).json({
                success: true,
                message: "Appointment rescheduled successfully.",
                data: updated,
            });
        } catch (error) {
            console.error("PATIENT RESCHEDULE ERROR:", error);
            const raw =
                error instanceof Error
                    ? error.message
                    : "Failed to reschedule appointment.";

            if (raw.startsWith("NOT_FOUND:")) {
                return res.status(404).json({
                    success: false,
                    message: raw.replace("NOT_FOUND:", ""),
                });
            }
            if (raw.startsWith("CONFLICT:")) {
                return res.status(409).json({
                    success: false,
                    message: raw.replace("CONFLICT:", ""),
                });
            }
            return res.status(400).json({
                success: false,
                message: raw.replace(/^POLICY:/, ""),
            });
        }
    }
);

// POST /appointments/:id/cancel - Patient Self-Service (12h Policy)
router.post(
    "/:id/cancel",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const userRole = res.locals.userRole;
            const profile = res.locals.profile;
            const id = Array.isArray(req.params.id)
                ? req.params.id[0]
                : req.params.id;
            const reason =
                typeof req.body?.reason === "string"
                    ? req.body.reason.trim()
                    : "";

            if (userRole !== "Patient" || !profile?.id) {
                return res.status(403).json({
                    success: false,
                    message: "Only patients can cancel their appointments.",
                });
            }

            const existing = await prisma.appointment.findUnique({
                where: { id },
            });

            if (!existing || existing.patientId !== profile.id) {
                return res.status(404).json({
                    success: false,
                    message: "Appointment not found.",
                });
            }

            if (!["Pending", "Confirmed"].includes(existing.status)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Only upcoming pending or confirmed appointments can be cancelled.",
                });
            }

            if (
                existing.appointmentDate.getTime() - Date.now() <
                TWELVE_HOURS_MS
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Online cancellation is only allowed up to 12 hours before the appointment. Please contact reception for assistance.",
                });
            }

            const updated = await prisma.appointment.update({
                where: { id: existing.id },
                data: {
                    status: "Cancelled",
                    lockExpiresAt: null,
                    ...(reason
                        ? {
                              reason: existing.reason
                                  ? `${existing.reason} [Cancelled: ${reason}]`
                                  : `Cancelled: ${reason}`,
                          }
                        : {}),
                },
            });

            await createAuditLog({
                req,
                action: `PATIENT_APPOINTMENT_CANCEL:${updated.id}`,
                userId: profile.id,
            });

            return res.status(200).json({
                success: true,
                message: "Appointment cancelled successfully.",
                data: updated,
            });
        } catch (error) {
            console.error("PATIENT CANCEL ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to cancel appointment.",
            });
        }
    }
);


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
            // await releaseExpiredBookingLocks();
            return res.status(400).json({
                success: false,
                message:
                    "Branch, dentist, valid date and at least one service are required.",
            });
        }
        await releaseExpiredBookingLocks();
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
        const dentist = await prisma.user.findUnique({
            where: { id: dentistId },
            select: {
                specialty: true,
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
                category: true,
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
        const requiredCategories = [
            ...new Set(
                services.map((service) =>
                    service.category.trim().toLowerCase()
                )
            ),
        ];

        if (
            requiredCategories.length > 1 ||
            (
                requiredCategories.length === 1 &&
                dentist?.specialty?.trim().toLowerCase() !== requiredCategories[0]
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "This dentist is not qualified for the selected treatment.",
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

        const [leaves, chairs, dentistAppointments, chairAppointments] =
            await Promise.all([
                prisma.dentistLeave.findMany({
                    where: {
                        dentistId,
                        startAt: { lt: dayEnd },
                        endAt: { gt: dayStart },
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

                // Selected dentist's appointments.
                prisma.appointment.findMany({
                    where: {
                        dentistId,
                        branchId,
                        appointmentDate: {
                            gte: dayStart,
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
                        status: true,
                        lockExpiresAt: true,
                    },
                }),

                // All appointments occupying chairs in this branch.
                prisma.appointment.findMany({
                    where: {
                        branchId,
                        chairId: { not: null },
                        appointmentDate: {
                            gte: dayStart,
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

        const isValidAppointment = (appointment: {
            status: string;
            lockExpiresAt: Date | null;
        }) => {
            if (appointment.status !== "PendingLock") return true;

            return Boolean(
                appointment.lockExpiresAt &&
                appointment.lockExpiresAt > now
            );
        };

        const validAppointments = dentistAppointments.filter(
            isValidAppointment
        );

        const validChairAppointments = chairAppointments.filter(
            isValidAppointment
        );

        console.log("========== BOOKING AVAILABILITY DEBUG ==========");
        console.log("Date:", date);
        console.log("Day of Week:", dayOfWeek);
        console.log("Current Time:", now.toISOString());

        console.log(
            "Schedules:",
            schedules.map((s) => ({
                startMinute: s.startMinute,
                endMinute: s.endMinute,
                isActive: s.isActive,
                breaks: s.breaks.map((b) => ({
                    startMinute: b.startMinute,
                    endMinute: b.endMinute,
                })),
            }))
        );

        console.log("Active Chairs:", chairs);
        console.log("Dentist Leaves:", leaves);
        console.log("Dentist Appointments:", validAppointments);
        console.log("Chair Appointments:", validChairAppointments);
        console.log("Required Duration:", totalDuration);

        const slots: {
            startTime: string;
            endTime: string;
            availableChairs: {
                id: string;
                name: string;
            }[];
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
                        validChairAppointments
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

                    const availableChairs = chairs
                        .filter((chair) => !busyChairIds.has(chair.id))
                        .map((chair) => ({
                            id: chair.id,
                            name: chair.name,
                        }));

                    if (availableChairs.length === 0) continue;

                    slots.push({
                        startTime: slotStart.toISOString(),
                        endTime: slotEnd.toISOString(),
                        availableChairs,
                    });
                }
            }
        }

        console.log("Generated Slots:", slots.length);
        console.log("Generated Slot Details:", slots);
        console.log("===============================================");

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
 * GET /appointments/doctors?branchId=...&serviceIds=id1,id2
 */
router.get("/doctors", async (req: Request, res: Response) => {
    try {
        const branchId =
            typeof req.query.branchId === "string"
                ? req.query.branchId
                : undefined;

        const serviceIds =
            typeof req.query.serviceIds === "string"
                ? [...new Set(req.query.serviceIds.split(",").filter(Boolean))]
                : [];

        let requiredCategory: string | undefined;

        if (serviceIds.length > 0) {
            const services = await prisma.dentalService.findMany({
                where: {
                    id: { in: serviceIds },
                    isActive: true,
                },
                select: {
                    id: true,
                    category: true,
                },
            });

            if (services.length !== serviceIds.length) {
                return res.status(400).json({
                    success: false,
                    message: "One or more selected services are invalid.",
                });
            }

            const categories = [
                ...new Set(
                    services.map((service) =>
                        service.category.trim().toLowerCase()
                    )
                ),
            ];

            if (categories.length > 1) {
                return res.status(200).json({
                    success: true,
                    message: "Selected treatments require different specialties.",
                    data: [],
                });
            }

            requiredCategory = categories[0];
        }

        const dentistWhere = {
            role: "Dentist" as const,
            isActive: true,
            ...(requiredCategory
                ? {
                    specialty: {
                        equals: requiredCategory,
                        mode: "insensitive" as const,
                    },
                }
                : {}),
        };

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
                    dentist: dentistWhere,
                },
                select: {
                    dentist: {
                        select: {
                            id: true,
                            name: true,
                            avatar: true,
                            email: true,
                            phone: true,
                            specialty: true,
                        },
                    },
                },
                orderBy: {
                    dentist: {
                        name: "asc",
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
            where: dentistWhere,
            select: {
                id: true,
                name: true,
                avatar: true,
                email: true,
                phone: true,
                specialty: true,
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


const CALENDAR_ROLES = ["ClinicAdmin", "Receptionist"];

const canManageCalendar = (res: Response) => {
    if (!CALENDAR_ROLES.includes(res.locals.userRole)) {
        res.status(403).json({
            success: false,
            message: "You are not authorized to manage the clinic calendar.",
        });
        return false;
    }
    return true;
};

// ============================================
// ADMIN CALENDAR - CHAIR MANAGEMENT
// ============================================

// GET /appointments/chairs?branchId=...
router.get("/chairs", authenticate, async (req: Request, res: Response) => {
    try {
        if (!canManageCalendar(res)) return;

        const branchId = req.query.branchId;

        if (typeof branchId !== "string" || !branchId.trim()) {
            return res.status(400).json({
                success: false,
                message: "Branch ID is required.",
            });
        }

        const chairs = await prisma.clinicChair.findMany({
            where: { branchId },
            orderBy: { name: "asc" },
        });

        return res.status(200).json({
            success: true,
            data: chairs,
        });
    } catch (error) {
        console.error("GET CHAIRS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch chairs.",
        });
    }
});

// POST /appointments/chairs
router.post("/chairs", authenticate, async (req: Request, res: Response) => {
    try {
        if (!canManageCalendar(res)) return;

        const { branchId, name, code } = req.body;

        if (
            typeof branchId !== "string" ||
            !branchId.trim() ||
            typeof name !== "string" ||
            !name.trim() ||
            typeof code !== "string" ||
            !code.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Branch, chair name and code are required.",
            });
        }

        const branch = await prisma.branch.findFirst({
            where: { id: branchId, isActive: true },
        });

        if (!branch) {
            return res.status(404).json({
                success: false,
                message: "Active branch not found.",
            });
        }

        const normalizedCode = code.trim().toUpperCase();

        const chair = await prisma.clinicChair.create({
            data: {
                branchId,
                name: name.trim(),
                code: normalizedCode,
            },
        });

        return res.status(201).json({
            success: true,
            message: "Chair created successfully.",
            data: chair,
        });
    } catch (error) {
        if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "P2002"
        ) {
            return res.status(409).json({
                success: false,
                message: "This chair code already exists in the branch.",
            });
        }

        console.error("CREATE CHAIR ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create chair.",
        });
    }
});

// PATCH /appointments/chairs/:id
router.patch(
    "/chairs/:id",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            if (!canManageCalendar(res)) return;

            const id = req.params.id;

            if (typeof id !== "string") {
                return res.status(400).json({
                    success: false,
                    message: "Invalid chair ID.",
                });
            }
            const { name, code, isActive } = req.body;

            if (
                (name !== undefined &&
                    (typeof name !== "string" || !name.trim())) ||
                (code !== undefined &&
                    (typeof code !== "string" || !code.trim())) ||
                (isActive !== undefined && typeof isActive !== "boolean")
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid chair update data.",
                });
            }

            if (
                name === undefined &&
                code === undefined &&
                isActive === undefined
            ) {
                return res.status(400).json({
                    success: false,
                    message: "No update data provided.",
                });
            }

            const existing = await prisma.clinicChair.findUnique({
                where: { id },
            });

            if (!existing) {
                return res.status(404).json({
                    success: false,
                    message: "Chair not found.",
                });
            }

            const chair = await prisma.clinicChair.update({
                where: { id },
                data: {
                    ...(name !== undefined && { name: name.trim() }),
                    ...(code !== undefined && {
                        code: code.trim().toUpperCase(),
                    }),
                    ...(isActive !== undefined && { isActive }),
                },
            });

            return res.status(200).json({
                success: true,
                message: "Chair updated successfully.",
                data: chair,
            });
        } catch (error) {
            if (
                error &&
                typeof error === "object" &&
                "code" in error &&
                error.code === "P2002"
            ) {
                return res.status(409).json({
                    success: false,
                    message: "This chair code already exists in the branch.",
                });
            }

            console.error("UPDATE CHAIR ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to update chair.",
            });
        }
    }
);

// GET /appointments/calendar/schedule?branchId=...&date=YYYY-MM-DD
router.get(
    "/calendar/schedule",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            if (!canManageCalendar(res)) return;

            const { branchId, date } = req.query;

            if (
                typeof branchId !== "string" ||
                !branchId.trim() ||
                typeof date !== "string" ||
                !isValidDateString(date)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Branch and valid date are required.",
                });
            }

            const branch = await prisma.branch.findFirst({
                where: { id: branchId, isActive: true },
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

            const dayOfWeek = new Date(
                `${date}T00:00:00Z`
            ).getUTCDay();

            const { start, end } = getClinicDayRange(date);

            const [assignments, chairs] = await Promise.all([
                prisma.dentistBranch.findMany({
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
                            },
                        },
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
                        isActive: true,
                    },
                    orderBy: { name: "asc" },
                }),
            ]);

            const dentistIds = assignments.map(
                (item) => item.dentist.id
            );

            const [schedules, leaves] = await Promise.all([
                prisma.dentistSchedule.findMany({
                    where: {
                        branchId,
                        dentistId: { in: dentistIds },
                        dayOfWeek,
                        isActive: true,
                    },
                    include: {
                        breaks: true,
                    },
                    orderBy: {
                        startMinute: "asc",
                    },
                }),

                prisma.dentistLeave.findMany({
                    where: {
                        dentistId: { in: dentistIds },
                        startAt: { lt: end },
                        endAt: { gt: start },
                    },
                    select: {
                        dentistId: true,
                        startAt: true,
                        endAt: true,
                    },
                }),
            ]);

            const doctors = assignments.map(({ dentist }) => {
                const doctorSchedules = schedules
                    .filter((item) => item.dentistId === dentist.id)
                    .map((item) => ({
                        id: item.id,
                        startMinute: item.startMinute,
                        endMinute: item.endMinute,
                        breaks: item.breaks.map((breakItem) => ({
                            id: breakItem.id,
                            startMinute: breakItem.startMinute,
                            endMinute: breakItem.endMinute,
                        })),
                    }));

                const doctorLeaves = leaves
                    .filter((leave) => leave.dentistId === dentist.id)
                    .map((leave) => ({
                        startAt: leave.startAt,
                        endAt: leave.endAt,
                    }));

                return {
                    ...dentist,
                    schedules: doctorSchedules,
                    leaves: doctorLeaves,
                };
            });

            // const workingSchedules = schedules.filter(
            //     (schedule) =>
            //         !leaves.some(
            //             (leave) =>
            //                 leave.dentistId === schedule.dentistId &&
            //                 leave.startAt < end &&
            //                 leave.endAt > start
            //         )
            // );
            const workingSchedules = schedules;

            const startMinute =
                workingSchedules.length > 0
                    ? Math.min(
                        ...workingSchedules.map((item) => item.startMinute)
                    )
                    : null;

            const endMinute =
                workingSchedules.length > 0
                    ? Math.max(
                        ...workingSchedules.map((item) => item.endMinute)
                    )
                    : null;

            return res.status(200).json({
                success: true,
                data: {
                    date,
                    branch,
                    dayOfWeek,
                    startMinute,
                    endMinute,
                    doctors,
                    chairs,
                },
            });
        } catch (error) {
            console.error("GET CALENDAR SCHEDULE ERROR:", error);

            return res.status(500).json({
                success: false,
                message: "Failed to fetch calendar schedule.",
            });
        }
    }
);

// ============================================
// ADMIN CALENDAR - APPOINTMENTS
// ============================================

// GET /appointments/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
// Optional: branchId, dentistId, chairId, status
router.get(
    "/calendar",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            if (!canManageCalendar(res)) return;

            const { from, to, branchId, dentistId, chairId, status } =
                req.query;

            if (
                typeof from !== "string" ||
                typeof to !== "string" ||
                !isValidDateString(from) ||
                !isValidDateString(to)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Valid from and to dates are required.",
                });
            }

            const { start } = getClinicDayRange(from);
            const { end } = getClinicDayRange(to);

            if (start >= end) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid calendar date range.",
                });
            }
            await releaseExpiredBookingLocks();
            const appointments = await prisma.appointment.findMany({
                where: {
                    appointmentDate: {
                        gte: start,
                        lt: end,
                    },
                    ...(typeof branchId === "string" && { branchId }),
                    ...(typeof dentistId === "string" && { dentistId }),
                    ...(typeof chairId === "string" && { chairId }),
                    ...(typeof status === "string" && {
                        status: status as never,
                    }),
                },
                include: {
                    patient: {
                        select: {
                            id: true,
                            name: true,
                            email: true,
                            phone: true,
                            avatar: true,
                        },
                    },
                    dentist: {
                        select: {
                            id: true,
                            name: true,
                            avatar: true,
                        },
                    },
                    branch: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    chair: {
                        select: {
                            id: true,
                            name: true,
                            code: true,
                        },
                    },
                    service: {
                        select: {
                            id: true,
                            name: true,
                            durationMins: true,
                        },
                    },
                    appointmentServices: true,
                },
                orderBy: {
                    appointmentDate: "asc",
                },
            });

            return res.status(200).json({
                success: true,
                data: appointments,
            });
        } catch (error) {
            console.error("GET CALENDAR APPOINTMENTS ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to fetch calendar appointments.",
            });
        }
    }
);

// GET /appointments/calendar/waiting-room?date=YYYY-MM-DD
router.get(
    "/calendar/waiting-room",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            if (!canManageCalendar(res)) return;

            const date = req.query.date;

            if (
                typeof date !== "string" ||
                !isValidDateString(date)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "A valid date is required.",
                });
            }

            const { start, end } = getClinicDayRange(date);

            const appointments = await prisma.appointment.findMany({
                where: {
                    appointmentDate: {
                        gte: start,
                        lt: end,
                    },
                    status: "CheckedIn",
                },
                include: {
                    patient: {
                        select: {
                            id: true,
                            name: true,
                            phone: true,
                        },
                    },
                    dentist: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    chair: {
                        select: {
                            id: true,
                            name: true,
                            code: true,
                        },
                    },
                    service: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
                orderBy: {
                    updatedAt: "asc",
                },
            });

            return res.status(200).json({
                success: true,
                data: appointments.map((appointment) => ({
                    ...appointment,
                    patientName:
                        appointment.patient?.name ||
                        appointment.guestName ||
                        "Guest Patient",
                    patientPhone:
                        appointment.patient?.phone ||
                        appointment.guestPhone,
                    checkedInAt: appointment.updatedAt,
                    waitingMinutes: Math.max(
                        0,
                        Math.floor(
                            (Date.now() -
                                appointment.updatedAt.getTime()) /
                            60_000
                        )
                    ),
                })),
            });
        } catch (error) {
            console.error("GET WAITING ROOM ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to fetch waiting room.",
            });
        }
    }
);

// PATCH /appointments/calendar/:id/status
router.patch(
    "/calendar/:id/status",
    authenticate,
    async (req: Request, res: Response) => {
        try {
            if (!canManageCalendar(res)) return;

            const id = req.params.id;
            const { status } = req.body;

            if (typeof id !== "string" || !id.trim()) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid appointment ID.",
                });
            }

            const allowedStatuses = [
                "CheckedIn",
                "InProgress",
                "Completed",
                "Cancelled",
            ];

            if (!allowedStatuses.includes(status)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid appointment status.",
                });
            }

            const appointment = await prisma.appointment.findUnique({
                where: { id },
            });

            if (!appointment) {
                return res.status(404).json({
                    success: false,
                    message: "Appointment not found.",
                });
            }

            const allowedTransitions: Record<string, string[]> = {
                Pending: ["CheckedIn", "Cancelled"],
                Confirmed: ["CheckedIn", "Cancelled"],
                CheckedIn: ["InProgress", "Cancelled"],
                InProgress: ["Completed"],
            };

            if (
                !allowedTransitions[appointment.status]?.includes(status)
            ) {
                return res.status(409).json({
                    success: false,
                    message: `Cannot change appointment from ${appointment.status} to ${status}.`,
                });
            }

            const updated = await prisma.appointment.update({
                where: { id },
                data: {
                    status,
                    ...(status === "Cancelled" && {
                        lockExpiresAt: null,
                    }),
                },
            });

            return res.status(200).json({
                success: true,
                message: "Appointment status updated successfully.",
                data: updated,
            });
        } catch (error) {
            console.error("UPDATE APPOINTMENT STATUS ERROR:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to update appointment status.",
            });
        }
    }
);


export default router;
