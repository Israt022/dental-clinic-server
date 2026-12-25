import { Request, Response, Router } from "express";
import prisma from "../lib/prisma";
import authenticate from "../middleware/auth";
import requireMfa from "../middleware/requireMfa";
import createAuditLog from "./audit";
import { AppointmentStatus } from "../generated/prisma/enums";

const router = Router();

const ACTIVE_STATUSES: AppointmentStatus[] = [
    AppointmentStatus.PendingLock,
    AppointmentStatus.Pending,
    AppointmentStatus.Confirmed,
    AppointmentStatus.CheckedIn,
    AppointmentStatus.InProgress,
];

const DEFAULT_TIMEZONE = "Asia/Dhaka";
const DEFAULT_APPOINTMENT_DURATION_MINUTES = 30;

type BreakInput = {
    startMinute: number;
    endMinute: number;
    label?: string | null;
};

type ShiftInput = {
    dayOfWeek: number;
    startMinute: number;
    endMinute: number;
    breaks?: BreakInput[];
    isActive?: boolean;
};

type LocalDateParts = {
    dateKey: string;
    dayOfWeek: number;
    minuteOfDay: number;
};

type AppointmentForConflict = {
    id: string;
    branchId: string | null;
    appointmentDate: Date;
    appointmentEnd: Date | null;
};

type AffectedAppointment = {
    id: string;
    branchId: string | null;
};

const getDentistId = (res: Response): string | null => {
    if (res.locals.userRole !== "Dentist") return null;
    return res.locals.profile?.id ?? null;
};

const getRouteParam = (
    value: string | string[] | undefined
): string | null => {
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
};

const isReceptionStaff = (res: Response): boolean =>
    ["Receptionist", "ClinicAdmin"].includes(res.locals.userRole);

const isValidDate = (value: unknown): value is Date =>
    value instanceof Date && !Number.isNaN(value.getTime());

const parseDate = (value: unknown): Date | null => {
    if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) {
        return null;
    }

    const parsed = value instanceof Date
        ? new Date(value.getTime())
        : new Date(value);
    return isValidDate(parsed) ? parsed : null;
};

const isValidMinute = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 1440;

const overlaps = (
    startA: number,
    endA: number,
    startB: number,
    endB: number
): boolean => startA < endB && endA > startB;

const normalizeTimezone = (timezone?: string | null): string => {
    if (!timezone?.trim()) return DEFAULT_TIMEZONE;

    try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
        return timezone;
    } catch {
        return DEFAULT_TIMEZONE;
    }
};

/**
 * Convert an absolute Date into the local weekday/date/minute used by a branch.
 * Schedule minute values are interpreted in the branch's configured timezone.
 */
const getLocalDateParts = (
    date: Date,
    timezone?: string | null
): LocalDateParts => {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: normalizeTimezone(timezone),
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(date);

    const get = (type: string): string =>
        parts.find((part) => part.type === type)?.value ?? "";

    const weekdays: Record<string, number> = {
        Sun: 0,
        Mon: 1,
        Tue: 2,
        Wed: 3,
        Thu: 4,
        Fri: 5,
        Sat: 6,
    };

    const hour = Number(get("hour"));
    const minute = Number(get("minute"));

    return {
        dateKey: `${get("year")}-${get("month")}-${get("day")}`,
        dayOfWeek: weekdays[get("weekday")],
        minuteOfDay: hour * 60 + minute,
    };
};

const getAppointmentEnd = (
    appointment: Pick<AppointmentForConflict, "appointmentDate" | "appointmentEnd">
): Date =>
    appointment.appointmentEnd ??
    new Date(
        appointment.appointmentDate.getTime() +
            DEFAULT_APPOINTMENT_DURATION_MINUTES * 60 * 1000
    );

/**
 * Validate the complete replacement payload before any existing schedule is deleted.
 * Empty arrays are allowed and mean that the dentist has no recurring shifts
 * for this branch.
 */
