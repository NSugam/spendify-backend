const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const FriendRequest = require('../src/models/friendRequest.model');
const User = require('../src/models/user.model');
const { sendFriendRequest, acceptFriendRequest } = require('../src/controllers/friendRequest.controller');

const senderId = new mongoose.Types.ObjectId();
const recipientId = new mongoose.Types.ObjectId();
const partnerId = new mongoose.Types.ObjectId();
const requestId = new mongoose.Types.ObjectId();
const partner = { user: partnerId, connectionType: 'Partner' };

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

test('sending a Partner request checks both users but allows other connection types', async (t) => {
    let recipientFriends = [];
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: recipientId, username: 'recipient', myFriends: recipientFriends })
    }));
    const create = t.mock.method(FriendRequest, 'create', async (data) => ({
        ...data,
        _id: requestId,
        status: 'pending'
    }));

    const req = {
        user: { _id: senderId, myFriends: [] },
        body: { username: 'recipient', connectionType: 'Partner' }
    };

    req.user.myFriends = [partner];
    await assert.rejects(sendFriendRequest(req, response()), { statusCode: 409, message: 'You already have a partner' });
    req.user.myFriends = [];
    recipientFriends = [partner];
    await assert.rejects(sendFriendRequest(req, response()), { statusCode: 409, message: 'This user already has a partner' });
    assert.equal(create.mock.callCount(), 0);

    req.body.connectionType = 'friend';
    req.user.myFriends = [partner];
    const nonPartnerResponse = response();
    await sendFriendRequest(req, nonPartnerResponse);
    assert.equal(nonPartnerResponse.statusCode, 201);

    req.body.connectionType = 'Partner';
    req.user.myFriends = [];
    recipientFriends = [];
    const partnerResponse = response();
    await sendFriendRequest(req, partnerResponse);
    assert.equal(partnerResponse.statusCode, 201);
    assert.equal(create.mock.calls[1].arguments[0].connectionType, 'Partner');
});

test('accepting a Partner request updates both users atomically and checks each limit', async (t) => {
    const sender = { _id: senderId, username: 'sender', name: 'Sender', isActive: true };
    const request = { _id: requestId, sender, connectionType: 'Partner' };
    t.mock.method(FriendRequest, 'findOne', () => ({ populate: async () => request }));

    let ended = false;
    const session = {
        withTransaction: async (callback) => callback(),
        endSession: async () => { ended = true; }
    };
    t.mock.method(FriendRequest.db, 'startSession', async () => session);
    const updateRequest = t.mock.method(FriendRequest, 'findOneAndUpdate', async () => request);
    let blockedId = null;
    const updateUser = t.mock.method(User, 'updateOne', async (filter) => ({
        matchedCount: filter._id === blockedId ? 0 : 1
    }));
    const req = { user: { _id: recipientId }, params: { id: requestId } };

    for (const id of [senderId, recipientId]) {
        blockedId = id;
        ended = false;
        await assert.rejects(acceptFriendRequest(req, response()), { statusCode: 409 });
        assert.equal(ended, true);
    }

    blockedId = null;
    const res = response();
    await acceptFriendRequest(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.friendRequest.connectionType, 'Partner');
    assert.equal(updateRequest.mock.calls.at(-1).arguments[0].status, 'pending');
    assert.equal(updateRequest.mock.calls.at(-1).arguments[1].$set.status, 'accepted');
    assert.equal(updateRequest.mock.calls.at(-1).arguments[2].session, session);
    const updates = updateUser.mock.calls.slice(-2);
    assert.deepEqual(updates.map((call) => call.arguments[0]._id), [senderId, recipientId]);
    assert.deepEqual(updates.map((call) => call.arguments[1].$addToSet.myFriends.user), [recipientId, senderId]);
    for (const call of updates) {
        assert.deepEqual(call.arguments[0]['myFriends.connectionType'], { $ne: 'Partner' });
        assert.equal(call.arguments[1].$addToSet.myFriends.connectionType, 'Partner');
        assert.equal(call.arguments[2].session, session);
    }
});

test('a no longer pending Partner request does not update either user', async (t) => {
    const request = {
        _id: requestId,
        sender: { _id: senderId, isActive: true },
        connectionType: 'Partner'
    };
    t.mock.method(FriendRequest, 'findOne', () => ({ populate: async () => request }));
    let ended = false;
    t.mock.method(FriendRequest.db, 'startSession', async () => ({
        withTransaction: async (callback) => callback(),
        endSession: async () => { ended = true; }
    }));
    t.mock.method(FriendRequest, 'findOneAndUpdate', async () => null);
    const updateUser = t.mock.method(User, 'updateOne', async () => ({ matchedCount: 1 }));

    await assert.rejects(
        acceptFriendRequest({ user: { _id: recipientId }, params: { id: requestId } }, response()),
        { statusCode: 404 }
    );
    assert.equal(updateUser.mock.callCount(), 0);
    assert.equal(ended, true);
});
