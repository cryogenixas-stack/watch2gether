import Constants from 'expo-constants';
import { Platform } from 'react-native';

let rtcEngine = null;
let rtcEventHandler = null;
let initializedAppId = '';
const JOIN_TIMEOUT_MS = 12000;
const RETRYABLE_TOKEN_ERROR_CODES = new Set([109, 110, 118]);
let hasCheckedAgoraModule = false;
let isAgoraModuleAvailable = false;

function isNativePlatform() {
  return Platform.OS === 'android' || Platform.OS === 'ios';
}

function isExpoGoRuntime() {
  return (
    Constants.appOwnership === 'expo' ||
    Constants.executionEnvironment === 'storeClient'
  );
}

function canUseAgoraModule() {
  if (hasCheckedAgoraModule) {
    return isAgoraModuleAvailable;
  }

  hasCheckedAgoraModule = true;
  if (!isNativePlatform() || isExpoGoRuntime()) {
    isAgoraModuleAvailable = false;
    return isAgoraModuleAvailable;
  }

  try {
    const AgoraRtc = require('react-native-agora');
    isAgoraModuleAvailable = typeof AgoraRtc.createAgoraRtcEngine === 'function';
  } catch {
    isAgoraModuleAvailable = false;
  }

  return isAgoraModuleAvailable;
}

function getAgoraSdk() {
  if (!isNativePlatform()) {
    throw new Error('AGORA_PLATFORM_UNSUPPORTED');
  }
  if (!canUseAgoraModule()) {
    throw new Error('AGORA_NOT_LINKED');
  }

  try {
    return require('react-native-agora');
  } catch {
    throw new Error('AGORA_NOT_LINKED');
  }
}

function assertRtcResult(code, errorPrefix) {
  if (typeof code === 'number' && code < 0) {
    throw new Error(`${errorPrefix}:${code}`);
  }
}

function normalizeChannelName(channelName) {
  return String(channelName ?? '')
    .trim()
    .toUpperCase()
    .slice(0, 64);
}

function toSafeUid(uid) {
  if (Number.isInteger(uid) && uid > 0) {
    return uid;
  }

  return 1;
}

function isRetryableTokenError({ code, message }) {
  if (RETRYABLE_TOKEN_ERROR_CODES.has(Number(code))) {
    return true;
  }

  const safeMessage = String(message ?? '').toLowerCase();
  return (
    safeMessage.includes('token') &&
    (safeMessage.includes('expire') ||
      safeMessage.includes('invalid') ||
      safeMessage.includes('privilege'))
  );
}

function getOrCreateEngine(appId) {
  const normalizedAppId = String(appId ?? '').trim();
  if (!normalizedAppId) {
    throw new Error('AGORA_APP_ID_REQUIRED');
  }

  const AgoraRtc = getAgoraSdk();
  if (!rtcEngine) {
    rtcEngine = AgoraRtc.createAgoraRtcEngine();
  }

  if (!initializedAppId) {
    const context = new AgoraRtc.RtcEngineContext();
    context.appId = normalizedAppId;
    context.channelProfile =
      AgoraRtc.ChannelProfileType.ChannelProfileCommunication;

    const initResult = rtcEngine.initialize(context);
    assertRtcResult(initResult, 'AGORA_INIT_FAILED');
    initializedAppId = normalizedAppId;
  } else if (initializedAppId !== normalizedAppId) {
    throw new Error('AGORA_APP_ID_CHANGED');
  }

  return { AgoraRtc, engine: rtcEngine };
}

function unregisterCurrentHandler() {
  if (!rtcEngine || !rtcEventHandler) {
    return;
  }

  try {
    rtcEngine.unregisterEventHandler(rtcEventHandler);
  } catch {
    // Ignore cleanup errors.
  } finally {
    rtcEventHandler = null;
  }
}

export function isAgoraAvailable() {
  return isNativePlatform() && canUseAgoraModule();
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
  const AgoraRtc = getAgoraSdk();
  return {
    uid: 0,
    sourceType: AgoraRtc.VideoSourceType.VideoSourceCameraPrimary,
    renderMode: AgoraRtc.RenderModeType.RenderModeHidden,
  };
}

export function getAgoraRemoteCanvasConfig(remoteUid) {
  const AgoraRtc = getAgoraSdk();
  return {
    uid: remoteUid,
    renderMode: AgoraRtc.RenderModeType.RenderModeHidden,
  };
}

export function getAgoraViewComponent() {
  return getAgoraSdk().RtcSurfaceView;
}

