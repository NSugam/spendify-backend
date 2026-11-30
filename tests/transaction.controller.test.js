const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Transaction = require('../src/models/transaction.model');
const User = require('../src/models/user.model');

const notificationPath = require.resolve('../src/services/notification.service');
const notifications = { sendNotificationToUser: async () => ({ success: true, failureCount: 0 }) };
require.cache[notificationPath] = {
    id: notificationPath,
    filename: notificationPath,
    loaded: true,
    exports: notifications
};
const { createTransaction } = require('../src/controllers/transaction.controller');

const userId = new mongoose.Types.ObjectId();
const partnerId = new mongoose.Types.ObjectId();
const transactionId = new mongoose.Types.ObjectId();
const categoryId = new mongoose.Types.ObjectId();

const request = (friends = []) => ({
    user: {
        _id: userId,
        name: 'Current User',
        myFriends: friends,
        categories: { id: () => ({ isActive: true, type: 'expense' }) }
    },
    body: { name: 'Lunch', amount: 25, type: 'expense', category: categoryId }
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

test('creating a transaction notifies only the active mutual partner', async (t) => {
    const transaction = { _id: transactionId };
    const create = t.mock.method(Transaction, 'create', async () => transaction);
    const exists = t.mock.method(User, 'exists', async () => ({ _id: partnerId }));
    const send = t.mock.method(notifications, 'sendNotificationToUser', async () => ({ failureCount: 0 }));
    const req = request([
        { user: new mongoose.Types.ObjectId(), connectionType: 'friend' },
        { user: partnerId, connectionType: 'Partner' }
    ]);
    const res = response();

    await createTransaction(req, res);

    assert.equal(create.mock.callCount(), 1);
    assert.deepEqual(exists.mock.calls[0].arguments[0], {
        _id: partnerId,
        isActive: true,
        myFriends: { $elemMatch: { user: userId, connectionType: 'Partner' } }
    });
    assert.deepEqual(send.mock.calls[0].arguments, [
        partnerId,
        { title: 'New partner transaction', body: 'Current User created a transaction.' },
        { type: 'partner_transaction', screen: 'transactions', transactionId }
    ]);
    assert.equal(send.mock.callCount(), 1);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.data.transaction, transaction);
});

test('creating a transaction skips absent, non-partner, self, and non-mutual connections', async (t) => {
    t.mock.method(Transaction, 'create', async () => ({ _id: transactionId }));
    const exists = t.mock.method(User, 'exists', async () => null);
    const send = t.mock.method(notifications, 'sendNotificationToUser');

    for (const friends of [
        [],
        [{ user: partnerId, connectionType: 'friend' }],
        [{ user: userId, connectionType: 'Partner' }],
        [{ user: partnerId, connectionType: 'Partner' }]
    ]) {
        const res = response();
        await createTransaction(request(friends), res);
        assert.equal(res.statusCode, 201);
    }

    assert.equal(exists.mock.callCount(), 1);
    assert.equal(send.mock.callCount(), 0);
});

test('failed or partially failed notification delivery is logged without failing creation', async (t) => {
    t.mock.method(Transaction, 'create', async () => ({ _id: transactionId }));
    t.mock.method(User, 'exists', async () => ({ _id: partnerId }));
    const send = t.mock.method(notifications, 'sendNotificationToUser', async () => {
        throw new Error('FCM unavailable');
    });
    const log = t.mock.method(console, 'error', () => {});
    const req = request([{ user: partnerId, connectionType: 'Partner' }]);
    const res = response();

    await createTransaction(req, res);
    assert.equal(res.statusCode, 201);
    assert.match(log.mock.calls[0].arguments[1].message, /FCM unavailable/);

    send.mock.mockImplementation(async () => ({ successCount: 1, failureCount: 1 }));
    const partialResponse = response();
    await createTransaction(req, partialResponse);
    assert.equal(partialResponse.statusCode, 201);
    assert.equal(log.mock.callCount(), 2);
});

test('invalid or failed transaction creation does not send notifications', async (t) => {
    const create = t.mock.method(Transaction, 'create', async () => {
        throw new Error('Database error');
    });
    const exists = t.mock.method(User, 'exists');
    const send = t.mock.method(notifications, 'sendNotificationToUser');
    const req = request([{ user: partnerId, connectionType: 'Partner' }]);

    req.user.categories.id = () => null;
    await assert.rejects(createTransaction(req, response()), { statusCode: 400 });
    assert.equal(create.mock.callCount(), 0);

    req.user.categories.id = () => ({ isActive: true, type: 'expense' });
    await assert.rejects(createTransaction(req, response()), { message: 'Database error' });
    assert.equal(exists.mock.callCount(), 0);
    assert.equal(send.mock.callCount(), 0);
});
