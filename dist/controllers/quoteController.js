"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createQuote = createQuote;
exports.listQuotes = listQuotes;
exports.getQuote = getQuote;
exports.chooseQuote = chooseQuote;
exports.listDriverQuotes = listDriverQuotes;
const quoteService_1 = require("../services/quoteService");
const AppError_1 = require("../errors/AppError");
async function createQuote(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { amount, fuelBudget, message } = req.body;
        const { transportRequestId } = req.params;
        const quote = await (0, quoteService_1.createDriverQuote)(transportRequestId, { amount, fuelBudget, message }, req.user);
        res.status(201).json({ data: quote });
    }
    catch (error) {
        next(error);
    }
}
async function listQuotes(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { transportRequestId } = req.params;
        const quotes = await (0, quoteService_1.listQuotesForTransportRequest)(transportRequestId, req.user);
        res.status(200).json({ data: quotes });
    }
    catch (error) {
        next(error);
    }
}
async function getQuote(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { id } = req.params;
        const quote = await (0, quoteService_1.getQuoteById)(id, req.user);
        res.status(200).json({ data: quote });
    }
    catch (error) {
        next(error);
    }
}
async function chooseQuote(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { id } = req.params;
        const quote = await (0, quoteService_1.selectQuote)(id, req.user);
        res.status(200).json({ data: quote });
    }
    catch (error) {
        next(error);
    }
}
async function listDriverQuotes(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const quotes = await (0, quoteService_1.listMyQuotes)(req.user);
        res.status(200).json({ data: quotes });
    }
    catch (error) {
        next(error);
    }
}
