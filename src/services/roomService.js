import {
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../../firebase';

export const MAX_ROOM_USERS = 2;

const ROOM_ID_LENGTH = 6;
const ROOM_COLLECTION = 'rooms';
const MAX_VIDEO_URL_LENGTH = 1000;
const MAX_QUEUE_ITEMS = 100;
const MAX_PARTICIPANT_NAME_LENGTH = 30;
const TYPING_TTL_MS = 8_000;

function normalizeRoomId(roomId) {
  return roomId.trim().toUpperCase();
}

function normalizeUserName(userName) {
  return String(userName ?? '').trim().slice(0, MAX_PARTICIPANT_NAME_LENGTH);
}

function toSafePositionMs(positionMs) {
  if (typeof positionMs !== 'number' || Number.isNaN(positionMs)) {
    return 0;
  }

  return Math.max(0, Math.floor(positionMs));
}

function toSafePlayback(playback) {
  const safePlayback =
    playback && typeof playback === 'object' ? playback : {};

  return {
    isPlaying: !!safePlayback.isPlaying,
    positionMs: toSafePositionMs(safePlayback.positionMs),
    updatedBy:
      typeof safePlayback.updatedBy === 'string' ? safePlayback.updatedBy : '',
    updatedAt: safePlayback.updatedAt ?? null,
  };
}

function normalizeVideoUrl(url) {
  return url.trim().slice(0, MAX_VIDEO_URL_LENGTH);
}

function createQueueItemId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
}

function toTimestampMs(timestampValue) {
  if (timestampValue && typeof timestampValue.toMillis === 'function') {
    return timestampValue.toMillis();
  }

  const numericValue = Number(timestampValue);
  if (Number.isFinite(numericValue) && numericValue > 0) {
    return Math.floor(numericValue > 1_000_000_000_000 ? numericValue : numericValue * 1000);
  }

  return 0;
}

function toSafeQueueItem(queueItem) {
  const safeItem = queueItem && typeof queueItem === 'object' ? queueItem : {};
  const itemUrl = normalizeVideoUrl(String(safeItem.url ?? ''));
  if (!itemUrl) {
    return null;
  }

  return {
    id:
      typeof safeItem.id === 'string' && safeItem.id.trim()
        ? safeItem.id.trim().toUpperCase().slice(0, 32)
        : createQueueItemId(),
    url: itemUrl,
    addedBy:
      typeof safeItem.addedBy === 'string'
        ? safeItem.addedBy.trim().toUpperCase().slice(0, 24)
        : '',
    addedByName: normalizeUserName(safeItem.addedByName ?? ''),
    addedAt: safeItem.addedAt ?? null,
  };
}

function toSafeQueue(queue) {
  if (!Array.isArray(queue)) {
    return [];
  }

  return queue
    .map((queueItem) => toSafeQueueItem(queueItem))
    .filter(Boolean)
    .slice(0, MAX_QUEUE_ITEMS);
}

function toSafeQueueIndex(queueIndex, queueLength) {
  if (!Number.isInteger(queueIndex)) {
    return -1;
  }

  if (queueIndex < 0 || queueIndex >= queueLength) {
    return -1;
  }

  return queueIndex;
}

function toSafeTypingMap(typing) {
  const safeTyping = typing && typeof typing === 'object' ? typing : {};
  const nowMs = Date.now();
  const nextTypingMap = {};

  Object.entries(safeTyping).forEach(([typingUserId, typingPayload]) => {
    const safePayload =
      typingPayload && typeof typingPayload === 'object' ? typingPayload : {};
    const updatedAtMs = toTimestampMs(safePayload.updatedAt);

    if (!updatedAtMs || nowMs - updatedAtMs > TYPING_TTL_MS) {
      return;
    }

    const userIdKey = String(typingUserId ?? '').trim().toUpperCase().slice(0, 24);
    if (!userIdKey) {
      return;
    }

    nextTypingMap[userIdKey] = {
      name: normalizeUserName(safePayload.name),
      isTyping: !!safePayload.isTyping,
      updatedAt: safePayload.updatedAt ?? null,
    };
  });

  return nextTypingMap;
}

