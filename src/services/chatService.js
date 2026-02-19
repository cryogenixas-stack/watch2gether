import {
  addDoc,
  collection,
  doc,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../../firebase';

const ROOM_COLLECTION = 'rooms';
const MESSAGE_COLLECTION = 'messages';
const MAX_MESSAGES = 100;
const MAX_EMOJI_LENGTH = 8;
const MAX_IMAGE_URL_LENGTH = 700_000;

function normalizeRoomId(roomId) {
  return roomId.trim().toUpperCase();
}

function normalizeMessageText(text) {
  return text.trim().slice(0, 400);
}

function normalizeReactionEmoji(emoji) {
  return String(emoji ?? '').trim().slice(0, MAX_EMOJI_LENGTH);
}

function normalizeImageUrl(imageUrl) {
  return String(imageUrl ?? '').trim().slice(0, MAX_IMAGE_URL_LENGTH);
}

export async function sendRoomMessage({ roomId, userId, userName, text }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedText = normalizeMessageText(text);

  if (!normalizedText) {
    throw new Error('MESSAGE_EMPTY');
  }

  const messagesRef = collection(doc(db, ROOM_COLLECTION, normalizedRoomId), MESSAGE_COLLECTION);

  await addDoc(messagesRef, {
    type: 'text',
    text: normalizedText,
    senderId: userId,
    senderName: userName.trim().slice(0, 30),
    createdAt: serverTimestamp(),
  });
}

export async function sendRoomReaction({ roomId, userId, userName, emoji }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedEmoji = normalizeReactionEmoji(emoji);

  if (!normalizedEmoji) {
    throw new Error('REACTION_EMPTY');
  }

  const messagesRef = collection(doc(db, ROOM_COLLECTION, normalizedRoomId), MESSAGE_COLLECTION);

  await addDoc(messagesRef, {
    type: 'reaction',
    emoji: normalizedEmoji,
    text: '',
    senderId: userId,
    senderName: userName.trim().slice(0, 30),
    createdAt: serverTimestamp(),
  });
}

export async function sendRoomImage({ roomId, userId, userName, imageUrl }) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const normalizedImageUrl = normalizeImageUrl(imageUrl);

  if (!normalizedImageUrl) {
    throw new Error('IMAGE_EMPTY');
  }

  if (normalizedImageUrl.length >= MAX_IMAGE_URL_LENGTH) {
    throw new Error('IMAGE_TOO_LARGE');
  }

  const messagesRef = collection(doc(db, ROOM_COLLECTION, normalizedRoomId), MESSAGE_COLLECTION);

  await addDoc(messagesRef, {
    type: 'image',
    imageUrl: normalizedImageUrl,
    text: '',
    senderId: userId,
    senderName: userName.trim().slice(0, 30),
    createdAt: serverTimestamp(),
  });
}

export function subscribeToRoomMessages(roomId, onMessagesChange, onError) {
  const normalizedRoomId = normalizeRoomId(roomId);
  const messagesRef = collection(doc(db, ROOM_COLLECTION, normalizedRoomId), MESSAGE_COLLECTION);
  const messagesQuery = query(
    messagesRef,
    orderBy('createdAt', 'asc'),
    limitToLast(MAX_MESSAGES)
  );

  return onSnapshot(
    messagesQuery,
    (snapshot) => {
      const messages = snapshot.docs.map((messageDoc) => {
        const data = messageDoc.data();
        const messageType =
          data.type === 'reaction' || data.type === 'image' || data.type === 'text'
            ? data.type
            : 'text';
        return {
          id: messageDoc.id,
          type: messageType,
          emoji: messageType === 'reaction' ? normalizeReactionEmoji(data.emoji) : '',
          imageUrl: messageType === 'image' ? normalizeImageUrl(data.imageUrl) : '',
          text: typeof data.text === 'string' ? data.text : '',
          senderId: typeof data.senderId === 'string' ? data.senderId : '',
          senderName: typeof data.senderName === 'string' ? data.senderName : 'Unknown',
          createdAt: data.createdAt ?? null,
        };
      });

      onMessagesChange(messages);
    },
    onError
  );
}