const validateShifts = (
    input: unknown
): { error: string | null; shifts: ShiftInput[] } => {
    if (!Array.isArray(input)) {
        return { error: "Shifts must be an array.", shifts: [] };
    }

    const shifts = input as ShiftInput[];

    for (const shift of shifts) {
        if (!shift || typeof shift !== "object") {
            return { error: "Invalid shift data.", shifts: [] };
        }

        if (
            !Number.isInteger(shift.dayOfWeek) ||
            shift.dayOfWeek < 0 ||
            shift.dayOfWeek > 6
        ) {
            return { error: "Invalid day of week.", shifts: [] };
        }

        if (
            !isValidMinute(shift.startMinute) ||
            !isValidMinute(shift.endMinute) ||
            shift.startMinute >= shift.endMinute ||
            shift.endMinute > 1440
        ) {
            return { error: "Invalid shift start or end time.", shifts: [] };
        }

        if (
            shift.isActive !== undefined &&
            typeof shift.isActive !== "boolean"
        ) {
            return { error: "Shift isActive must be a boolean.", shifts: [] };
        }

        const breaks = shift.breaks ?? [];

        if (!Array.isArray(breaks)) {
            return { error: "Breaks must be an array.", shifts: [] };
        }

        for (const item of breaks) {
            if (
                !item ||
                !isValidMinute(item.startMinute) ||
                !isValidMinute(item.endMinute) ||
                item.startMinute >= item.endMinute
            ) {
                return { error: "Invalid break time.", shifts: [] };
            }

            if (
                item.startMinute < shift.startMinute ||
                item.endMinute > shift.endMinute
            ) {
                return {
                    error: "Lunch/sterilization breaks must be inside their shift.",
                    shifts: [],
                };
            }

            if (
                item.label !== undefined &&
                item.label !== null &&
                typeof item.label !== "string"
            ) {
                return { error: "Break label must be a string.", shifts: [] };
            }
        }

        const normalizedBreaks = [...breaks].sort(
            (a, b) => a.startMinute - b.startMinute
        );

        for (let index = 1; index < normalizedBreaks.length; index++) {
            if (
                overlaps(
                    normalizedBreaks[index - 1].startMinute,
                    normalizedBreaks[index - 1].endMinute,
                    normalizedBreaks[index].startMinute,
                    normalizedBreaks[index].endMinute
                )
            ) {
                return { error: "Breaks cannot overlap.", shifts: [] };
            }
        }
    }

    for (let index = 0; index < shifts.length; index++) {
        for (let nextIndex = index + 1; nextIndex < shifts.length; nextIndex++) {
            const current = shifts[index];
            const next = shifts[nextIndex];

            if (
                current.dayOfWeek === next.dayOfWeek &&
                overlaps(
                    current.startMinute,
                    current.endMinute,
                    next.startMinute,
                    next.endMinute
                )
            ) {
                return {
                    error: "Shifts cannot overlap on the same day.",
                    shifts: [],
                };
            }
        }
    }

    return { error: null, shifts };
};

const ensureBranchAssignment = async (
    dentistId: string,
    branchId: string
) => {
    const assignment = await prisma.dentistBranch.findUnique({
        where: {
            dentistId_branchId: {
                dentistId,
                branchId,
            },
        },
        include: {
            branch: {
                select: {
                    id: true,
                    name: true,
                    isActive: true,
                    timezone: true,
                },
            },
        },
    });

    if (!assignment || !assignment.branch.isActive) return null;
    return assignment.branch;
};

/**
 * One alert is created per affected branch. The ReceptionAlert model already
 * stores branchId, dentistId and appointmentIds; no additional model is needed.
 */
const createReceptionAlerts = async (
    tx: any,
    params: {
        dentistId: string;
        appointments: AffectedAppointment[];
        type: string;
        title: string;
        message: string;
    }
): Promise<void> => {
    if (!params.appointments.length) return;

    const grouped = new Map<string, string[]>();

    for (const appointment of params.appointments) {
        const key = appointment.branchId ?? "unassigned";
        const ids = grouped.get(key) ?? [];
        ids.push(appointment.id);
        grouped.set(key, ids);
    }

    for (const [branchId, appointmentIds] of grouped.entries()) {
        await tx.receptionAlert.create({
            data: {
                branchId: branchId === "unassigned" ? null : branchId,
                dentistId: params.dentistId,
                type: params.type,
                title: params.title,
                message: params.message,
                appointmentIds,
            },
        });
    }
};