function buildInitialRoom({ roomId, userId, userName }) {
  return {
    roomId,
    hostId: userId,
    participantIds: [userId],
    participantNames: { [userId]: userName },
    maxParticipants: MAX_ROOM_USERS,
    videoUrl: '',
    queue: [],
    queueIndex: -1,
    typing: {},
    playback: {
      isPlaying: false,
      positionMs: 0,
      updatedBy: userId,
      updatedAt: serverTimestamp(),
    },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export function createLocalUserId() {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

export function generateRoomId() {
  return Math.random()
    .toString(36)
    .slice(2, 2 + ROOM_ID_LENGTH)
    .toUpperCase();
}

export async function createRoomForUser({ userId, userName, attempts = 5 }) {
  for (let i = 0; i < attempts; i += 1) {
    const roomId = generateRoomId();
    const roomRef = doc(db, ROOM_COLLECTION, roomId);

    try {
      await runTransaction(db, async (transaction) => {
        const roomSnapshot = await transaction.get(roomRef);
        if (roomSnapshot.exists()) {
          throw new Error('ROOM_EXISTS');
        }

        transaction.set(roomRef, buildInitialRoom({ roomId, userId, userName }));
      });

      return roomId;
    } catch (error) {
      if (error.message !== 'ROOM_EXISTS') {
        throw error;
      }
    }
  }

  throw new Error('ROOM_CREATE_FAILED');
}

export async function joinRoom({ roomId, userId, userName }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    const participantIds = Array.isArray(roomData.participantIds)
      ? roomData.participantIds
      : [];
    const participantNames =
      roomData.participantNames && typeof roomData.participantNames === 'object'
        ? roomData.participantNames
        : {};

    const alreadyJoined = participantIds.includes(userId);
    if (!alreadyJoined && participantIds.length >= MAX_ROOM_USERS) {
      throw new Error('ROOM_FULL');
    }

    const nextParticipantIds = alreadyJoined
      ? participantIds
      : [...participantIds, userId];
    const nextParticipantNames = { ...participantNames, [userId]: userName };

    transaction.update(roomRef, {
      participantIds: nextParticipantIds,
      participantNames: nextParticipantNames,
      updatedAt: serverTimestamp(),
    });
  });

  return normalizedRoomId;
}

export async function leaveRoom({ roomId, userId }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  if (!normalizedRoomId) {
    return;
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      return;
    }

    const roomData = roomSnapshot.data();
    const participantIds = Array.isArray(roomData.participantIds)
      ? roomData.participantIds
      : [];

    if (!participantIds.includes(userId)) {
      return;
    }

    const nextParticipantIds = participantIds.filter((id) => id !== userId);
    const nextParticipantNames =
      roomData.participantNames && typeof roomData.participantNames === 'object'
        ? { ...roomData.participantNames }
        : {};
    delete nextParticipantNames[userId];

    if (nextParticipantIds.length === 0) {
      transaction.delete(roomRef);
      return;
    }

    transaction.update(roomRef, {
      participantIds: nextParticipantIds,
      participantNames: nextParticipantNames,
      updatedAt: serverTimestamp(),
    });
  });
}

export async function setRoomVideoUrl({ roomId, userId, url }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedUrl = normalizeVideoUrl(url);

  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }

  if (!normalizedUrl) {
    throw new Error('VIDEO_URL_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    if (roomData.hostId !== userId) {
      throw new Error('NOT_HOST');
    }

    const queue = toSafeQueue(roomData.queue);
    const nextQueueIndex = queue.findIndex((queueItem) => queueItem.url === normalizedUrl);

    transaction.update(roomRef, {
      videoUrl: normalizedUrl,
      queueIndex: nextQueueIndex,
      playback: {
        isPlaying: false,
        positionMs: 0,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      },
      updatedAt: serverTimestamp(),
    });
  });
}

