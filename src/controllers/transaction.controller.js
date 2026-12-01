const Transaction = require('../models/transaction.model');
const User = require('../models/user.model');
const AppError = require('../utils/AppError');
const responseManager = require('../utils/responseManager');
const { getTransactionMonthFilter } = require('../utils/transactionMonthFilter');
const formatTransaction = require('../utils/formatTransaction');

const notifyPartner = async (user, transaction) => {
    const connection = user.myFriends.find((friend) => friend.connectionType === 'Partner');

    if (connection && connection.user && connection.user.toString() !== user._id.toString()) {
        try {
            const partner = await User.exists({
                _id: connection.user,
                isActive: true,
                myFriends: { $elemMatch: { user: user._id, connectionType: 'Partner' } }
            });

            if (partner) {
                const { sendNotificationToUser } = require('../services/notification.service');
                const result = await sendNotificationToUser(
                    connection.user,
                    {
                        title: 'New partner transaction',
                        body: `${user.name} created a transaction.`
                    },
                    {
                        type: 'partner_transaction',
                        screen: 'transactions',
                        transactionId: transaction._id
                    }
                );

                if (result.failureCount) {
                    console.error('Partner transaction notification delivery failed:', result);
                }
            }
        } catch (error) {
            console.error('Failed to send partner transaction notification:', error);
        }
    }
};

const createTransaction = async (req, res) => {
    const {
        name,
        amount,
        type,
        category,
        englishDate,
        nepaliDate,
        iconColor,
        note
    } = req.body;

    // Find category belonging to the authenticated user
    const selectedCategory = req.user.categories.id(category);

    if (!selectedCategory || !selectedCategory.isActive) {
        throw new AppError('Invalid or inactive category', 400);
    }

    // Ensure category type matches transaction type
    if (selectedCategory.type !== type) {
        throw new AppError(
            'Category type does not match transaction type',
            400
        );
    }

    const transaction = await Transaction.create({
        user: req.user._id,
        name,
        amount,
        type,
        category,
        englishDate,
        nepaliDate,
        iconColor,
        note
    });

    await notifyPartner(req.user, transaction);

    return responseManager.success(
        res,
        201,
        'Transaction created successfully',
        { transaction }
    );
};

const getTransactions = async (req, res) => {
    const { calendar, year, month } = req.validated.query;

    const filter = {
        user: req.user._id
    };

    if (calendar) {
        Object.assign(filter, getTransactionMonthFilter({ calendar, year, month }));
    }

    // Fetch transactions and calculate summary simultaneously
    const [transactions, summaryResult, categorySummaryResult] = await Promise.all([
        Transaction.find(filter)
            .sort({ englishDate: -1, createdAt: -1 })
            .lean(),

        Transaction.aggregate([
            { $match: filter },
            {
                $group: {
                    _id: null,

                    totalIncome: {
                        $sum: {
                            $cond: [
                                { $eq: ['$type', 'income'] },
                                '$amount',
                                0
                            ]
                        }
                    },

                    totalExpense: {
                        $sum: {
                            $cond: [
                                { $eq: ['$type', 'expense'] },
                                '$amount',
                                0
                            ]
                        }
                    },

                    totalTransactions: {
                        $sum: 1
                    }
                }
            }
        ]),

        Transaction.aggregate([
            { $match: filter },
            {
                $group: {
                    _id: {
                        category: '$category',
                        type: '$type'
                    },
                    totalAmount: { $sum: '$amount' },
                    totalTransactions: { $sum: 1 }
                }
            }
        ])
    ]);

    const categoryMap = new Map(
        req.user.categories.map((category) => [
            category._id.toString(),
            category
        ])
    );

    const formattedTransactions = transactions.map((transaction) => {
        const category = categoryMap.get(
            transaction.category.toString()
        );

        return formatTransaction(transaction, category);
    });

    const summary = summaryResult[0] || {
        totalIncome: 0,
        totalExpense: 0,
        totalTransactions: 0
    };

    const categorySummary = categorySummaryResult.map((result) => {
        const category = categoryMap.get(result._id.category.toString());

        return {
            category: category
                ? {
                    _id: category._id,
                    label: category.label,
                    value: category.value,
                    icon: category.icon
                }
                : null,
            type: result._id.type,
            totalAmount: result.totalAmount,
            totalTransactions: result.totalTransactions
        };
    });

    const remainingExpenseLimit = req.user.monthlyLimit - summary.totalExpense
    const hasExpenseLimitReached = remainingExpenseLimit <= 0

    return responseManager.success(
        res,
        200,
        'Transactions fetched successfully',
        {
            filter: calendar && year && month ? { calendar, year, month } : null,
            summary: {
                totalTransactions: summary.totalTransactions,
                totalIncome: summary.totalIncome,
                totalExpense: summary.totalExpense,
                monthlyLimit: req.user.monthlyLimit,
                remainingExpenseLimit,
                hasExpenseLimitReached,
                categorySummary
            },
            transactions: formattedTransactions
        }
    );
};

const updateTransaction = async (req, res) => {
    const { id } = req.params;

    const transaction = await Transaction.findOne({
        _id: id,
        user: req.user._id
    });

    if (!transaction) {
        throw new AppError('Transaction not found', 404);
    }

    const updatedType = req.body.type || transaction.type;
    const updatedCategoryId = req.body.category || transaction.category;

    // Find the category belonging to the authenticated user
    const selectedCategory = req.user.categories.id(updatedCategoryId);

    if (!selectedCategory || !selectedCategory.isActive) {
        throw new AppError('Invalid or inactive category', 400);
    }

    // Ensure category type matches transaction type
    if (selectedCategory.type !== updatedType) {
        throw new AppError(
            'Category type does not match transaction type',
            400
        );
    }

    Object.assign(transaction, req.body);

    await transaction.save();

    return responseManager.success(
        res,
        200,
        'Transaction updated successfully',
        {
            transaction: {
                ...transaction.toObject(),
                category: {
                    _id: selectedCategory._id,
                    label: selectedCategory.label,
                    value: selectedCategory.value,
                    icon: selectedCategory.icon
                }
            }
        }
    );
};

const deleteTransaction = async (req, res) => {
    const { id } = req.params;

    const transaction = await Transaction.findOneAndDelete({
        _id: id,
        user: req.user._id
    });

    if (!transaction) {
        throw new AppError('Transaction not found', 404);
    }

    return responseManager.success(
        res,
        200,
        'Transaction deleted successfully'
    );
};

module.exports = {
    createTransaction, getTransactions, updateTransaction, deleteTransaction
};