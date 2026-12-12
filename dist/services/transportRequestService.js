"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTransportRequest = createTransportRequest;
exports.listTransportRequests = listTransportRequests;
exports.getTransportRequestById = getTransportRequestById;
exports.cancelTransportRequest = cancelTransportRequest;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const authorizationService_1 = require("./authorizationService");
const ACTIVE_REPRESENTATIVE_STATUS = "ACTIVE";
const REQUEST_CANCELLABLE_STATUSES = [client_1.TripStatus.REQUESTED, client_1.TripStatus.QUOTING];
async function isActiveRepresentativeForCustomer(customerId, representativeId) {
    const link = await db_1.prisma.customerRepresentative.findFirst({
        where: {
            customerId,
            representativeId,
            status: ACTIVE_REPRESENTATIVE_STATUS,
            revokedAt: null,
        },
    });
    return Boolean(link);
}
async function createTransportRequest(payload, currentUser) {
    const { customerId: requestedCustomerId, origin, destination, pickupAddress, pickupLatitude, pickupLongitude, destinationAddress, destinationLatitude, destinationLongitude, distanceMeters, estimatedDurationSeconds, routePolyline, vehicleDetailId, make, model, year, registrationNumber, color, travelDateTime, notes, } = payload;
    const { engineCC, vehicleType, capacity } = payload;
    const role = currentUser.role;
    let customerId;
    let authorizedRepresentativeId = null;
    if (role === client_1.UserRole.CUSTOMER) {
        customerId = currentUser.userId;
        if (requestedCustomerId && requestedCustomerId !== customerId) {
            throw new AppError_1.AppError("Customers may only create requests for themselves", 403);
        }
    }
    else if (role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        if (!requestedCustomerId) {
            throw new AppError_1.AppError("customerId is required for authorized representatives", 400);
        }
        if (!(await isActiveRepresentativeForCustomer(requestedCustomerId, currentUser.userId))) {
            throw new AppError_1.AppError("Representative is not authorized for this customer", 403);
        }
        customerId = requestedCustomerId;
        authorizedRepresentativeId = currentUser.userId;
    }
    else {
        throw new AppError_1.AppError("Only customers and authorized representatives may create transport requests", 403);
    }
    const customer = await db_1.prisma.user.findUnique({ where: { id: customerId } });
    if (!customer) {
        throw new AppError_1.AppError("Customer not found", 404);
    }
    let resolvedVehicleDetailId = vehicleDetailId?.trim();
    if (!resolvedVehicleDetailId) {
        if (!make || !model || !registrationNumber || year === undefined || year === null) {
            throw new AppError_1.AppError("Vehicle details are required: make, model, year, and registrationNumber", 400);
        }
        const normalizedYear = Number(year);
        if (!Number.isFinite(normalizedYear)) {
            throw new AppError_1.AppError("Vehicle year must be a valid number", 400);
        }
        const normalizedRegistrationNumber = registrationNumber.trim();
        const normalizedMake = make.trim();
        const normalizedModel = model.trim();
        const normalizedColor = color?.trim();
        const existingVehicleDetail = await db_1.prisma.vehicleDetail.findFirst({
            where: {
                registrationNumber: normalizedRegistrationNumber,
                year: normalizedYear,
            },
        });
        if (existingVehicleDetail) {
            resolvedVehicleDetailId = existingVehicleDetail.id;
        }
        else {
            const createdVehicleDetail = await db_1.prisma.vehicleDetail.create({
                data: {
                    make: normalizedMake,
                    model: normalizedModel,
                    year: normalizedYear,
                    registrationNumber: normalizedRegistrationNumber,
                    color: normalizedColor || null,
                    engineCC: engineCC ? Number(engineCC) : undefined,
                    vehicleType: vehicleType ? String(vehicleType).trim() : undefined,
                    capacity: capacity ? Number(capacity) : undefined,
                },
            });
            resolvedVehicleDetailId = createdVehicleDetail.id;
        }
    }
    else {
        const existingVehicleDetail = await db_1.prisma.vehicleDetail.findUnique({ where: { id: resolvedVehicleDetailId } });
        if (!existingVehicleDetail) {
            throw new AppError_1.AppError("Vehicle detail not found", 404);
        }
    }
    return db_1.prisma.transportRequest.create({
        data: {
            customerId,
            authorizedRepresentativeId,
            origin,
            destination,
            pickupAddress,
            pickupLatitude,
            pickupLongitude,
            destinationAddress,
            destinationLatitude,
            destinationLongitude,
            distanceMeters,
            estimatedDurationSeconds,
            routePolyline,
            travelDateTime: travelDateTime ? new Date(travelDateTime) : undefined,
            notes: notes ? String(notes).trim() : undefined,
            vehicleDetailId: resolvedVehicleDetailId,
            status: client_1.TripStatus.REQUESTED,
        },
    });
}
async function listTransportRequests(currentUser) {
    if (currentUser.role === client_1.UserRole.CUSTOMER) {
        return db_1.prisma.transportRequest.findMany({ where: { customerId: currentUser.userId } });
    }
    if (currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const links = await db_1.prisma.customerRepresentative.findMany({
            where: {
                representativeId: currentUser.userId,
                status: ACTIVE_REPRESENTATIVE_STATUS,
                revokedAt: null,
            },
            select: { customerId: true },
        });
        const customerIds = links.map((link) => link.customerId);
        if (customerIds.length === 0) {
            return [];
        }
        return db_1.prisma.transportRequest.findMany({ where: { customerId: { in: customerIds } } });
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        await (0, authorizationService_1.getDriverProfileForCurrentUser)(currentUser);
        return db_1.prisma.transportRequest.findMany({
            where: { status: { in: [client_1.TripStatus.REQUESTED, client_1.TripStatus.QUOTING] } },
            orderBy: { createdAt: "desc" },
            include: {
                vehicleDetail: {
                    select: {
                        make: true,
                        model: true,
                        year: true,
                        color: true,
                        engineCC: true,
                        vehicleType: true,
                        capacity: true,
                    },
                },
            },
        });
    }
    throw new AppError_1.AppError("Unauthorized", 401);
}
async function getTransportRequestById(id, currentUser) {
    const request = await db_1.prisma.transportRequest.findUnique({ where: { id } });
    if (!request) {
        throw new AppError_1.AppError("Transport request not found", 404);
    }
    if (currentUser.role === client_1.UserRole.CUSTOMER) {
        if (request.customerId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return request;
    }
    if (currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const authorized = request.authorizedRepresentativeId === currentUser.userId ||
            (await isActiveRepresentativeForCustomer(request.customerId, currentUser.userId));
        if (!authorized) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return request;
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        await (0, authorizationService_1.getDriverProfileForCurrentUser)(currentUser);
        return request;
    }
    throw new AppError_1.AppError("Unauthorized", 401);
}
async function cancelTransportRequest(id, currentUser) {
    const request = await getTransportRequestById(id, currentUser);
    if (!REQUEST_CANCELLABLE_STATUSES.includes(request.status)) {
        throw new AppError_1.AppError("Transport request cannot be cancelled in its current status", 400);
    }
    return db_1.prisma.transportRequest.update({
        where: { id },
        data: { status: client_1.TripStatus.CANCELLED },
    });
}
