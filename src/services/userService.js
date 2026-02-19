import { doc, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from '../../firebase';

const USER_COLLECTION = 'users';

function normalizeName(userName) {
  return userName.trim().slice(0, 30);
}

function normalizeFriendCode(friendCode) {
  return friendCode.trim().toUpperCase();
}

function toSafeFriendIds(value) {
  return Array.isArray(value) ? value : [];
}

function toSafeFriendNames(value) {
  return value && typeof value === 'object' ? value : {};
}

export async function upsertUserProfile({ userId, userName }) {
  const normalizedName = normalizeName(userName);
  if (!normalizedName) {
    throw new Error('NAME_REQUIRED');
  }

  const userRef = doc(db, USER_COLLECTION, userId);

  await runTransaction(db, async (transaction) => {
    const userSnapshot = await transaction.get(userRef);

    if (userSnapshot.exists()) {
      transaction.update(userRef, {
        name: normalizedName,
        updatedAt: serverTimestamp(),
      });
      return;
    }

    transaction.set(userRef, {
      userId,
      name: normalizedName,
      friendIds: [],
      friendNames: {},
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
}

export async function addFriendByCode({ userId, userName, friendCode }) {
  const normalizedName = normalizeName(userName);
  if (!normalizedName) {
    throw new Error('NAME_REQUIRED');
  }

  const normalizedFriendCode = normalizeFriendCode(friendCode);
  if (!normalizedFriendCode) {
    throw new Error('FRIEND_CODE_REQUIRED');
  }

  if (normalizedFriendCode === userId) {
    throw new Error('CANNOT_ADD_SELF');
  }

  const userRef = doc(db, USER_COLLECTION, userId);
  const friendRef = doc(db, USER_COLLECTION, normalizedFriendCode);

  await runTransaction(db, async (transaction) => {
    const userSnapshot = await transaction.get(userRef);
    const friendSnapshot = await transaction.get(friendRef);

    if (!friendSnapshot.exists()) {
      throw new Error('FRIEND_NOT_FOUND');
    }

    const userData = userSnapshot.exists() ? userSnapshot.data() : {};
    const friendData = friendSnapshot.data();

    const userFriendIds = toSafeFriendIds(userData.friendIds);
    const userFriendNames = toSafeFriendNames(userData.friendNames);
    const friendFriendIds = toSafeFriendIds(friendData.friendIds);
    const friendFriendNames = toSafeFriendNames(friendData.friendNames);

    const friendName =
      typeof friendData.name === 'string' && friendData.name.trim()
        ? normalizeName(friendData.name)
        : normalizedFriendCode;

    const nextUserFriendIds = userFriendIds.includes(normalizedFriendCode)
      ? userFriendIds
      : [...userFriendIds, normalizedFriendCode];
    const nextUserFriendNames = {
      ...userFriendNames,
      [normalizedFriendCode]: friendName,
    };

    const nextFriendFriendIds = friendFriendIds.includes(userId)
      ? friendFriendIds
      : [...friendFriendIds, userId];
    const nextFriendFriendNames = {
      ...friendFriendNames,
      [userId]: normalizedName,
    };

    transaction.set(
      userRef,
      {
        userId,
        name: normalizedName,
        friendIds: nextUserFriendIds,
        friendNames: nextUserFriendNames,
        createdAt: userData.createdAt ?? serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    transaction.set(
      friendRef,
      {
        userId: normalizedFriendCode,
        friendIds: nextFriendFriendIds,
        friendNames: nextFriendFriendNames,
        createdAt: friendData.createdAt ?? serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  });
}

export function subscribeToFriends(userId, onFriendsChange, onError) {
  const userRef = doc(db, USER_COLLECTION, userId);

  return onSnapshot(
    userRef,
    (userSnapshot) => {
      if (!userSnapshot.exists()) {
        onFriendsChange([]);
        return;
      }

      const data = userSnapshot.data();
      const friendIds = toSafeFriendIds(data.friendIds);
      const friendNames = toSafeFriendNames(data.friendNames);

      onFriendsChange(
        friendIds.map((id) => ({
          id,
          name: friendNames[id] ?? id,
        }))
      );
    },
    onError
  );
}
