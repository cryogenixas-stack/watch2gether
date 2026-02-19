import { View } from 'react-native';

function createUnsupportedError() {
  return new Error('AGORA_PLATFORM_UNSUPPORTED');
}

export function isAgoraAvailable() {
  return false;
}

export function buildAgoraUidFromUserId(userId) {
  const source = String(userId ?? '').trim().toUpperCase();
  if (!source) {
    return 1;
  }

  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0) % 2147483646 + 1;
}

export function getAgoraLocalCanvasConfig() {
  throw createUnsupportedError();
}

export function getAgoraRemoteCanvasConfig() {
  throw createUnsupportedError();
}

export function getAgoraViewComponent() {
  return View;
}

export function joinAgoraRoomCall() {
  return Promise.reject(createUnsupportedError());
}

export function isAgoraRetryableTokenError() {
  return false;
}

export function leaveAgoraRoomCall() {}

export function setAgoraMicrophoneMuted() {
  throw createUnsupportedError();
}

export function setAgoraCameraMuted() {
  throw createUnsupportedError();
}

export function destroyAgoraRoomCall() {}