/**
 * A null appointmentEnd is treated consistently as a 30-minute appointment.
 * The lower bound includes appointments beginning up to 30 minutes before
 * the leave starts, which the previous query could miss.
 */
const findAppointmentsOverlappingPeriod = async (
    dentistId: string,
    start: Date,
    end: Date
): Promise<AffectedAppointment[]> => {
    const earliestPossibleStart = new Date(
        start.getTime() - DEFAULT_APPOINTMENT_DURATION_MINUTES * 60 * 1000
    );

    return prisma.appointment.findMany({
        where: {
            dentistId,
            status: { in: ACTIVE_STATUSES },
            appointmentDate: { lt: end },
            OR: [
                { appointmentEnd: { gt: start } },
                {
                    appointmentEnd: null,
                    appointmentDate: { gte: earliestPossibleStart },
                },
            ],
        },
        select: {
            id: true,
            branchId: true,
            appointmentDate: true,
            appointmentEnd: true,
        },
        orderBy: { appointmentDate: "asc" },
    }).then((appointments) =>
        appointments
            .filter((appointment) =>
                getAppointmentEnd(appointment).getTime() > start.getTime()
            )
            .map(({ id, branchId }) => ({ id, branchId }))
    );
};

const getFutureAppointments = async (
    dentistId: string,
    branchId: string
): Promise<AppointmentForConflict[]> => {
    return prisma.appointment.findMany({
        where: {
            dentistId,
            branchId,
            status: { in: ACTIVE_STATUSES },
            appointmentDate: { gte: new Date() },
        },
        select: {
            id: true,
            branchId: true,
            appointmentDate: true,
            appointmentEnd: true,
        },
        orderBy: { appointmentDate: "asc" },
    });
};

/**
 * Check whether each appointment remains fully inside one active shift and
 * does not intersect a lunch/sterilization break in the branch timezone.
 */
const findAppointmentsOutsideSchedule = (
    appointments: AppointmentForConflict[],
    shifts: ShiftInput[],
    timezone: string
): AffectedAppointment[] => {
    return appointments
        .filter((appointment) => {
            const start = getLocalDateParts(appointment.appointmentDate, timezone);
            const end = getLocalDateParts(getAppointmentEnd(appointment), timezone);

            // Overnight appointments cannot be represented by this weekly
            // same-day shift template, so they need reception review.
            if (start.dateKey !== end.dateKey) return true;

            const dayShifts = shifts.filter(
                (shift) => shift.isActive !== false && shift.dayOfWeek === start.dayOfWeek
            );

            const startMinute = start.minuteOfDay;
            const endMinute = end.minuteOfDay;

            return !dayShifts.some((shift) => {
                const fullyInsideShift =
                    startMinute >= shift.startMinute &&
                    endMinute <= shift.endMinute;

                if (!fullyInsideShift) return false;

                const intersectsBreak = (shift.breaks ?? []).some((item) =>
                    overlaps(
                        startMinute,
                        endMinute,
                        item.startMinute,
                        item.endMinute
                    )
                );

                return !intersectsBreak;
            });
        })
        .map(({ id, branchId }) => ({ id, branchId }));
};

const createAudit = async (
    req: Request,
    action: string,
    userId: string
): Promise<void> => {
    await createAuditLog({ req, action, userId });
};

// All routes require authenticated users with completed MFA.
router.use(authenticate, requireMfa);

