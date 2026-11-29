const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../src/models/user.model');
const Transaction = require('../src/models/transaction.model');
const { getPartnerSummary } = require('../src/controllers/partner.controller');
const { getTransactions } = require('../src/controllers/transaction.controller');
const { getTransactionsSchema } = require('../src/validations/transaction.validation');
const { getPartnerSummarySchema } = require('../src/validations/partner.validation');
const { getCurrentTransactionMonth, getTransactionMonthFilter } = require('../src/utils/transactionMonthFilter');

const userId = new mongoose.Types.ObjectId();
const partnerId = new mongoose.Types.ObjectId();

const makeRequest = (query = {}) => ({
    user: {
        _id: userId,
        name: 'Current User',
        username: 'current_user',
        userImageUrl: 'https://example.com/current.png',
        currency: 'Rs.',
        dateFormat: 'en',
        categories: [],
        myFriends: [{ user: partnerId, connectionType: 'Partner' }]
    },
    validated: { query: { page: 1, limit: 20, ...query } }
});

const response = () => ({
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

const mockTransactions = (t, transactions = []) => {
    let offset = 0;
    let size = 0;
    const limit = t.mock.fn((value) => {
        size = value;
        return { lean: async () => transactions.slice(offset, offset + size) };
    });
    const skip = t.mock.fn((value) => {
        offset = value;
        return { limit };
    });
    const sort = t.mock.fn(() => ({ skip }));
    const find = t.mock.method(Transaction, 'find', () => ({ sort }));
    return { find, sort, skip, limit };
};

test('partner summary scopes both users to the selected month and returns the combined net', async (t) => {
    const findPartner = t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    const { find, sort } = mockTransactions(t);
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => [
        { totalIncome: 1500, totalExpense: 900, totalTransactions: 42 }
    ]);
    const req = makeRequest({ calendar: 'english', year: 2026, month: 12 });
    const res = response();

    await getPartnerSummary(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data, {
        filter: { calendar: 'english', year: 2026, month: 12 },
        currency: 'Rs.',
        summary: { totalIncome: 1500, totalExpense: 900, netThisMonth: 600 },
        transactions: [],
        pagination: { page: 1, limit: 20, totalTransactions: 42, totalPages: 3 }
    });
    assert.deepEqual(findPartner.mock.calls[0].arguments[0], {
        _id: partnerId,
        isActive: true,
        myFriends: { $elemMatch: { user: userId, connectionType: 'Partner' } }
    });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$match, {
        user: { $in: [userId, partnerId] },
        englishDate: {
            $gte: new Date('2026-11-30T18:15:00.000Z'),
            $lt: new Date('2026-12-31T18:15:00.000Z')
        }
    });
    assert.deepEqual(find.mock.calls[0].arguments[0], aggregate.mock.calls[0].arguments[0][0].$match);
    assert.deepEqual(sort.mock.calls[0].arguments[0], { englishDate: -1, createdAt: -1, _id: -1 });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][1].$group, {
        _id: null,
        totalIncome: { $sum: { $cond: [{ $eq: ['$type', 'income'] }, '$amount', 0] } },
        totalExpense: { $sum: { $cond: [{ $eq: ['$type', 'expense'] }, '$amount', 0] } },
        totalTransactions: { $sum: 1 }
    });
});

test('partner summary returns zero totals for an empty Nepali month', async (t) => {
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    mockTransactions(t);
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const res = response();

    await getPartnerSummary(makeRequest({ calendar: 'nepali', year: 2083, month: 1 }), res);

    assert.deepEqual(res.body.data.summary, { totalIncome: 0, totalExpense: 0, netThisMonth: 0 });
    assert.deepEqual(res.body.data.transactions, []);
    assert.deepEqual(res.body.data.pagination, { page: 1, limit: 20, totalTransactions: 0, totalPages: 0 });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$match, {
        user: { $in: [userId, partnerId] },
        'nepaliDate.year': 2083,
        'nepaliDate.month': 1
    });
});