export async function updateRoomPlayback({
  roomId,
  userId,
  isPlaying,
  positionMs,
}) {
  const normalizedRoomId = normalizeRoomId(roomId);
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);
  const safePositionMs = toSafePositionMs(positionMs);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    if (roomData.hostId !== userId) {
      throw new Error('NOT_HOST');
    }

    transaction.update(roomRef, {
      playback: {
        isPlaying: !!isPlaying,
        positionMs: safePositionMs,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      },
      updatedAt: serverTimestamp(),
    });
  });
}

export async function setRoomTypingStatus({ roomId, userId, userName, isTyping }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);
  const normalizedUserId = String(userId ?? '').trim().toUpperCase();
  const normalizedUserName = normalizeUserName(userName);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    const participantIds = Array.isArray(roomData.participantIds)
      ? roomData.participantIds
      : [];

    if (!participantIds.includes(normalizedUserId)) {
      throw new Error('NOT_IN_ROOM');
    }

    transaction.update(roomRef, {
      [`typing.${normalizedUserId}`]: {
        name: normalizedUserName || normalizedUserId,
        isTyping: !!isTyping,
        updatedAt: serverTimestamp(),
      },
      updatedAt: serverTimestamp(),
    });
  });
}

export async function addRoomQueueItem({
  roomId,
  userId,
  userName,
  url,
  playNow = false,
}) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedUrl = normalizeVideoUrl(url);
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }
  if (!normalizedUrl) {
    throw new Error('VIDEO_URL_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);
  const normalizedUserName = normalizeUserName(userName);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    if (roomData.hostId !== userId) {
      throw new Error('NOT_HOST');
    }

    const queue = toSafeQueue(roomData.queue);
    if (queue.length >= MAX_QUEUE_ITEMS) {
      throw new Error('ROOM_QUEUE_LIMIT');
    }

    const queueItem = {
      id: createQueueItemId(),
      url: normalizedUrl,
      addedBy: userId,
      addedByName: normalizedUserName || userId,
      addedAt: serverTimestamp(),
    };
    const nextQueue = [...queue, queueItem];
    const nextQueueIndex = nextQueue.length - 1;

    const shouldPlayNow = !!playNow || !String(roomData.videoUrl ?? '').trim();
    const nextPayload = {
      queue: nextQueue,
      updatedAt: serverTimestamp(),
    };

    if (shouldPlayNow) {
      nextPayload.videoUrl = normalizedUrl;
      nextPayload.queueIndex = nextQueueIndex;
      nextPayload.playback = {
        isPlaying: false,
        positionMs: 0,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
    }

    transaction.update(roomRef, nextPayload);
  });
}

export async function removeRoomQueueItem({ roomId, userId, queueItemId }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedQueueItemId = String(queueItemId ?? '').trim().toUpperCase();
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }
  if (!normalizedQueueItemId) {
    throw new Error('ROOM_QUEUE_ITEM_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    if (roomData.hostId !== userId) {
      throw new Error('NOT_HOST');
    }

    const queue = toSafeQueue(roomData.queue);
    const queueItemIndex = queue.findIndex(
      (queueItem) => queueItem.id === normalizedQueueItemId
    );
    if (queueItemIndex < 0) {
      throw new Error('ROOM_QUEUE_ITEM_NOT_FOUND');
    }

    const nextQueue = queue.filter((queueItem) => queueItem.id !== normalizedQueueItemId);
    const currentQueueIndex = toSafeQueueIndex(roomData.queueIndex, queue.length);

    let nextQueueIndex = currentQueueIndex;
    if (currentQueueIndex >= 0) {
      if (queueItemIndex < currentQueueIndex) {
        nextQueueIndex = currentQueueIndex - 1;
      } else if (queueItemIndex === currentQueueIndex) {
        nextQueueIndex = nextQueue.length ? Math.min(currentQueueIndex, nextQueue.length - 1) : -1;
      }
    }

    const nextPayload = {
      queue: nextQueue,
      queueIndex: nextQueueIndex,
      updatedAt: serverTimestamp(),
    };

    if (queueItemIndex === currentQueueIndex) {
      if (nextQueueIndex >= 0 && nextQueue[nextQueueIndex]) {
        nextPayload.videoUrl = nextQueue[nextQueueIndex].url;
      } else {
        nextPayload.videoUrl = '';
      }

      nextPayload.playback = {
        isPlaying: false,
        positionMs: 0,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      };
    }

    transaction.update(roomRef, nextPayload);
  });
}