// GET /doctor/availability
// Returns active assigned branches, their schedules and upcoming leave blocks.
router.get("/", async (_req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);

        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const [branches, leaves] = await Promise.all([
            prisma.dentistBranch.findMany({
                where: {
                    dentistId,
                    branch: { isActive: true },
                },
                include: {
                    branch: {
                        select: {
                            id: true,
                            name: true,
                            address: true,
                            timezone: true,
                        },
                    },
                },
                orderBy: { branch: { name: "asc" } },
            }),
            prisma.dentistLeave.findMany({
                where: {
                    dentistId,
                    endAt: { gte: new Date() },
                },
                orderBy: { startAt: "asc" },
            }),
        ]);

        const assignedBranchIds = branches.map((item) => item.branch.id);

        // Never return schedules belonging to branches the dentist is no
        // longer assigned to, or branches that have been deactivated.
        const schedules = assignedBranchIds.length
            ? await prisma.dentistSchedule.findMany({
                  where: {
                      dentistId,
                      branchId: { in: assignedBranchIds },
                  },
                  include: {
                      breaks: { orderBy: { startMinute: "asc" } },
                  },
                  orderBy: [
                      { branchId: "asc" },
                      { dayOfWeek: "asc" },
                      { startMinute: "asc" },
                  ],
              })
            : [];

        return res.status(200).json({
            success: true,
            data: {
                branches: branches.map((item) => item.branch),
                schedules,
                leaves,
            },
        });
    } catch (error) {
        console.error("GET DOCTOR AVAILABILITY ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch doctor availability.",
        });
    }
});

// PUT /doctor/availability/weekly/:branchId
// Explicitly replaces the weekly template for one assigned branch.
router.put("/weekly/:branchId", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        const branchId = getRouteParam(req.params.branchId);

        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        if (!branchId) {
            return res.status(400).json({
                success: false,
                message: "Branch ID is required.",
            });
        }

        const branch = await ensureBranchAssignment(dentistId, branchId);

        if (!branch) {
            return res.status(403).json({
                success: false,
                message: "You are not assigned to this active branch.",
            });
        }

        const validation = validateShifts(req.body?.shifts);

        if (validation.error) {
            return res.status(400).json({
                success: false,
                message: validation.error,
            });
        }

        const shifts = validation.shifts.map((shift) => ({
            ...shift,
            breaks: shift.breaks ?? [],
            isActive: shift.isActive !== false,
        }));

        const appointments = await getFutureAppointments(dentistId, branchId);
        const affectedAppointments = findAppointmentsOutsideSchedule(
            appointments,
            shifts,
            branch.timezone
        );

        const savedSchedules = await prisma.$transaction(async (tx) => {
            const existingSchedules = await tx.dentistSchedule.findMany({
                where: { dentistId, branchId },
                select: { id: true },
            });

            const scheduleIds = existingSchedules.map((item) => item.id);

            if (scheduleIds.length) {
                await tx.dentistScheduleBreak.deleteMany({
                    where: { scheduleId: { in: scheduleIds } },
                });
            }

            await tx.dentistSchedule.deleteMany({
                where: { dentistId, branchId },
            });

            const createdSchedules = [];

            for (const shift of shifts) {
                const created = await tx.dentistSchedule.create({
                    data: {
                        dentistId,
                        branchId,
                        dayOfWeek: shift.dayOfWeek,
                        startMinute: shift.startMinute,
                        endMinute: shift.endMinute,
                        isActive: shift.isActive,
                        breaks: {
                            create: shift.breaks.map((item) => ({
                                startMinute: item.startMinute,
                                endMinute: item.endMinute,
                                label: item.label?.trim() || null,
                            })),
                        },
                    },
                    include: {
                        breaks: { orderBy: { startMinute: "asc" } },
                    },
                });

                createdSchedules.push(created);
            }

            await createReceptionAlerts(tx, {
                dentistId,
                appointments: affectedAppointments,
                type: "SCHEDULE_CHANGED",
                title: "Doctor availability changed",
                message: `${affectedAppointments.length} existing appointment(s) may need rescheduling because the weekly availability changed at ${branch.name}.`,
            });

            return createdSchedules;
        });

        await createAudit(req, "DOCTOR_WEEKLY_AVAILABILITY_UPDATED", dentistId);

        return res.status(200).json({
            success: true,
            message: "Weekly availability updated successfully.",
            data: {
                schedules: savedSchedules,
                affectedAppointmentCount: affectedAppointments.length,
            },
        });
    } catch (error) {
        console.error("UPDATE WEEKLY AVAILABILITY ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update weekly availability.",
        });
    }
});