test('category filter applies to both the list and the full-month summary', async (t) => {
    const categoryId = new mongoose.Types.ObjectId();
    const transaction = { user: partnerId, category: categoryId, amount: 25, name: 'Lunch' };
    const partnerCategory = { _id: categoryId, label: 'Food', value: 'food', icon: 'meal' };
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [partnerCategory] })
    }));
    const { find } = mockTransactions(t, [transaction]);
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => [{
        totalIncome: 0, totalExpense: 25, totalTransactions: 1
    }]);
    const req = makeRequest({
        calendar: 'nepali', year: 2083, month: 1, categoryId: categoryId.toString()
    });
    const res = response();

    await getPartnerSummary(req, res);

    const match = aggregate.mock.calls[0].arguments[0][0].$match;
    assert.deepEqual(find.mock.calls[0].arguments[0], match);
    assert.deepEqual(match, {
        user: { $in: [userId, partnerId] },
        'nepaliDate.year': 2083,
        'nepaliDate.month': 1,
        category: categoryId
    });
    assert.ok(match.category instanceof mongoose.Types.ObjectId);
    assert.equal(res.body.data.filter.categoryId, categoryId.toString());
    assert.equal(res.body.data.transactions[0].category.label, 'Food');
    assert.deepEqual(res.body.data.summary, { totalIncome: 0, totalExpense: 25, netThisMonth: -25 });
    assert.equal(res.body.data.pagination.totalTransactions, 1);
});

test('a category with no matching transactions returns an empty summary', async (t) => {
    const categoryId = new mongoose.Types.ObjectId().toString();
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    mockTransactions(t);
    t.mock.method(Transaction, 'aggregate', async () => []);
    const res = response();

    await getPartnerSummary(makeRequest({ categoryId }), res);

    assert.equal(res.body.data.filter.categoryId, categoryId);
    assert.deepEqual(res.body.data.transactions, []);
    assert.deepEqual(res.body.data.summary, { totalIncome: 0, totalExpense: 0, netThisMonth: 0 });
    assert.equal(res.body.data.pagination.totalTransactions, 0);
});

test('partnerOnly filters the partner transactions and summary together with other filters', async (t) => {
    const categoryId = new mongoose.Types.ObjectId();
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    const { find, skip, limit } = mockTransactions(t);
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => [{
        totalIncome: 100, totalExpense: 25, totalTransactions: 3
    }]);
    const req = makeRequest({
        calendar: 'nepali', year: 2083, month: 1,
        categoryId: categoryId.toString(), partnerOnly: true, page: 2, limit: 2
    });
    const res = response();

    await getPartnerSummary(req, res);

    const match = aggregate.mock.calls[0].arguments[0][0].$match;
    assert.deepEqual(match, {
        user: partnerId,
        'nepaliDate.year': 2083,
        'nepaliDate.month': 1,
        category: categoryId
    });
    assert.deepEqual(find.mock.calls[0].arguments[0], match);
    assert.equal(skip.mock.calls[0].arguments[0], 2);
    assert.equal(limit.mock.calls[0].arguments[0], 2);
    assert.equal(res.body.data.filter.partnerOnly, true);
    assert.deepEqual(res.body.data.summary, { totalIncome: 100, totalExpense: 25, netThisMonth: 75 });
    assert.deepEqual(res.body.data.pagination, { page: 2, limit: 2, totalTransactions: 3, totalPages: 2 });
});

test('partnerOnly=false retains both users in the transaction filter', async (t) => {
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    const { find } = mockTransactions(t);
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const req = makeRequest({ ...getPartnerSummarySchema.parse({ partnerOnly: 'false' }) });

    await getPartnerSummary(req, response());

    assert.deepEqual(find.mock.calls[0].arguments[0].user, { $in: [userId, partnerId] });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$match, find.mock.calls[0].arguments[0]);
});

test('partner summary includes each user transaction with its own category', async (t) => {
    const categoryId = new mongoose.Types.ObjectId();
    const missingCategoryId = new mongoose.Types.ObjectId();
    const ownCategory = { _id: categoryId, label: 'Salary', value: 'salary', icon: 'work', isActive: true };
    const partnerCategory = { _id: categoryId, label: 'Food', value: 'food', icon: 'meal', isActive: true };
    const transactions = [
        { user: partnerId, category: categoryId, amount: 25, name: 'Lunch' },
        { user: userId, category: categoryId, amount: 100, name: 'Pay' },
        { user: userId, category: missingCategoryId, amount: 10, name: 'Other' }
    ];
    const req = makeRequest({ calendar: 'english', year: 2026, month: 12 });
    req.user.categories = [ownCategory];
    const select = t.mock.fn(async () => ({
        _id: partnerId,
        name: 'Partner User',
        username: 'partner_user',
        currency: 'Rs.',
        categories: [partnerCategory]
    }));
    t.mock.method(User, 'findOne', () => ({ select }));
    mockTransactions(t, transactions);
    t.mock.method(Transaction, 'aggregate', async () => [{ totalIncome: 100, totalExpense: 35, totalTransactions: 3 }]);
    const res = response();

    await getPartnerSummary(req, res);

    assert.equal(select.mock.calls[0].arguments[0], '_id currency categories name username userImageUrl');
    assert.deepEqual(res.body.data.transactions, [
        {
            ...transactions[0],
            category: { _id: categoryId, label: 'Food', value: 'food', icon: 'meal' },
            owner: { _id: partnerId, name: 'Partner User', username: 'partner_user', userImageUrl: null }
        },
        {
            ...transactions[1],
            category: { _id: categoryId, label: 'Salary', value: 'salary', icon: 'work' },
            owner: { _id: userId, name: 'Current User', username: 'current_user', userImageUrl: 'https://example.com/current.png' }
        },
        {
            ...transactions[2],
            category: null,
            owner: { _id: userId, name: 'Current User', username: 'current_user', userImageUrl: 'https://example.com/current.png' }
        }
    ]);
    assert.deepEqual(res.body.data.summary, { totalIncome: 100, totalExpense: 35, netThisMonth: 65 });
});