export function joinAgoraRoomCall({
  appId,
  token,
  channelName,
  uid,
  onJoinChannelSuccess,
  onRemoteUserJoined,
  onRemoteUserOffline,
  onLeaveChannel,
  onError,
}) {
  return new Promise((resolve, reject) => {
    const normalizedChannelName = normalizeChannelName(channelName);
    if (!normalizedChannelName) {
      reject(new Error('AGORA_CHANNEL_REQUIRED'));
      return;
    }

    const safeUid = toSafeUid(uid);
    const { AgoraRtc, engine } = getOrCreateEngine(appId);
    const safeToken = String(token ?? '').trim();

    let isSettled = false;
    let timeoutId = null;

    function settle(resolveHandler, value) {
      if (isSettled) {
        return;
      }

      isSettled = true;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      resolveHandler(value);
    }

    function rejectAndCleanup(error) {
      leaveAgoraRoomCall();
      settle(reject, error);
    }

    unregisterCurrentHandler();

    rtcEventHandler = {
      onJoinChannelSuccess: () => {
        onJoinChannelSuccess?.();
        settle(resolve);
      },
      onUserJoined: (_, remoteUid) => {
        onRemoteUserJoined?.(remoteUid);
      },
      onUserOffline: (_, remoteUid) => {
        onRemoteUserOffline?.(remoteUid);
      },
      onLeaveChannel: () => {
        onLeaveChannel?.();
      },
      onError: (errorCode, message) => {
        const safeMessage = typeof message === 'string' ? message : '';
        const errorPayload = {
          code: errorCode,
          message: safeMessage,
        };
        onError?.(errorPayload);

        if (isRetryableTokenError(errorPayload)) {
          rejectAndCleanup(new Error(`AGORA_TOKEN_ERROR:${errorCode}`));
        }
      },
    };
    engine.registerEventHandler(rtcEventHandler);

    try {
      assertRtcResult(engine.enableVideo(), 'AGORA_ENABLE_VIDEO_FAILED');
      assertRtcResult(engine.enableAudio(), 'AGORA_ENABLE_AUDIO_FAILED');
      assertRtcResult(
        engine.startPreview(AgoraRtc.VideoSourceType.VideoSourceCameraPrimary),
        'AGORA_PREVIEW_FAILED'
      );

      const joinResult = engine.joinChannel(
        safeToken,
        normalizedChannelName,
        safeUid,
        {
          clientRoleType: AgoraRtc.ClientRoleType.ClientRoleBroadcaster,
          publishCameraTrack: true,
          publishMicrophoneTrack: true,
          autoSubscribeAudio: true,
          autoSubscribeVideo: true,
        }
      );
      assertRtcResult(joinResult, 'AGORA_JOIN_FAILED');
    } catch (error) {
      rejectAndCleanup(error);
      return;
    }

    timeoutId = setTimeout(() => {
      rejectAndCleanup(new Error('AGORA_JOIN_TIMEOUT'));
    }, JOIN_TIMEOUT_MS);
  });
}

export function isAgoraRetryableTokenError(value) {
  const safePayload = value && typeof value === 'object' ? value : {};
  return isRetryableTokenError({
    code: safePayload.code,
    message:
      typeof safePayload.message === 'string'
        ? safePayload.message
        : typeof value?.message === 'string'
          ? value.message
          : '',
  });
}

export function leaveAgoraRoomCall() {
  if (!rtcEngine) {
    return;
  }

  try {
    rtcEngine.leaveChannel();
  } catch {
    // Ignore cleanup errors.
  }

  try {
    rtcEngine.stopPreview();
  } catch {
    // Ignore cleanup errors.
  }

  unregisterCurrentHandler();
}

export function setAgoraMicrophoneMuted(muted) {
  if (!rtcEngine) {
    throw new Error('AGORA_NOT_JOINED');
  }

  assertRtcResult(
    rtcEngine.muteLocalAudioStream(!!muted),
    'AGORA_MIC_TOGGLE_FAILED'
  );
}

export function setAgoraCameraMuted(muted) {
  if (!rtcEngine) {
    throw new Error('AGORA_NOT_JOINED');
  }

  assertRtcResult(
    rtcEngine.muteLocalVideoStream(!!muted),
    'AGORA_CAMERA_TOGGLE_FAILED'
  );
  assertRtcResult(rtcEngine.enableLocalVideo(!muted), 'AGORA_LOCAL_VIDEO_FAILED');

  if (muted) {
    try {
      rtcEngine.stopPreview();
    } catch {
      // Ignore cleanup errors.
    }
    return;
  }

  const AgoraRtc = getAgoraSdk();
  assertRtcResult(
    rtcEngine.startPreview(AgoraRtc.VideoSourceType.VideoSourceCameraPrimary),
    'AGORA_PREVIEW_FAILED'
  );
}

export function destroyAgoraRoomCall() {
  if (!rtcEngine) {
    return;
  }

  leaveAgoraRoomCall();

  try {
    rtcEngine.release();
  } catch {
    // Ignore cleanup errors.
  }

  rtcEngine = null;
  rtcEventHandler = null;
  initializedAppId = '';
}