// POST /doctor/availability/leaves
// Creates a date-specific leave or conference block.
router.post("/leaves", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);

        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        const { startAt, endAt, reason } = req.body ?? {};
        const start = parseDate(startAt);
        const end = parseDate(endAt);

        if (!start || !end || start >= end) {
            return res.status(400).json({
                success: false,
                message: "A valid leave start and end date are required.",
            });
        }

        if (start <= new Date()) {
            return res.status(400).json({
                success: false,
                message: "Leave must start in the future.",
            });
        }

        if (
            reason !== undefined &&
            reason !== null &&
            typeof reason !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "Leave reason must be a string.",
            });
        }

        const existingLeave = await prisma.dentistLeave.findFirst({
            where: {
                dentistId,
                startAt: { lt: end },
                endAt: { gt: start },
            },
            select: { id: true },
        });

        if (existingLeave) {
            return res.status(409).json({
                success: false,
                message: "This leave period overlaps an existing leave.",
            });
        }

        const affectedAppointments = await findAppointmentsOverlappingPeriod(
            dentistId,
            start,
            end
        );

        const leave = await prisma.$transaction(async (tx) => {
            const createdLeave = await tx.dentistLeave.create({
                data: {
                    dentistId,
                    startAt: start,
                    endAt: end,
                    reason: typeof reason === "string" ? reason.trim() || null : null,
                },
            });

            await createReceptionAlerts(tx, {
                dentistId,
                appointments: affectedAppointments,
                type: "DOCTOR_LEAVE_CREATED",
                title: "Doctor leave requires appointment review",
                message: `${affectedAppointments.length} existing appointment(s) overlap with a new doctor leave/conference block.`,
            });

            return createdLeave;
        });

        await createAudit(req, "DOCTOR_LEAVE_CREATED", dentistId);

        return res.status(201).json({
            success: true,
            message: "Leave created successfully.",
            data: {
                leave,
                affectedAppointmentCount: affectedAppointments.length,
            },
        });
    } catch (error) {
        console.error("CREATE DOCTOR LEAVE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to create doctor leave.",
        });
    }
});

// PATCH /doctor/availability/leaves/:id
router.patch("/leaves/:id", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        const id = getRouteParam(req.params.id);

        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        if (!id) {
            return res.status(400).json({
                success: false,
                message: "Leave ID is required.",
            });
        }

        const existing = await prisma.dentistLeave.findFirst({
            where: { id, dentistId },
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Leave record not found.",
            });
        }

        const body = req.body ?? {};
        const start =
            body.startAt !== undefined ? parseDate(body.startAt) : existing.startAt;
        const end =
            body.endAt !== undefined ? parseDate(body.endAt) : existing.endAt;
        const reason = body.reason;

        if (!start || !end || start >= end || start <= new Date()) {
            return res.status(400).json({
                success: false,
                message: "Invalid leave date range. Leave must be in the future.",
            });
        }

        if (
            reason !== undefined &&
            reason !== null &&
            typeof reason !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "Leave reason must be a string.",
            });
        }

        const overlappingLeave = await prisma.dentistLeave.findFirst({
            where: {
                dentistId,
                id: { not: id },
                startAt: { lt: end },
                endAt: { gt: start },
            },
            select: { id: true },
        });

        if (overlappingLeave) {
            return res.status(409).json({
                success: false,
                message: "This leave period overlaps another leave.",
            });
        }

        const affectedAppointments = await findAppointmentsOverlappingPeriod(
            dentistId,
            start,
            end
        );

        const updated = await prisma.$transaction(async (tx) => {
            const updatedLeave = await tx.dentistLeave.update({
                where: { id },
                data: {
                    startAt: start,
                    endAt: end,
                    ...(reason !== undefined
                        ? {
                              reason:
                                  typeof reason === "string"
                                      ? reason.trim() || null
                                      : null,
                          }
                        : {}),
                },
            });

            await createReceptionAlerts(tx, {
                dentistId,
                appointments: affectedAppointments,
                type: "DOCTOR_LEAVE_UPDATED",
                title: "Doctor leave updated",
                message: `${affectedAppointments.length} existing appointment(s) overlap with an updated doctor leave.`,
            });

            return updatedLeave;
        });

        await createAudit(req, "DOCTOR_LEAVE_UPDATED", dentistId);

        return res.status(200).json({
            success: true,
            message: "Leave updated successfully.",
            data: {
                leave: updated,
                affectedAppointmentCount: affectedAppointments.length,
            },
        });
    } catch (error) {
        console.error("UPDATE DOCTOR LEAVE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update doctor leave.",
        });
    }
});