test('pagination limits the list but keeps whole-month totals, including beyond the last page', async (t) => {
    const categoryId = new mongoose.Types.ObjectId();
    const transactions = Array.from({ length: 5 }, (_, index) => ({
        _id: new mongoose.Types.ObjectId(),
        user: index % 2 ? partnerId : userId,
        category: categoryId,
        amount: index + 1
    }));
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    const { skip, limit } = mockTransactions(t, transactions);
    t.mock.method(Transaction, 'aggregate', async () => [{
        totalIncome: 100, totalExpense: 25, totalTransactions: 5
    }]);
    const req = makeRequest({ page: 2, limit: 2 });
    const res = response();

    await getPartnerSummary(req, res);

    assert.deepEqual(res.body.data.transactions.map((transaction) => transaction._id), [
        transactions[2]._id, transactions[3]._id
    ]);
    assert.equal(skip.mock.calls[0].arguments[0], 2);
    assert.equal(limit.mock.calls[0].arguments[0], 2);
    assert.deepEqual(res.body.data.summary, { totalIncome: 100, totalExpense: 25, netThisMonth: 75 });
    assert.deepEqual(res.body.data.pagination, { page: 2, limit: 2, totalTransactions: 5, totalPages: 3 });

    req.validated.query.page = 4;
    const beyondLastPage = response();
    await getPartnerSummary(req, beyondLastPage);
    assert.deepEqual(beyondLastPage.body.data.transactions, []);
    assert.deepEqual(beyondLastPage.body.data.pagination, {
        page: 4, limit: 2, totalTransactions: 5, totalPages: 3
    });
    assert.deepEqual(beyondLastPage.body.data.summary, res.body.data.summary);
});

test('omitted filters use the user calendar and allow a negative net', async (t) => {
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.', categories: [] })
    }));
    mockTransactions(t);
    t.mock.method(Transaction, 'aggregate', async () => [{ totalIncome: 100, totalExpense: 250, totalTransactions: 2 }]);
    const req = makeRequest();
    req.user.dateFormat = 'np';
    const res = response();
    const expectedMonth = getCurrentTransactionMonth('np');

    await getPartnerSummary(req, res);

    assert.deepEqual(res.body.data.filter, expectedMonth);
    assert.equal(res.body.data.summary.netThisMonth, -150);
});