export async function playRoomQueueItem({ roomId, userId, queueItemId }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedQueueItemId = String(queueItemId ?? '').trim().toUpperCase();
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }
  if (!normalizedQueueItemId) {
    throw new Error('ROOM_QUEUE_ITEM_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    if (roomData.hostId !== userId) {
      throw new Error('NOT_HOST');
    }

    const queue = toSafeQueue(roomData.queue);
    const nextQueueIndex = queue.findIndex(
      (queueItem) => queueItem.id === normalizedQueueItemId
    );
    if (nextQueueIndex < 0) {
      throw new Error('ROOM_QUEUE_ITEM_NOT_FOUND');
    }

    transaction.update(roomRef, {
      videoUrl: queue[nextQueueIndex].url,
      queueIndex: nextQueueIndex,
      playback: {
        isPlaying: false,
        positionMs: 0,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      },
      updatedAt: serverTimestamp(),
    });
  });
}

export async function playNextRoomQueueItem({ roomId, userId }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  if (!normalizedRoomId) {
    throw new Error('ROOM_ID_REQUIRED');
  }

  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  await runTransaction(db, async (transaction) => {
    const roomSnapshot = await transaction.get(roomRef);
    if (!roomSnapshot.exists()) {
      throw new Error('ROOM_NOT_FOUND');
    }

    const roomData = roomSnapshot.data();
    if (roomData.hostId !== userId) {
      throw new Error('NOT_HOST');
    }

    const queue = toSafeQueue(roomData.queue);
    if (!queue.length) {
      throw new Error('ROOM_QUEUE_EMPTY');
    }

    const currentQueueIndex = toSafeQueueIndex(roomData.queueIndex, queue.length);
    const nextQueueIndex =
      currentQueueIndex < 0 ? 0 : (currentQueueIndex + 1) % queue.length;

    transaction.update(roomRef, {
      videoUrl: queue[nextQueueIndex].url,
      queueIndex: nextQueueIndex,
      playback: {
        isPlaying: false,
        positionMs: 0,
        updatedBy: userId,
        updatedAt: serverTimestamp(),
      },
      updatedAt: serverTimestamp(),
    });
  });
}

export function subscribeToRoom(roomId, onRoomChange, onError) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);

  return onSnapshot(
    roomRef,
    (roomSnapshot) => {
      if (!roomSnapshot.exists()) {
        onRoomChange(null);
        return;
      }

      const roomData = roomSnapshot.data();
      const participantIds = Array.isArray(roomData.participantIds)
        ? roomData.participantIds
        : [];
      const participantNames =
        roomData.participantNames && typeof roomData.participantNames === 'object'
          ? roomData.participantNames
          : {};
      const playback = toSafePlayback(roomData.playback);
      const queue = toSafeQueue(roomData.queue);
      const queueIndex = toSafeQueueIndex(roomData.queueIndex, queue.length);
      const typing = toSafeTypingMap(roomData.typing);

      onRoomChange({
        roomId: roomSnapshot.id,
        hostId: roomData.hostId ?? '',
        maxParticipants: roomData.maxParticipants ?? MAX_ROOM_USERS,
        participantIds,
        participantNames,
        videoUrl: typeof roomData.videoUrl === 'string' ? roomData.videoUrl : '',
        queue,
        queueIndex,
        typing,
        playback,
      });
    },
    onError
  );
}