// DELETE /doctor/availability/leaves/:id
router.delete("/leaves/:id", async (req: Request, res: Response) => {
    try {
        const dentistId = getDentistId(res);
        const id = getRouteParam(req.params.id);

        if (!dentistId) {
            return res.status(403).json({
                success: false,
                message: "Dentist access required.",
            });
        }

        if (!id) {
            return res.status(400).json({
                success: false,
                message: "Leave ID is required.",
            });
        }

        const existing = await prisma.dentistLeave.findFirst({
            where: { id, dentistId },
            select: { id: true },
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Leave record not found.",
            });
        }

        await prisma.dentistLeave.delete({
            where: { id: existing.id },
        });

        await createAudit(req, "DOCTOR_LEAVE_DELETED", dentistId);

        return res.status(200).json({
            success: true,
            message: "Leave removed successfully.",
        });
    } catch (error) {
        console.error("DELETE DOCTOR LEAVE ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to delete doctor leave.",
        });
    }
});

// GET /doctor/availability/alerts
// Receptionist and ClinicAdmin can see unread schedule/leave alerts.
// Existing ReceptionAlert data is branch-tagged; this route retains the
// current clinic-wide reception visibility because no receptionist-to-branch
// membership relation is used by the supplied backend implementation.
router.get("/alerts", async (_req: Request, res: Response) => {
    try {
        if (!isReceptionStaff(res)) {
            return res.status(403).json({
                success: false,
                message: "Reception or Clinic Admin access required.",
            });
        }

        const alerts = await prisma.receptionAlert.findMany({
            where: { isRead: false },
            orderBy: { createdAt: "desc" },
        });

        return res.status(200).json({
            success: true,
            data: alerts,
        });
    } catch (error) {
        console.error("GET RECEPTION ALERTS ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to fetch reception alerts.",
        });
    }
});

// PATCH /doctor/availability/alerts/:id/read
router.patch("/alerts/:id/read", async (req: Request, res: Response) => {
    try {
        if (!isReceptionStaff(res)) {
            return res.status(403).json({
                success: false,
                message: "Reception or Clinic Admin access required.",
            });
        }

        const id = getRouteParam(req.params.id);

        if (!id) {
            return res.status(400).json({
                success: false,
                message: "Alert ID is required.",
            });
        }

        const alert = await prisma.receptionAlert.findUnique({
            where: { id },
        });

        if (!alert) {
            return res.status(404).json({
                success: false,
                message: "Alert not found.",
            });
        }

        if (alert.isRead) {
            return res.status(200).json({
                success: true,
                message: "Alert is already marked as read.",
                data: alert,
            });
        }

        const updated = await prisma.receptionAlert.update({
            where: { id },
            data: {
                isRead: true,
                readAt: new Date(),
            },
        });

        return res.status(200).json({
            success: true,
            message: "Alert marked as read.",
            data: updated,
        });
    } catch (error) {
        console.error("MARK RECEPTION ALERT READ ERROR:", error);
        return res.status(500).json({
            success: false,
            message: "Failed to update reception alert.",
        });
    }
});

export default router;
