const FriendRequest = require('../models/friendRequest.model');
const User = require('../models/user.model');
const AppError = require('../utils/AppError');
const responseManager = require('../utils/responseManager');

const getFriendProfile = (user) => ({
    username: user.username,
    name: user.name,
    userImageUrl: user.userImageUrl || null
});

const getIncomingFriendRequests = async (req, res) => {
    const pendingRequests = await FriendRequest.find({
        recipient: req.user._id,
        status: 'pending'
    })
        .sort({ createdAt: -1 })
        .populate('sender', 'name username userImageUrl')
        .lean();

    const requests = pendingRequests.map((request) => ({
        _id: request._id,
        sender: request.sender
            ? getFriendProfile(request.sender)
            : null,
        connectionType: request.connectionType,
        createdAt: request.createdAt
    }));

    return responseManager.success(
        res,
        200,
        'Friend requests fetched successfully',
        { requests }
    );
};

const sendFriendRequest = async (req, res) => {
    const recipient = await User.findOne({
        username: req.body.username,
        isActive: true
    }).select('_id username name userImageUrl myFriends');

    if (!recipient) {
        throw new AppError('User not found', 404);
    }

    if (recipient._id.toString() === req.user._id.toString()) {
        throw new AppError('You cannot send a friend request to yourself', 400);
    }

    const alreadyFriends =
        req.user.myFriends.some((friend) =>
            friend.user.toString() === recipient._id.toString()
        ) ||
        recipient.myFriends.some((friend) =>
            friend.user.toString() === req.user._id.toString()
        );

    if (alreadyFriends) {
        throw new AppError('You are already friends with this user', 409);
    }

    if (req.body.connectionType === 'Partner') {
        if (req.user.myFriends.some((friend) => friend.connectionType === 'Partner')) {
            throw new AppError('You already have a partner', 409);
        }

        if (recipient.myFriends.some((friend) => friend.connectionType === 'Partner')) {
            throw new AppError('This user already has a partner', 409);
        }
    }

    const pairKey = [
        req.user._id.toString(),
        recipient._id.toString()
    ].sort().join(':');

    try {
        const friendRequest = await FriendRequest.create({
            sender: req.user._id,
            recipient: recipient._id,
            connectionType: req.body.connectionType,
            pairKey
        });

        return responseManager.success(
            res,
            201,
            'Friend request sent successfully',
            {
                friendRequest: {
                    _id: friendRequest._id,
                    recipient: recipient.username,
                    connectionType: friendRequest.connectionType,
                    status: friendRequest.status,
                    createdAt: friendRequest.createdAt
                }
            }
        );
    } catch (error) {
        if (error.code === 11000) {
            throw new AppError('A friend request is already pending', 409);
        }

        throw error;
    }
};

const acceptFriendRequest = async (req, res) => {
    const friendRequest = await FriendRequest.findOne({
        _id: req.params.id,
        recipient: req.user._id,
        status: 'pending'
    }).populate('sender', 'name username userImageUrl isActive');

    if (!friendRequest || !friendRequest.sender) {
        throw new AppError('Pending friend request not found', 404);
    }

    const sender = friendRequest.sender;

    if (!sender.isActive) {
        throw new AppError('Friend request sender is inactive', 400);
    }

    if (friendRequest.connectionType === 'Partner') {
        const session = await FriendRequest.db.startSession();

        try {
            await session.withTransaction(async () => {
                const acceptedAt = new Date();
                const acceptedRequest = await FriendRequest.findOneAndUpdate(
                    {
                        _id: friendRequest._id,
                        recipient: req.user._id,
                        status: 'pending'
                    },
                    {
                        $set: {
                            status: 'accepted',
                            acceptedAt
                        }
                    },
                    { new: true, session }
                );

                if (!acceptedRequest) {
                    throw new AppError('Pending friend request not found', 404);
                }

                for (const [userId, friendId] of [
                    [sender._id, req.user._id],
                    [req.user._id, sender._id]
                ]) {
                    const result = await User.updateOne(
                        { _id: userId, 'myFriends.connectionType': { $ne: 'Partner' } },
                        {
                            $addToSet: {
                                myFriends: {
                                    user: friendId,
                                    connectionType: 'Partner',
                                    pairKey: friendRequest.pairKey,
                                    acceptedAt
                                }
                            }
                        },
                        { session }
                    );

                    if (result.matchedCount !== 1) {
                        throw new AppError(
                            'Unable to accept partner request: a user already has a partner or is unavailable',
                            409
                        );
                    }
                }
            });
        } finally {
            await session.endSession();
        }

        return responseManager.success(
            res,
            200,
            'Friend request accepted successfully',
            {
                friend: getFriendProfile(sender),
                friendRequest: {
                    _id: friendRequest._id,
                    connectionType: friendRequest.connectionType,
                    status: 'accepted'
                }
            }
        );
    }

    const acceptedAt = new Date();
    const [senderUpdate, recipientUpdate] = await Promise.all([
        User.updateOne(
            { _id: sender._id },
            {
                $addToSet: {
                    myFriends: {
                        user: req.user._id,
                        connectionType: friendRequest.connectionType || 'friend',
                        pairKey: friendRequest.pairKey,
                        acceptedAt
                    }
                }
            }
        ),
        User.updateOne(
            { _id: req.user._id },
            {
                $addToSet: {
                    myFriends: {
                        user: sender._id,
                        connectionType: friendRequest.connectionType || 'friend',
                        pairKey: friendRequest.pairKey,
                        acceptedAt
                    }
                }
            }
        )
    ]);

    if (senderUpdate.matchedCount !== 1 || recipientUpdate.matchedCount !== 1) {
        throw new AppError('Unable to add both users as friends', 500);
    }

    const acceptedRequest = await FriendRequest.findOneAndUpdate(
        {
            _id: friendRequest._id,
            recipient: req.user._id,
            status: 'pending'
        },
        {
            $set: {
                status: 'accepted',
                acceptedAt
            }
        },
        { new: true }
    );

    if (!acceptedRequest) {
        const currentRequest = await FriendRequest.findOne({
            _id: friendRequest._id,
            recipient: req.user._id
        });

        if (currentRequest?.status !== 'accepted') {
            throw new AppError('Pending friend request not found', 404);
        }
    }

    return responseManager.success(
        res,
        200,
        'Friend request accepted successfully',
        {
            friend: getFriendProfile(sender),
            friendRequest: {
                _id: friendRequest._id,
                connectionType: friendRequest.connectionType,
                status: 'accepted'
            }
        }
    );
};

const declineFriendRequest = async (req, res) => {
    const friendRequest = await FriendRequest.findOneAndUpdate(
        {
            _id: req.params.id,
            recipient: req.user._id,
            status: 'pending'
        },
        {
            $set: {
                status: 'declined',
                declinedAt: new Date()
            }
        },
        { new: true }
    );

    if (!friendRequest) {
        throw new AppError('Pending friend request not found', 404);
    }

    return responseManager.success(
        res,
        200,
        'Friend request declined successfully',
        {
            friendRequest: {
                _id: friendRequest._id,
                connectionType: friendRequest.connectionType,
                status: friendRequest.status,
                declinedAt: friendRequest.declinedAt
            }
        }
    );
};

module.exports = {
    getIncomingFriendRequests,
    sendFriendRequest,
    acceptFriendRequest,
    declineFriendRequest
};
