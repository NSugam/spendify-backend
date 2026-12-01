const mongoose = require('mongoose');
const Transaction = require('../models/transaction.model');
const User = require('../models/user.model');
const AppError = require('../utils/AppError');
const responseManager = require('../utils/responseManager');
const { getCurrentTransactionMonth, getTransactionMonthFilter } = require('../utils/transactionMonthFilter');
const formatTransaction = require('../utils/formatTransaction');
const { PARTNER_REMINDERS, PARTNER_REMINDER_COOLDOWN_MINUTES } = require('../constants/partnerReminders');

const getPartnerSummary = async (req, res) => {
    const connection = req.user.myFriends.find((friend) => friend.connectionType === 'Partner');

    if (!connection || !connection.user || connection.user.equals(req.user._id)) {
        throw new AppError('Partner not found', 404);
    }

    const partner = await User.findOne({
        _id: connection.user,
        isActive: true,
        myFriends: { $elemMatch: { user: req.user._id, connectionType: 'Partner' } }
    }).select('_id currency categories name username userImageUrl monthlyLimit');

    if (!partner) {
        throw new AppError('Partner not found', 404);
    }

    if (req.user.currency !== partner.currency) {
        throw new AppError('Partner currencies must match', 409);
    }

    const { calendar, year, month, page, limit, categoryId, partnerOnly } = req.validated.query;
    const filter = calendar
        ? { calendar, year, month }
        : getCurrentTransactionMonth(req.user.dateFormat);

    if (categoryId) {
        filter.categoryId = categoryId;
    }

    if (partnerOnly) {
        filter.partnerOnly = true;
    }

    const transactionFilter = {
        user: partnerOnly ? partner._id : { $in: [req.user._id, partner._id] },
        ...getTransactionMonthFilter(filter)
    };

    if (categoryId) {
        transactionFilter.category = new mongoose.Types.ObjectId(categoryId);
    }

    const [transactions, result, categorySummaryResult] = await Promise.all([
        Transaction.find(transactionFilter)
            .sort({ englishDate: -1, createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        Transaction.aggregate([
            {
                $match: transactionFilter
            },
            {
                $group: {
                    _id: null,
                    totalIncome: {
                        $sum: { $cond: [{ $eq: ['$type', 'income'] }, '$amount', 0] }
                    },
                    totalExpense: {
                        $sum: { $cond: [{ $eq: ['$type', 'expense'] }, '$amount', 0] }
                    },
                    totalTransactions: { $sum: 1 }
                }
            }
        ]),
        Transaction.aggregate([
            {
                $match: transactionFilter
            },
            {
                $group: {
                    _id: {
                        user: '$user',
                        category: '$category',
                        type: '$type'
                    },
                    totalAmount: { $sum: '$amount' },
                    totalTransactions: { $sum: 1 }
                }
            }
        ])
    ]);

    const { totalIncome, totalExpense, totalTransactions } = result[0] || {
        totalIncome: 0,
        totalExpense: 0,
        totalTransactions: 0
    };
    const usersById = new Map(
        [req.user, partner].map((user) => [
            user._id.toString(),
            {
                profile: {
                    _id: user._id,
                    name: user.name,
                    username: user.username,
                    userImageUrl: user.userImageUrl || null
                },
                categories: new Map(user.categories.map((category) => [category._id.toString(), category]))
            }
        ])
    );
    const formattedTransactions = transactions.map((transaction) => {
        const owner = usersById.get(transaction.user.toString());

        if (!owner) {
            throw new AppError('Unable to identify transaction owner', 500);
        }

        const category = owner.categories.get(transaction.category.toString());
        return { ...formatTransaction(transaction, category), owner: owner.profile };
    });
    const categorySummaryByKey = new Map();
    const preferredUsers = partnerOnly ? [partner, req.user] : [req.user, partner];
    const preferredCategories = new Map();

    preferredUsers.forEach((user) => {
        user.categories.forEach((category) => {
            const key = `${category.type}:${category.value}`;

            if (!preferredCategories.has(key)) {
                preferredCategories.set(key, category);
            }
        });
    });

    categorySummaryResult.forEach((summaryItem) => {
        const owner = usersById.get(summaryItem._id.user.toString());

        if (!owner) {
            throw new AppError('Unable to identify transaction owner', 500);
        }

        const category = owner.categories.get(summaryItem._id.category.toString());
        const key = category
            ? `${summaryItem._id.type}:${category.value}`
            : `${summaryItem._id.user}:${summaryItem._id.category}:${summaryItem._id.type}`;
        const existing = categorySummaryByKey.get(key);

        if (existing) {
            existing.totalAmount += summaryItem.totalAmount;
            existing.totalTransactions += summaryItem.totalTransactions;
            return;
        }

        const displayCategory = category
            ? preferredCategories.get(key) || category
            : null;

        categorySummaryByKey.set(key, {
            category: category
                ? {
                    _id: displayCategory._id,
                    label: displayCategory.label,
                    value: displayCategory.value,
                    icon: displayCategory.icon
                }
                : null,
            type: summaryItem._id.type,
            totalAmount: summaryItem.totalAmount,
            totalTransactions: summaryItem.totalTransactions
        });
    });
    const categorySummary = Array.from(categorySummaryByKey.values());

    const monthlyLimit = partnerOnly ? partner.monthlyLimit : req.user.monthlyLimit + partner.monthlyLimit
    const remainingExpenseLimit = monthlyLimit - totalExpense
    const hasExpenseLimitReached = remainingExpenseLimit <= 0

    return responseManager.success(res, 200, 'Partner summary fetched successfully', {
        filter,
        pagination: {
            page,
            limit,
            totalTransactions,
            totalPages: Math.ceil(totalTransactions / limit)
        },
        currency: req.user.currency,
        summary: {
            totalIncome,
            totalExpense,
            netThisMonth: totalIncome - totalExpense,
            monthlyLimit,
            remainingExpenseLimit,
            hasExpenseLimitReached,
            categorySummary
        },
        transactions: formattedTransactions,
    });
};

const notifyPartner = async (req, res) => {
    const firstName = req.user.name.split(' ')[0] ?? "Partner"
    const connection = req.user.myFriends.find((friend) => friend.connectionType === 'Partner');

    if (!connection || !connection.user || connection.user.equals(req.user._id)) {
        throw new AppError('Partner not found', 404);
    }

    const partner = await User.findOne({
        _id: connection.user,
        isActive: true,
        myFriends: { $elemMatch: { user: req.user._id, connectionType: 'Partner' } }
    }).select('_id');

    if (!partner) {
        throw new AppError('Partner not found', 404);
    }

    const { sendNotificationToUser } = require('../services/notification.service');
    const redis = require('../config/redis');
    const { type, title, body, screen } = PARTNER_REMINDERS[req.body.reminder];
    const cooldownKey = `partner_reminder:${req.user._id}:${req.body.reminder}`;

    // Atomically claim the cooldown slot; fail open if Redis is unavailable.
    let claimed = true;
    try {
        claimed = (await redis.set(cooldownKey, '1', 'EX', PARTNER_REMINDER_COOLDOWN_MINUTES * 60, 'NX')) === 'OK';
    } catch (error) {
        console.error('Partner reminder rate limit check failed:', error.message);
    }

    if (!claimed) {
        const retryAfter = Math.max(await redis.ttl(cooldownKey).catch(() => 0), 1);
        res.set('Retry-After', String(retryAfter));
        throw new AppError(`Please wait ${Math.ceil(retryAfter / 60)} minute(s) before sending this reminder again`, 429);
    }

    let result;
    try {
        result = await sendNotificationToUser(
            partner._id,
            { title, body: body(firstName) },
            { type, ...(screen && { screen }), senderId: req.user._id }
        );
    } catch (error) {
        await redis.del(cooldownKey).catch(() => { });
        throw error;
    }

    if (!result.success) {
        await redis.del(cooldownKey).catch(() => { });
        throw new AppError('Partner has no active devices to notify', 409);
    }

    return responseManager.success(res, 200, 'Partner notified successfully', {
        reminder: req.body.reminder,
        successCount: result.successCount,
        failureCount: result.failureCount
    });
};

module.exports = { getPartnerSummary, notifyPartner };
