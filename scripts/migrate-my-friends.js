require('dotenv').config();

const mongoose = require('mongoose');
const User = require('../src/models/user.model');
const connectDatabase = require('../src/config/database');
const connectionTypes = require('../src/constants/connectionTypes');

const migrateMyFriends = async () => {
    await connectDatabase();

    const users = await User.collection.find(
        {},
        { projection: { _id: 1, username: 1 } }
    ).toArray();
    const userIds = new Set(users.map((user) => user._id.toString()));
    const userIdByUsername = new Map(
        users.map((user) => [user.username.toLowerCase(), user._id])
    );
    const owners = await User.collection.find(
        { myFriends: { $type: 'array', $ne: [] } },
        { projection: { _id: 1, myFriends: 1 } }
    ).toArray();
    const updates = [];
    const unresolved = [];

    for (const owner of owners) {
        const friendIds = new Map();

        for (const friend of owner.myFriends) {
            let friendId;

            if (friend instanceof mongoose.Types.ObjectId) {
                friendId = friend;
            } else if (friend && typeof friend === 'object') {
                if (friend.user instanceof mongoose.Types.ObjectId) {
                    friendId = friend.user;
                } else if (friend.userId instanceof mongoose.Types.ObjectId) {
                    friendId = friend.userId;
                } else {
                    friendId = userIdByUsername.get(friend.username?.toLowerCase());
                }
            }

            if (!friendId || !userIds.has(friendId.toString())) {
                unresolved.push({
                    ownerId: owner._id.toString(),
                    username: friend?.username || null
                });
                continue;
            }

            const connectionType = connectionTypes.includes(friend?.connectionType)
                ? friend.connectionType
                : 'friend';

            friendIds.set(friendId.toString(), {
                user: friendId,
                connectionType
            });
        }

        updates.push({
            updateOne: {
                filter: { _id: owner._id },
                update: { $set: { myFriends: [...friendIds.values()] } }
            }
        });
    }

    if (unresolved.length > 0) {
        throw new Error(
            `Cannot resolve ${unresolved.length} friend record(s); no records were migrated. ` +
            JSON.stringify(unresolved)
        );
    }

    if (updates.length > 0) {
        await User.collection.bulkWrite(updates);
    }

    console.log(`Migrated friend connections for ${updates.length} user(s).`);
};

migrateMyFriends()
    .catch((error) => {
        console.error('Friend migration failed:', error);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