test('partner summary rejects absent, non-mutual, and mismatched-currency partners', async (t) => {
    let partner = null;
    t.mock.method(User, 'findOne', () => ({ select: async () => partner }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const { find } = mockTransactions(t);
    const req = makeRequest();

    req.user.myFriends = [];
    await assert.rejects(getPartnerSummary(req, response()), { statusCode: 404 });
    req.user.myFriends = [{ user: partnerId, connectionType: 'Partner' }];
    await assert.rejects(getPartnerSummary(req, response()), { statusCode: 404 });
    partner = { _id: partnerId, currency: 'USD' };
    await assert.rejects(getPartnerSummary(req, response()), { statusCode: 409 });
    assert.equal(aggregate.mock.callCount(), 0);
    assert.equal(find.mock.callCount(), 0);
});

test('current month follows Kathmandu boundaries and the requested calendar', () => {
    const beforeNewYear = new Date('2026-04-13T18:14:59Z');
    const afterNewYear = new Date('2026-04-13T18:15:00Z');
    assert.deepEqual(getCurrentTransactionMonth('np', beforeNewYear), {
        calendar: 'nepali', year: 2082, month: 12
    });
    assert.deepEqual(getCurrentTransactionMonth('np', afterNewYear), {
        calendar: 'nepali', year: 2083, month: 1
    });
    assert.deepEqual(getCurrentTransactionMonth('en', new Date('2026-12-31T18:15:00Z')), {
        calendar: 'english', year: 2027, month: 1
    });
    assert.deepEqual(getTransactionMonthFilter({ calendar: 'english', year: 2026, month: 12 }), {
        englishDate: {
            $gte: new Date('2026-11-30T18:15:00Z'),
            $lt: new Date('2026-12-31T18:15:00Z')
        }
    });
});

test('month filters must be complete and valid', () => {
    assert.equal(getTransactionsSchema.safeParse({}).success, true);
    assert.equal(getTransactionsSchema.safeParse({ calendar: 'english', year: '2026', month: '12' }).success, true);
    assert.equal(getTransactionsSchema.safeParse({ calendar: 'english', year: '2026' }).success, false);
    assert.equal(getTransactionsSchema.safeParse({ calendar: 'nepali', year: '2083', month: '13' }).success, false);
});

test('partner pagination validates defaults, bounds, and safe offsets', () => {
    assert.deepEqual(getPartnerSummarySchema.parse({}), { page: 1, limit: 20 });
    assert.deepEqual(
        getPartnerSummarySchema.parse({ calendar: 'english', year: '2026', month: '12', page: '2', limit: '100' }),
        { calendar: 'english', year: 2026, month: 12, page: 2, limit: 100 }
    );
    for (const query of [
        { page: '0' },
        { page: '-1' },
        { page: '1.5' },
        { limit: '0' },
        { limit: '101' },
        { limit: '2.5' },
        { page: '9007199254740991', limit: '100' },
        { page: '1', calendar: 'english', year: '2026' }
    ]) {
        assert.equal(getPartnerSummarySchema.safeParse(query).success, false);
    }
});

test('partner summary validates category IDs without affecting optional filters', () => {
    const categoryId = new mongoose.Types.ObjectId().toString();
    assert.equal(getPartnerSummarySchema.parse({ categoryId }).categoryId, categoryId);
    assert.equal(getPartnerSummarySchema.safeParse({ categoryId: '' }).success, false);
    assert.equal(getPartnerSummarySchema.safeParse({ categoryId: 'not-an-object-id' }).success, false);
    assert.equal(getPartnerSummarySchema.safeParse({ categoryId: 'z'.repeat(24) }).success, false);
});

test('partnerOnly accepts only explicit boolean query strings', () => {
    assert.equal(getPartnerSummarySchema.parse({ partnerOnly: 'true' }).partnerOnly, true);
    assert.equal(getPartnerSummarySchema.parse({ partnerOnly: 'false' }).partnerOnly, false);
    assert.equal(getPartnerSummarySchema.parse({}).partnerOnly, undefined);
    for (const value of ['', '1', 'TRUE', 'yes', ['true', 'false']]) {
        assert.equal(getPartnerSummarySchema.safeParse({ partnerOnly: value }).success, false);
    }
});

test('transaction listing retains unfiltered and month-filtered behavior', async (t) => {
    const categoryId = new mongoose.Types.ObjectId();
    const transaction = { user: userId, category: categoryId, amount: 25 };
    const find = t.mock.method(Transaction, 'find', () => ({
        sort: () => ({ lean: async () => [transaction] })
    }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const req = {
        user: { _id: userId, categories: [{ _id: categoryId, label: 'Food', value: 'food', icon: 'meal' }] },
        validated: { query: {} }
    };
    const unfiltered = response();

    await getTransactions(req, unfiltered);
    assert.deepEqual(find.mock.calls[0].arguments[0], { user: userId });
    assert.equal(unfiltered.body.data.filter, null);
    assert.deepEqual(unfiltered.body.data.transactions, [{
        ...transaction,
        category: { _id: categoryId, label: 'Food', value: 'food', icon: 'meal' }
    }]);

    req.validated.query = { calendar: 'nepali', year: 2083, month: 1 };
    const filtered = response();
    await getTransactions(req, filtered);
    assert.deepEqual(find.mock.calls[1].arguments[0], {
        user: userId, 'nepaliDate.year': 2083, 'nepaliDate.month': 1
    });
    assert.deepEqual(aggregate.mock.calls[1].arguments[0][0].$match, find.mock.calls[1].arguments[0]);
    assert.deepEqual(filtered.body.data.filter, req.validated.query);
});
