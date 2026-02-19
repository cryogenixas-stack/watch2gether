import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db, ensureFirebaseSession } from './firebase';

const ROOM_COLLECTION = 'rooms';
const USER_COLLECTION = 'users';
const MESSAGE_COLLECTION = 'messages';
const HISTORY_COLLECTION = 'history';
const VOICE_SIGNAL_COLLECTION = 'voice_signals';
const MAX_ROOM_USERS = 10;
const HOST_SYNC_INTERVAL_MS = 900;
const SEEK_STEP_SECONDS = 10;
const MAX_HISTORY_ITEMS = 80;
const DEFAULT_VIDEO_URL = 'https://www.w3schools.com/html/mov_bbb.mp4';

function generateRoomId() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function normalizeRoomId(value) {
  return String(value ?? '').trim().toUpperCase();
}

function getSenderName(userId) {
  const normalized = String(userId ?? '').trim();
  if (!normalized) {
    return 'Пользователь';
  }
  return `User_${normalized.slice(0, 4)}`;
}

function normalizeDisplayName(value) {
  return String(value ?? '').trim().slice(0, 30);
}

function normalizeVideoUrl(value) {
  return String(value ?? '').trim();
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(normalizeVideoUrl(value));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value && typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  if (value && typeof value.toDate === 'function') {
    return value.toDate().getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

function normalizeHistoryEntry(rawEntry, index = 0) {
  const videoUrl = normalizeVideoUrl(rawEntry?.videoUrl);
  if (!videoUrl) {
    return null;
  }

  const createdAtMs = getTimestampMs(rawEntry?.createdAtMs ?? rawEntry?.createdAt ?? rawEntry?.createdAtIso) || Date.now();
  const createdAtIso =
    typeof rawEntry?.createdAtIso === 'string' && rawEntry.createdAtIso
      ? rawEntry.createdAtIso
      : new Date(createdAtMs).toISOString();

  return {
    id: String(rawEntry?.id ?? `${createdAtMs}-${index}-${videoUrl.slice(0, 24)}`),
    videoUrl,
    addedBy: String(rawEntry?.addedBy ?? ''),
    addedByName: normalizeDisplayName(rawEntry?.addedByName) || 'Пользователь',
    source: String(rawEntry?.source ?? 'manual'),
    createdAt: rawEntry?.createdAt ?? null,
    createdAtMs,
    createdAtIso,
  };
}

function normalizeHistoryList(rawList) {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const normalized = rawList
    .map((item, index) => normalizeHistoryEntry(item, index))
    .filter(Boolean);

  normalized.sort((a, b) => b.createdAtMs - a.createdAtMs);
  return normalized;
}

function mergeHistoryLists(primaryList, secondaryList) {
  const mergedMap = new Map();
  [...normalizeHistoryList(primaryList), ...normalizeHistoryList(secondaryList)].forEach((item) => {
    const key = `${item.videoUrl}|${item.createdAtMs}|${item.addedBy}`;
    if (!mergedMap.has(key)) {
      mergedMap.set(key, item);
    }
  });
  const merged = Array.from(mergedMap.values());
  merged.sort((a, b) => b.createdAtMs - a.createdAtMs);
  return merged.slice(0, MAX_HISTORY_ITEMS);
}

function serializeHistoryForRoom(historyList) {
  return mergeHistoryLists(historyList, []).map((item) => ({
    videoUrl: item.videoUrl,
    addedBy: item.addedBy,
    addedByName: item.addedByName,
    source: item.source,
    createdAtMs: item.createdAtMs,
    createdAtIso: item.createdAtIso,
  }));
}

function formatClock(secondsValue) {
  const total = Math.max(0, Math.floor(Number(secondsValue ?? 0)));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function formatTimestamp(timestampValue) {
  if (!timestampValue) {
    return 'только что';
  }
  try {
    const ms = getTimestampMs(timestampValue);
    const asDate = ms > 0 ? new Date(ms) : new Date();
    return asDate.toLocaleString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  } catch {
    return 'только что';
  }
}

function getVoiceSignalId(userA, userB) {
  const first = String(userA ?? '').trim();
  const second = String(userB ?? '').trim();
  if (!first || !second) {
    return '';
  }
  return [first, second].sort().join('__');
}

function serializeIceCandidate(candidateLike) {
  if (!candidateLike) {
    return null;
  }
  const raw = typeof candidateLike.toJSON === 'function'
    ? candidateLike.toJSON()
    : candidateLike;

  const next = {};
  if (typeof raw.candidate === 'string' && raw.candidate.trim()) {
    next.candidate = raw.candidate;
  }
  if (typeof raw.sdpMid === 'string') {
    next.sdpMid = raw.sdpMid;
  }
  if (Number.isInteger(raw.sdpMLineIndex)) {
    next.sdpMLineIndex = raw.sdpMLineIndex;
  }
  if (typeof raw.usernameFragment === 'string') {
    next.usernameFragment = raw.usernameFragment;
  }
  return next.candidate ? next : null;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [roomData, setRoomData] = useState(null);
  const [roomInput, setRoomInput] = useState('');
  const [videoUrl, setVideoUrl] = useState(DEFAULT_VIDEO_URL);
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [isProfileReady, setIsProfileReady] = useState(false);
  const [friendIds, setFriendIds] = useState([]);
  const [friendNamesMap, setFriendNamesMap] = useState({});
  const [friendStatuses, setFriendStatuses] = useState({});
  const [presenceNowMs, setPresenceNowMs] = useState(Date.now());
  const [isHost, setIsHost] = useState(false);
  const [isMicActive, setIsMicActive] = useState(false);
  const [errorText, setErrorText] = useState('');

  const displayName = useMemo(
    () => normalizeDisplayName(displayNameInput) || getSenderName(user?.uid),
    [displayNameInput, user?.uid]
  );

  const friendProfiles = useMemo(
    () =>
      friendIds.map((friendUid) => {
        const status = friendStatuses[friendUid] || {};
        const fallbackName =
          normalizeDisplayName(friendNamesMap[friendUid]) || getSenderName(friendUid);
        const lastSeenAtMs = getTimestampMs(
          status.lastSeenAtMs || status.currentRoomUpdatedAtMs || status.updatedAtMs
        );
        const isOnline = Boolean(lastSeenAtMs) && presenceNowMs - lastSeenAtMs <= 45000;
        return {
          uid: friendUid,
          displayName: normalizeDisplayName(status.displayName) || fallbackName,
          currentRoomId: normalizeRoomId(status.currentRoomId),
          updatedAtMs: getTimestampMs(status.updatedAtMs || status.currentRoomUpdatedAtMs),
          lastSeenAtMs,
          isOnline,
        };
      }),
    [friendIds, friendNamesMap, friendStatuses, presenceNowMs]
  );

  useEffect(() => {
    let isMounted = true;

    ensureFirebaseSession().catch((error) => {
      console.error('Auth bootstrap error:', error);
      if (isMounted) {
        setErrorText('Не удалось выполнить вход в Firebase');
      }
    });

    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      if (!isMounted) {
        return;
      }
      setUser(nextUser ?? null);
      setIsProfileReady(false);
      setFriendIds([]);
      setFriendNamesMap({});
      setFriendStatuses({});
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const intervalId = setInterval(() => {
      setPresenceNowMs(Date.now());
    }, 10000);
    return () => {
      clearInterval(intervalId);
    };
  }, []);

  useEffect(() => {
    if (!user?.uid) {
      return;
    }

    let isActive = true;
    const userRef = doc(db, USER_COLLECTION, user.uid);
    getDoc(userRef)
      .then((snapshot) => {
        if (!isActive || !snapshot.exists()) {
          return;
        }
        const data = snapshot.data();
        const savedName = normalizeDisplayName(data?.displayName);
        if (savedName) {
          setDisplayNameInput((prev) => normalizeDisplayName(prev) || savedName);
          setIsProfileReady(true);
        }
      })
      .catch((error) => {
        console.error('Load profile error:', error);
      });

    return () => {
      isActive = false;
    };
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) {
      setFriendIds([]);
      setFriendNamesMap({});
      setFriendStatuses({});
      return;
    }

    const myUserRef = doc(db, USER_COLLECTION, user.uid);
    const unsubscribe = onSnapshot(
      myUserRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          setFriendIds([]);
          setFriendNamesMap({});
          return;
        }
        const data = snapshot.data();
        const nextFriendIds = Array.isArray(data.friendIds)
          ? data.friendIds.map((id) => String(id || '').trim()).filter(Boolean)
          : [];
        const nextFriendNames =
          data.friendNames && typeof data.friendNames === 'object'
            ? data.friendNames
            : {};

        setFriendIds(nextFriendIds);
        setFriendNamesMap(nextFriendNames);
      },
      (error) => {
        console.error('Friends list sync error:', error);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [user?.uid]);

  useEffect(() => {
    if (!friendIds.length) {
      setFriendStatuses({});
      return;
    }

    const unsubscribers = friendIds.map((friendUid) =>
      onSnapshot(
        doc(db, USER_COLLECTION, friendUid),
        (snapshot) => {
          const data = snapshot.exists() ? snapshot.data() : {};
          setFriendStatuses((prev) => ({
            ...prev,
            [friendUid]: {
              uid: friendUid,
            displayName: normalizeDisplayName(data.displayName),
            currentRoomId: normalizeRoomId(data.currentRoomId),
            currentRoomUpdatedAtMs: getTimestampMs(
              data.currentRoomUpdatedAtMs ?? data.currentRoomUpdatedAt
            ),
            lastSeenAtMs: getTimestampMs(data.lastSeenAtMs ?? data.updatedAtMs ?? data.currentRoomUpdatedAtMs),
          },
        }));
      },
        (error) => {
          console.error('Friend status sync error:', error);
        }
      )
    );

    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      setFriendStatuses({});
    };
  }, [friendIds]);

  const saveUserProfile = useCallback(
    async (nextName) => {
      if (!user?.uid) {
        return;
      }
      try {
        await setDoc(
          doc(db, USER_COLLECTION, user.uid),
          {
            displayName: normalizeDisplayName(nextName) || getSenderName(user.uid),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch (error) {
        console.error('Save profile error:', error);
      }
    },
    [user?.uid]
  );

  const updatePresence = useCallback(
    async (nextRoomId) => {
      if (!user?.uid) {
        return;
      }

      try {
        await setDoc(
          doc(db, USER_COLLECTION, user.uid),
          {
            displayName: normalizeDisplayName(displayNameInput) || getSenderName(user.uid),
            currentRoomId: normalizeRoomId(nextRoomId) || null,
            currentRoomUpdatedAtMs: Date.now(),
            lastSeenAtMs: Date.now(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch (error) {
        console.error('Presence update error:', error);
      }
    },
    [displayNameInput, user?.uid]
  );

  const addFriend = useCallback(
    async (friendUid, friendName) => {
      if (!user?.uid) {
        return { ok: false, message: 'Нет пользователя' };
      }

      const normalizedFriendUid = String(friendUid ?? '').trim();
      if (!normalizedFriendUid || normalizedFriendUid === user.uid) {
        return { ok: false, message: 'Нельзя добавить себя' };
      }

      try {
        const myUserRef = doc(db, USER_COLLECTION, user.uid);
        const snapshot = await getDoc(myUserRef);
        const data = snapshot.exists() ? snapshot.data() : {};
        const nextFriendIds = Array.isArray(data.friendIds)
          ? data.friendIds.filter(Boolean)
          : [];
        const nextFriendNames =
          data.friendNames && typeof data.friendNames === 'object'
            ? { ...data.friendNames }
            : {};

        if (!nextFriendIds.includes(normalizedFriendUid)) {
          nextFriendIds.push(normalizedFriendUid);
        }
        nextFriendNames[normalizedFriendUid] =
          normalizeDisplayName(friendName) || nextFriendNames[normalizedFriendUid] || getSenderName(normalizedFriendUid);

        await setDoc(
          myUserRef,
          {
            friendIds: nextFriendIds,
            friendNames: nextFriendNames,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        // Optimistic local update so the friend appears immediately in the start screen.
        setFriendIds((prev) => {
          const merged = new Set([...(Array.isArray(prev) ? prev : []), normalizedFriendUid]);
          return Array.from(merged);
        });
        setFriendNamesMap((prev) => ({
          ...(prev || {}),
          [normalizedFriendUid]: nextFriendNames[normalizedFriendUid],
        }));

        return { ok: true };
      } catch (error) {
        console.error('Add friend error:', error);
        return { ok: false, message: 'Не удалось добавить в друзья' };
      }
    },
    [user?.uid]
  );

  const handleProfileLogin = useCallback(async () => {
    if (!user) {
      setErrorText('Подождите, идет авторизация');
      return;
    }

    const normalizedName = normalizeDisplayName(displayNameInput);
    if (!normalizedName) {
      setErrorText('Введите имя перед входом');
      return;
    }

    setErrorText('');
    await saveUserProfile(normalizedName);
    await updatePresence(null);
    setIsProfileReady(true);
  }, [displayNameInput, saveUserProfile, updatePresence, user]);

  const createRoom = useCallback(async () => {
    if (!user) {
      return;
    }
    if (!isProfileReady) {
      setErrorText('Сначала введите имя и нажмите "Войти"');
      return;
    }

    setErrorText('');

    try {
      const newRoomId = generateRoomId();
      const roomRef = doc(db, ROOM_COLLECTION, newRoomId);
      const nextVideoUrl = normalizeVideoUrl(videoUrl) || DEFAULT_VIDEO_URL;
      const createdAtMs = Date.now();
      const initialHistoryEntry = {
        videoUrl: nextVideoUrl,
        addedBy: user.uid,
        addedByName: displayName,
        source: 'create-room',
        createdAtMs,
        createdAtIso: new Date(createdAtMs).toISOString(),
      };

      await saveUserProfile(displayName);

      const nextRoomData = {
        id: newRoomId,
        hostId: user.uid,
        videoUrl: nextVideoUrl,
        playing: false,
        currentTime: 0,
        lastActionBy: user.uid,
        lastActionType: 'create-room',
        participants: [user.uid],
        participantNames: { [user.uid]: displayName },
        historyItems: [initialHistoryEntry],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      await setDoc(roomRef, nextRoomData);
      try {
        await addDoc(collection(roomRef, HISTORY_COLLECTION), {
          ...initialHistoryEntry,
          createdAt: serverTimestamp(),
        });
      } catch (historyError) {
        console.error('Create initial history error:', historyError);
      }

      setRoomInput(newRoomId);
      setIsHost(true);
      setRoomData({ ...nextRoomData, id: newRoomId });
      await updatePresence(newRoomId);
    } catch (error) {
      console.error('Create room error:', error);
      setErrorText('Не удалось создать комнату');
    }
  }, [displayName, isProfileReady, saveUserProfile, updatePresence, user, videoUrl]);

  const joinRoom = useCallback(
    async (rawRoomId) => {
      if (!user) {
        return;
      }
      if (!isProfileReady) {
        setErrorText('Сначала введите имя и нажмите "Войти"');
        return;
      }

      const normalizedRoomId = normalizeRoomId(rawRoomId);
      if (!normalizedRoomId) {
        setErrorText('Введите код комнаты');
        return;
      }

      setErrorText('');

      try {
        const roomRef = doc(db, ROOM_COLLECTION, normalizedRoomId);
        await saveUserProfile(displayName);
        const snapshot = await getDoc(roomRef);

        if (!snapshot.exists()) {
          setErrorText('Комната не найдена');
          return;
        }

        const data = snapshot.data();
        const participants = Array.isArray(data.participants) ? data.participants : [];

        if (participants.length >= MAX_ROOM_USERS && !participants.includes(user.uid)) {
          setErrorText('Комната заполнена');
          return;
        }

        let nextParticipants = participants;
        const participantNames =
          data.participantNames && typeof data.participantNames === 'object'
            ? { ...data.participantNames }
            : {};
        const needsParticipantAdd = !participants.includes(user.uid);
        const needsNameUpdate = participantNames[user.uid] !== displayName;

        participantNames[user.uid] = displayName;
        if (needsParticipantAdd) {
          nextParticipants = [...participants, user.uid];
        }

        if (needsParticipantAdd || needsNameUpdate) {
          await updateDoc(roomRef, {
            participants: nextParticipants,
            participantNames,
            lastActionBy: user.uid,
            lastActionType: needsParticipantAdd ? 'join-room' : 'update-name',
            updatedAt: serverTimestamp(),
          });
        }

        setRoomInput(normalizedRoomId);
        setIsHost(data.hostId === user.uid);
        setRoomData({
          ...data,
          id: normalizedRoomId,
          participants: nextParticipants,
          participantNames,
        });
        await updatePresence(normalizedRoomId);
      } catch (error) {
        console.error('Join room error:', error);
        setErrorText('Не удалось войти в комнату');
      }
    },
    [displayName, isProfileReady, saveUserProfile, updatePresence, user]
  );

  const exitRoom = useCallback(
    async ({ skipRemote = false } = {}) => {
      const activeRoomId = normalizeRoomId(roomData?.id);

      if (!skipRemote && user && activeRoomId) {
        try {
          const roomRef = doc(db, ROOM_COLLECTION, activeRoomId);
          const snapshot = await getDoc(roomRef);

          if (snapshot.exists()) {
            const data = snapshot.data();
            const participants = Array.isArray(data.participants) ? data.participants : [];
            const remainingParticipants = participants.filter((participantId) => participantId !== user.uid);
            const participantNames =
              data.participantNames && typeof data.participantNames === 'object'
                ? { ...data.participantNames }
                : {};
            delete participantNames[user.uid];

            if (data.hostId === user.uid || remainingParticipants.length === 0) {
              await deleteDoc(roomRef);
            } else {
              await updateDoc(roomRef, {
                participants: remainingParticipants,
                participantNames,
                updatedAt: serverTimestamp(),
              });
            }
          }
        } catch (error) {
          console.error('Leave room error:', error);
        }
      }

      setRoomData(null);
      setIsHost(false);
      setIsMicActive(false);
      await updatePresence(null);
    },
    [roomData?.id, updatePresence, user]
  );

  useEffect(() => {
    if (!user?.uid || !isProfileReady) {
      return;
    }

    const activeRoomId = normalizeRoomId(roomData?.id) || null;
    void updatePresence(activeRoomId);

    const intervalId = setInterval(() => {
      void updatePresence(activeRoomId);
    }, 15000);

    return () => {
      clearInterval(intervalId);
    };
  }, [isProfileReady, roomData?.id, updatePresence, user?.uid]);

  if (!roomData) {
    return (
      <div className="app auth-root">
        <div className="bg-orb orb-left" />
        <div className="bg-orb orb-right" />

        <div className="auth-layout">
          <div className="auth-wrap">
            <header className="auth-header">
              <h1 className="brand">PINGVINENOK.APP</h1>
              <p className="brand-sub">Смотрите. Общайтесь. Синхронно.</p>
            </header>

            <section className="panel">
              {errorText ? <div className="error-box">{errorText}</div> : null}

              <label className="label">Ваше имя</label>
              <input
                className="input"
                value={displayNameInput}
                onChange={(event) => setDisplayNameInput(event.target.value)}
                placeholder="Например: Лера"
              />

              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void handleProfileLogin();
                }}
                disabled={!user || isProfileReady}
              >
                {isProfileReady ? 'Вошли' : 'Войти'}
              </button>

              {isProfileReady ? (
                <>
                  <label className="label auth-after-login">Источник видео</label>
                  <input
                    className="input"
                    value={videoUrl}
                    onChange={(event) => setVideoUrl(event.target.value)}
                    placeholder="Вставьте ссылку на mp4 или YouTube..."
                  />

                  <button type="button" className="btn btn-primary" onClick={createRoom} disabled={!user}>
                    Создать комнату
                  </button>

                  <div className="divider">Или войти</div>

                  <div className="row">
                    <input
                      className="input input-code"
                      value={roomInput}
                      onChange={(event) => setRoomInput(event.target.value)}
                      placeholder="ID КОД"
                    />
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        void joinRoom(roomInput);
                      }}
                      disabled={!user}
                    >
                      Войти
                    </button>
                  </div>
                </>
              ) : (
                <div className="auth-hint">Нажмите "Войти", чтобы открыть комнаты и список друзей</div>
              )}
            </section>
          </div>

          <aside className="friends-wrap">
            <section className="panel friends-panel">
              <div className="friends-title">Друзья</div>
              {!isProfileReady && friendProfiles.length === 0 ? (
                <div className="friends-empty">Сначала авторизуйтесь по имени</div>
              ) : null}
              {friendProfiles.length === 0 && isProfileReady ? (
                <div className="friends-empty">Пока нет друзей. Добавляйте их в комнате через кнопку 👥.</div>
              ) : null}
              {friendProfiles.map((friend) => {
                  const watchingRoomId = normalizeRoomId(friend.currentRoomId);
                  const isWatching = Boolean(watchingRoomId) && friend.isOnline;
                  const canQuickJoin = Boolean(watchingRoomId);
                  return (
                    <div key={friend.uid} className="friend-card">
                      <div className="friend-main">
                        <div className="friend-name-row">
                          <div className="friend-name">{friend.displayName}</div>
                          <span className={`friend-dot ${friend.isOnline ? 'online' : ''}`} />
                        </div>
                        <div className={`friend-status ${isWatching ? 'watching' : ''}`}>
                          {isWatching
                            ? `Смотрит комнату ${watchingRoomId}`
                            : friend.isOnline
                              ? 'В сети'
                              : 'Не в сети'}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost friend-join"
                        disabled={!canQuickJoin}
                        onClick={() => {
                          if (!canQuickJoin) {
                            return;
                          }
                          setRoomInput(watchingRoomId);
                          void joinRoom(watchingRoomId);
                        }}
                      >
                        {canQuickJoin ? 'К комнате' : 'Недоступно'}
                      </button>
                    </div>
                  );
                })}
            </section>
          </aside>
        </div>

        <style>{WEB_CSS}</style>
      </div>
    );
  }

  return (
    <>
      <RoomView
        room={roomData}
        user={user}
        isHost={isHost}
        onExit={exitRoom}
        isMicActive={isMicActive}
        setIsMicActive={setIsMicActive}
        setIsHost={setIsHost}
        displayName={displayName}
        friendIds={friendIds}
        onAddFriend={addFriend}
      />
      <style>{WEB_CSS}</style>
    </>
  );
}

function RoomView({
  room,
  user,
  isHost,
  onExit,
  isMicActive,
  setIsMicActive,
  setIsHost,
  displayName,
  friendIds,
  onAddFriend,
}) {
  const [roomData, setRoomData] = useState(room);
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [showControls, setShowControls] = useState(true);
  const [chatError, setChatError] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [connectedVoiceCount, setConnectedVoiceCount] = useState(0);
  const [subcollectionHistoryItems, setSubcollectionHistoryItems] = useState([]);
  const [roomHistoryItems, setRoomHistoryItems] = useState(() => normalizeHistoryList(room?.historyItems));
  const [historyError, setHistoryError] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [newVideoUrl, setNewVideoUrl] = useState('');
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [timelineDuration, setTimelineDuration] = useState(0);
  const [timelinePosition, setTimelinePosition] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubPosition, setScrubPosition] = useState(0);
  const [isPeopleOpen, setIsPeopleOpen] = useState(false);
  const [participantsError, setParticipantsError] = useState('');
  const [addingFriendUid, setAddingFriendUid] = useState('');
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [isVideoPlaybackBlocked, setIsVideoPlaybackBlocked] = useState(false);
  const [voiceSyncRetryKey, setVoiceSyncRetryKey] = useState(0);

  const videoRef = useRef(null);
  const videoWrapRef = useRef(null);
  const messagesRef = useRef(null);
  const hideControlsTimerRef = useRef(null);
  const lastPlaybackSyncAtRef = useRef(0);
  const localAudioStreamRef = useRef(null);
  const peerConnectionsRef = useRef(new Map());
  const peerSignalUnsubsRef = useRef(new Map());
  const peerCandidateSeenRef = useRef(new Map());
  const pendingLocalCandidatesRef = useRef(new Map());
  const localCandidateFlushTimersRef = useRef(new Map());
  const voiceSignalRetryTimersRef = useRef(new Map());
  const remoteAudioRef = useRef(new Map());
  const voiceSessionIdByRemoteRef = useRef(new Map());

  const roomRef = useMemo(() => doc(db, ROOM_COLLECTION, room.id), [room.id]);
  const isHostRef = useRef(isHost);

  useEffect(() => {
    isHostRef.current = isHost;
  }, [isHost]);

  const mergedHistoryItems = useMemo(
    () => mergeHistoryLists(subcollectionHistoryItems, roomHistoryItems),
    [roomHistoryItems, subcollectionHistoryItems]
  );

  const filteredHistory = useMemo(() => {
    const needle = historySearch.trim().toLowerCase();
    if (!needle) {
      return mergedHistoryItems;
    }
    return mergedHistoryItems.filter((item) => {
      const byUrl = String(item.videoUrl ?? '').toLowerCase();
      const byName = String(item.addedByName ?? '').toLowerCase();
      return byUrl.includes(needle) || byName.includes(needle);
    });
  }, [historySearch, mergedHistoryItems]);

  const participantsList = useMemo(() => {
    const ids = Array.isArray(roomData?.participants) ? roomData.participants : [];
    const names =
      roomData?.participantNames && typeof roomData.participantNames === 'object'
        ? roomData.participantNames
        : {};

    return ids.map((participantUid) => {
      const normalizedUid = String(participantUid ?? '').trim();
      const knownName =
        normalizeDisplayName(names[normalizedUid]) ||
        (normalizedUid === user?.uid ? displayName : getSenderName(normalizedUid));
      return {
        uid: normalizedUid,
        name: knownName,
        isSelf: normalizedUid === user?.uid,
        isFriend: Array.isArray(friendIds) && friendIds.includes(normalizedUid),
      };
    });
  }, [displayName, friendIds, roomData?.participantNames, roomData?.participants, user?.uid]);

  const isWebRtcSupported = typeof window !== 'undefined' && typeof RTCPeerConnection !== 'undefined';

  const recalcConnectedVoiceCount = useCallback(() => {
    const peers = Array.from(peerConnectionsRef.current.values());
    const connected = peers.filter((peer) =>
      peer &&
      (peer.connectionState === 'connected' || peer.connectionState === 'completed')
    ).length;
    setConnectedVoiceCount(connected);
  }, []);

  const applyMicStateToLocalTracks = useCallback((enabled) => {
    const stream = localAudioStreamRef.current;
    if (!stream) {
      return;
    }
    stream.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  }, []);

  const ensureLocalAudioStream = useCallback(async () => {
    if (localAudioStreamRef.current) {
      return localAudioStreamRef.current;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('MIC_NOT_SUPPORTED');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    localAudioStreamRef.current = stream;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = Boolean(isMicActive);
    });
    return stream;
  }, [isMicActive]);

  useEffect(() => {
    applyMicStateToLocalTracks(Boolean(isMicActive));
  }, [applyMicStateToLocalTracks, isMicActive]);

  const attachLocalTrackToPeer = useCallback((peerConnection) => {
    if (!peerConnection || !localAudioStreamRef.current) {
      return;
    }
    const localTrack = localAudioStreamRef.current.getAudioTracks()[0];
    if (!localTrack) {
      return;
    }

    const audioSenderFromSenders = peerConnection
      .getSenders()
      .find((sender) => sender.track && sender.track.kind === 'audio');
    const audioSenderFromTransceiver = peerConnection
      .getTransceivers()
      .find((transceiver) => transceiver.receiver?.track?.kind === 'audio')?.sender;
    const audioSender = audioSenderFromSenders || audioSenderFromTransceiver;

    if (audioSender) {
      audioSender.replaceTrack(localTrack).catch((error) => {
        console.error('Voice replaceTrack error:', error);
      });
      return;
    }

    try {
      peerConnection.addTrack(localTrack, localAudioStreamRef.current);
    } catch (error) {
      console.error('Voice addTrack error:', error);
    }
  }, []);

  const resumeRemoteAudioPlayback = useCallback(() => {
    remoteAudioRef.current.forEach((audioNode) => {
      if (!audioNode) {
        return;
      }
      audioNode.play().catch(() => {});
    });
  }, []);

  const removeRemoteAudioNode = useCallback((remoteUid) => {
    const node = remoteAudioRef.current.get(remoteUid);
    if (!node) {
      return;
    }
    try {
      node.pause();
      node.srcObject = null;
      node.remove();
    } catch {
      // ignore cleanup errors
    }
    remoteAudioRef.current.delete(remoteUid);
  }, []);

  const queueLocalIceCandidate = useCallback(
    (remoteUid, signalDocRef, localCandidatesField, candidateEntry) => {
      if (!remoteUid || !signalDocRef || !localCandidatesField || !candidateEntry) {
        return;
      }

      const queue = pendingLocalCandidatesRef.current.get(remoteUid) || [];
      queue.push(candidateEntry);
      pendingLocalCandidatesRef.current.set(remoteUid, queue);

      if (localCandidateFlushTimersRef.current.has(remoteUid)) {
        return;
      }

      const flush = () => {
        localCandidateFlushTimersRef.current.delete(remoteUid);
        const batch = pendingLocalCandidatesRef.current.get(remoteUid) || [];
        if (!batch.length) {
          return;
        }

        pendingLocalCandidatesRef.current.set(remoteUid, []);

        setDoc(
          signalDocRef,
          {
            [localCandidatesField]: arrayUnion(...batch),
            updatedAtMs: Date.now(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch((error) => {
          const errorCode = String(error?.code ?? '').toLowerCase();
          const isRetryable =
            errorCode.includes('resource-exhausted') ||
            errorCode.includes('unavailable') ||
            errorCode.includes('deadline-exceeded') ||
            errorCode.includes('aborted');

          const rest = pendingLocalCandidatesRef.current.get(remoteUid) || [];
          pendingLocalCandidatesRef.current.set(remoteUid, [...batch, ...rest].slice(-80));

          if (!localCandidateFlushTimersRef.current.has(remoteUid)) {
            const retryDelayMs = isRetryable ? 900 : 350;
            const retryTimer = setTimeout(flush, retryDelayMs);
            localCandidateFlushTimersRef.current.set(remoteUid, retryTimer);
          }

          console.error('Voice ICE send error:', error);
          if (errorCode.includes('permission-denied')) {
            setVoiceError('Голос заблокирован правилами Firestore (voice_signals). Нужен доступ read/write.');
            return;
          }
          if (!isRetryable) {
            setVoiceError('Не удалось отправить данные голоса. Проверьте интернет и перезайдите в комнату.');
          }
        });
      };

      const timer = setTimeout(flush, 140);
      localCandidateFlushTimersRef.current.set(remoteUid, timer);
    },
    []
  );

  const closePeer = useCallback(
    (remoteUid) => {
      const peer = peerConnectionsRef.current.get(remoteUid);
      if (peer) {
        try {
          peer.onicecandidate = null;
          peer.ontrack = null;
          peer.onconnectionstatechange = null;
          peer.close();
        } catch {
          // ignore cleanup errors
        }
      }
      peerConnectionsRef.current.delete(remoteUid);

      const unsubscribe = peerSignalUnsubsRef.current.get(remoteUid);
      if (unsubscribe) {
        unsubscribe();
      }
      peerSignalUnsubsRef.current.delete(remoteUid);
      peerCandidateSeenRef.current.delete(remoteUid);
      voiceSessionIdByRemoteRef.current.delete(remoteUid);
      const flushTimer = localCandidateFlushTimersRef.current.get(remoteUid);
      if (flushTimer) {
        clearTimeout(flushTimer);
      }
      localCandidateFlushTimersRef.current.delete(remoteUid);
      pendingLocalCandidatesRef.current.delete(remoteUid);
      const retryTimer = voiceSignalRetryTimersRef.current.get(remoteUid);
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
      voiceSignalRetryTimersRef.current.delete(remoteUid);
      removeRemoteAudioNode(remoteUid);
      recalcConnectedVoiceCount();
    },
    [recalcConnectedVoiceCount, removeRemoteAudioNode]
  );

  const getOrCreatePeerConnection = useCallback(
    (remoteUid) => {
      if (!user?.uid || !remoteUid || !isWebRtcSupported) {
        return null;
      }

      const existing = peerConnectionsRef.current.get(remoteUid);
      if (existing) {
        attachLocalTrackToPeer(existing);
        return existing;
      }

      const peerConnection = new RTCPeerConnection({
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:openrelay.metered.ca:80' },
          {
            urls: 'turn:openrelay.metered.ca:80',
            username: 'openrelayproject',
            credential: 'openrelayproject',
          },
          {
            urls: 'turn:openrelay.metered.ca:443',
            username: 'openrelayproject',
            credential: 'openrelayproject',
          },
          {
            urls: 'turn:openrelay.metered.ca:443?transport=tcp',
            username: 'openrelayproject',
            credential: 'openrelayproject',
          },
        ],
      });
      peerConnectionsRef.current.set(remoteUid, peerConnection);
      peerCandidateSeenRef.current.set(remoteUid, new Set());

      try {
        peerConnection.addTransceiver('audio', { direction: 'sendrecv' });
      } catch (error) {
        console.warn('Audio transceiver setup warning:', error);
      }

      const signalDocId = getVoiceSignalId(user.uid, remoteUid);
      const signalDocRef = doc(roomRef, VOICE_SIGNAL_COLLECTION, signalDocId);
      const isLocalInitiator = user.uid < remoteUid;
      const localCandidatesField = isLocalInitiator ? 'initiatorCandidates' : 'responderCandidates';

      peerConnection.onicecandidate = (event) => {
        if (!event.candidate) {
          return;
        }
        const encodedCandidate = serializeIceCandidate(event.candidate);
        if (!encodedCandidate) {
          return;
        }
        const sessionId = voiceSessionIdByRemoteRef.current.get(remoteUid) || '';
        const candidateEntry = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          fromId: user.uid,
          toId: remoteUid,
          sessionId,
          candidate: encodedCandidate,
          createdAtMs: Date.now(),
        };
        queueLocalIceCandidate(remoteUid, signalDocRef, localCandidatesField, candidateEntry);
      };

      peerConnection.ontrack = (event) => {
        if (event.track && event.track.kind !== 'audio') {
          return;
        }

        let audioNode = remoteAudioRef.current.get(remoteUid);
        if (!audioNode) {
          audioNode = document.createElement('audio');
          audioNode.autoplay = true;
          audioNode.playsInline = true;
          audioNode.setAttribute('playsinline', 'true');
          audioNode.setAttribute('webkit-playsinline', 'true');
          audioNode.muted = false;
          audioNode.volume = 1;
          audioNode.style.display = 'none';
          document.body.appendChild(audioNode);
          remoteAudioRef.current.set(remoteUid, audioNode);
        }

        const [incomingStream] = event.streams;
        if (incomingStream) {
          audioNode.srcObject = incomingStream;
        } else {
          audioNode.srcObject = new MediaStream([event.track]);
        }
        if (event.track) {
          event.track.onunmute = () => {
            audioNode.play().catch(() => {});
          };
        }
        audioNode.play().catch(() => {
          setVoiceError('Чтобы слышать голос, коснитесь экрана и включите звук устройства');
        });
        resumeRemoteAudioPlayback();
      };

      peerConnection.onconnectionstatechange = () => {
        const state = peerConnection.connectionState;
        if (state === 'failed' || state === 'disconnected' || state === 'closed') {
          removeRemoteAudioNode(remoteUid);
        }
        recalcConnectedVoiceCount();
      };

      peerConnection.oniceconnectionstatechange = () => {
        const state = peerConnection.iceConnectionState;
        if (state === 'failed') {
          console.warn(`Voice ICE failed with ${remoteUid}`);
        }
      };

      attachLocalTrackToPeer(peerConnection);
      return peerConnection;
    },
    [attachLocalTrackToPeer, isWebRtcSupported, queueLocalIceCandidate, recalcConnectedVoiceCount, removeRemoteAudioNode, resumeRemoteAudioPlayback, roomRef, user?.uid]
  );

  const ensureOfferForRemote = useCallback(
    async (remoteUid) => {
      if (!user?.uid || !remoteUid || user.uid >= remoteUid || !isWebRtcSupported) {
        return;
      }
      const peerConnection = getOrCreatePeerConnection(remoteUid);
      if (!peerConnection) {
        return;
      }

      const signalDocId = getVoiceSignalId(user.uid, remoteUid);
      const signalDocRef = doc(roomRef, VOICE_SIGNAL_COLLECTION, signalDocId);
      try {
        const nextSessionId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        voiceSessionIdByRemoteRef.current.set(remoteUid, nextSessionId);
        peerCandidateSeenRef.current.set(remoteUid, new Set());
        const pendingTimer = localCandidateFlushTimersRef.current.get(remoteUid);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
        }
        localCandidateFlushTimersRef.current.delete(remoteUid);
        pendingLocalCandidatesRef.current.delete(remoteUid);

        const offer = await peerConnection.createOffer({
          offerToReceiveAudio: true,
        });
        await peerConnection.setLocalDescription(offer);
        await setDoc(
          signalDocRef,
          {
            initiatorId: user.uid,
            responderId: remoteUid,
            sessionId: nextSessionId,
            offerCreatedAtMs: Date.now(),
            offer: { type: offer.type, sdp: offer.sdp },
            answer: null,
            initiatorCandidates: [],
            responderCandidates: [],
            updatedAtMs: Date.now(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch (error) {
        console.error('Voice offer error:', error);
      }
    },
    [getOrCreatePeerConnection, isWebRtcSupported, roomRef, user?.uid]
  );

  const syncPlaybackState = useCallback(
    async ({ force = false, explicitTime, explicitPlaying, actionType = 'sync' } = {}) => {
      if (!videoRef.current || !user?.uid) {
        return;
      }

      const now = Date.now();
      if (!force && now - lastPlaybackSyncAtRef.current < HOST_SYNC_INTERVAL_MS) {
        return;
      }

      lastPlaybackSyncAtRef.current = now;

      try {
        await updateDoc(roomRef, {
          playing: typeof explicitPlaying === 'boolean' ? explicitPlaying : !videoRef.current.paused,
          currentTime:
            typeof explicitTime === 'number'
              ? explicitTime
              : Number(videoRef.current.currentTime ?? 0),
          lastActionBy: user.uid,
          lastActionType: actionType,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        console.error('Playback sync error:', error);
      }
    },
    [roomRef, user?.uid]
  );

  const pushHistoryItem = useCallback(
    async (videoUrl, source) => {
      if (!user?.uid || !videoUrl) {
        return;
      }
      const createdAtMs = Date.now();
      const entryForRoom = {
        videoUrl: normalizeVideoUrl(videoUrl),
        addedBy: user.uid,
        addedByName: displayName || getSenderName(user.uid),
        source: source || 'manual',
        createdAtMs,
        createdAtIso: new Date(createdAtMs).toISOString(),
      };

      try {
        await addDoc(collection(roomRef, HISTORY_COLLECTION), {
          ...entryForRoom,
          createdAt: serverTimestamp(),
        });
      } catch (subcollectionError) {
        console.error('History subcollection write error:', subcollectionError);
      }

      try {
        const snapshot = await getDoc(roomRef);
        if (!snapshot.exists()) {
          return;
        }
        const existingHistory = normalizeHistoryList(snapshot.data()?.historyItems);
        const mergedHistory = mergeHistoryLists([entryForRoom], existingHistory);
        await updateDoc(roomRef, {
          historyItems: serializeHistoryForRoom(mergedHistory),
          updatedAt: serverTimestamp(),
        });
      } catch (roomHistoryError) {
        console.error('History room write error:', roomHistoryError);
        throw roomHistoryError;
      }
    },
    [displayName, roomRef, user?.uid]
  );

  const applyVideoUrlToRoom = useCallback(
    async (rawUrl, { addToHistory = true, source = 'manual' } = {}) => {
      if (!user?.uid) {
        return false;
      }

      const nextUrl = normalizeVideoUrl(rawUrl);
      if (!nextUrl || !isHttpUrl(nextUrl)) {
        setHistoryError('Нужна корректная ссылка вида https://...');
        return false;
      }

      setHistoryError('');

      try {
        await updateDoc(roomRef, {
          videoUrl: nextUrl,
          currentTime: 0,
          playing: false,
          lastActionBy: user.uid,
          lastActionType: 'video-change',
          updatedAt: serverTimestamp(),
        });

        if (videoRef.current) {
          videoRef.current.pause();
          videoRef.current.currentTime = 0;
        }

        if (addToHistory) {
          try {
            await pushHistoryItem(nextUrl, source);
          } catch (historyWriteError) {
            console.error('History write error:', historyWriteError);
            setHistoryError('Видео сменилось, но история не сохранилась');
          }
        }

        return true;
      } catch (error) {
        console.error('Apply video URL error:', error);
        setHistoryError('Не удалось обновить видео в комнате');
        return false;
      }
    },
    [pushHistoryItem, roomRef, user?.uid]
  );

  const seekBy = useCallback(
    async (deltaSeconds) => {
      if (!videoRef.current || !user?.uid) {
        return;
      }

      const current = Number(videoRef.current.currentTime ?? 0);
      const duration = Number(videoRef.current.duration ?? 0);
      let nextTime = current + deltaSeconds;
      if (Number.isFinite(duration) && duration > 0) {
        nextTime = Math.min(Math.max(nextTime, 0), duration);
      } else {
        nextTime = Math.max(nextTime, 0);
      }

      videoRef.current.currentTime = nextTime;
      setTimelinePosition(nextTime);
      setScrubPosition(nextTime);
      await syncPlaybackState({
        force: true,
        explicitTime: nextTime,
        explicitPlaying: !videoRef.current.paused,
        actionType: 'seek',
      });
    },
    [syncPlaybackState, user?.uid]
  );

  const tryResumeVideoPlayback = useCallback(
    async (shouldPlay = roomData?.playing) => {
      const videoNode = videoRef.current;
      if (!videoNode || !shouldPlay) {
        setIsVideoPlaybackBlocked(false);
        return false;
      }
      if (!videoNode.paused) {
        setIsVideoPlaybackBlocked(false);
        return true;
      }

      try {
        await videoNode.play();
        setIsVideoPlaybackBlocked(false);
        return true;
      } catch (error) {
        const reason = String(error?.name ?? error?.message ?? '').toLowerCase();
        if (reason.includes('notallowed') || reason.includes('abort')) {
          setIsVideoPlaybackBlocked(true);
        }
        return false;
      }
    },
    [roomData?.playing]
  );

  useEffect(() => {
    setTimelineDuration(0);
    setTimelinePosition(0);
    setScrubPosition(0);
  }, [roomData?.videoUrl]);

  useEffect(() => {
    const unsubscribe = onSnapshot(
      roomRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          void onExit({ skipRemote: true });
          return;
        }

        const nextRoom = snapshot.data();
        const nextRoomId = normalizeRoomId(room.id);
        const nextIsHost = nextRoom.hostId === user?.uid;
        const actionBy = String(nextRoom.lastActionBy ?? '');

        setRoomData({ ...nextRoom, id: nextRoomId });
        setRoomHistoryItems(normalizeHistoryList(nextRoom.historyItems));
        setIsHost(nextIsHost);

        if (videoRef.current && (!actionBy || actionBy !== user?.uid)) {
          const targetTime = Number(nextRoom.currentTime ?? 0);
          const currentTime = Number(videoRef.current.currentTime ?? 0);
          const drift = Math.abs(currentTime - targetTime);

          if (!isScrubbing) {
            setTimelinePosition(targetTime);
            setScrubPosition(targetTime);
          }

          if (drift > 1.1) {
            videoRef.current.currentTime = targetTime;
          }

          if (nextRoom.playing && videoRef.current.paused) {
            void tryResumeVideoPlayback(nextRoom.playing);
          } else if (!nextRoom.playing && !videoRef.current.paused) {
            videoRef.current.pause();
          }
          if (!nextRoom.playing) {
            setIsVideoPlaybackBlocked(false);
          }
        }
      },
      (error) => {
        console.error('Room sync error:', error);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [isScrubbing, onExit, room.id, roomRef, setIsHost, tryResumeVideoPlayback, user?.uid]);

  useEffect(() => {
    const messagesQuery = query(
      collection(roomRef, MESSAGE_COLLECTION),
      orderBy('createdAt', 'asc')
    );

    const unsubscribe = onSnapshot(
      messagesQuery,
      (snapshot) => {
        setMessages(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
        setTimeout(() => {
          if (messagesRef.current) {
            messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
          }
        }, 50);
      },
      (error) => {
        console.error('Chat sync error:', error);
        setChatError('Ошибка синхронизации чата');
      }
    );

    return () => {
      unsubscribe();
    };
  }, [roomRef]);

  useEffect(() => {
    const historyQuery = query(
      collection(roomRef, HISTORY_COLLECTION),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(
      historyQuery,
      (snapshot) => {
        setHistoryError('');
        setSubcollectionHistoryItems(
          normalizeHistoryList(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })))
        );
      },
      (error) => {
        console.error('History sync error:', error);
        setHistoryError('Подколлекция истории недоступна, показан резервный список');
        setSubcollectionHistoryItems([]);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [roomRef]);

  useEffect(() => {
    if (!isWebRtcSupported) {
      setVoiceError('Голос не поддерживается в этом браузере');
      return;
    }
    setVoiceError('');
  }, [isWebRtcSupported]);

  useEffect(() => {
    if (!user?.uid || !isWebRtcSupported) {
      return;
    }

    const participantIds = Array.isArray(roomData?.participants) ? roomData.participants : [];
    const remoteIds = participantIds
      .map((participantUid) => String(participantUid ?? '').trim())
      .filter((participantUid) => participantUid && participantUid !== user.uid);

    const remoteIdSet = new Set(remoteIds);

    Array.from(peerSignalUnsubsRef.current.keys()).forEach((existingUid) => {
      if (!remoteIdSet.has(existingUid)) {
        closePeer(existingUid);
      }
    });

    remoteIds.forEach((remoteUid) => {
      if (!peerSignalUnsubsRef.current.has(remoteUid)) {
        const signalDocId = getVoiceSignalId(user.uid, remoteUid);
        const signalDocRef = doc(roomRef, VOICE_SIGNAL_COLLECTION, signalDocId);

        const unsubscribeSignal = onSnapshot(
          signalDocRef,
          async (snapshot) => {
            const peerConnection = getOrCreatePeerConnection(remoteUid);
            if (!peerConnection) {
              return;
            }

            const signalData = snapshot.exists() ? snapshot.data() : {};
            setVoiceError((prev) => {
              if (!prev) {
                return prev;
              }
              if (prev.includes('синхронизац') || prev.includes('Firestore') || prev.includes('данные голоса')) {
                return '';
              }
              return prev;
            });
            const signalSessionId = String(signalData?.sessionId ?? '');
            const knownSessionId = String(voiceSessionIdByRemoteRef.current.get(remoteUid) ?? '');
            if (signalSessionId && signalSessionId !== knownSessionId) {
              voiceSessionIdByRemoteRef.current.set(remoteUid, signalSessionId);
              peerCandidateSeenRef.current.set(remoteUid, new Set());
            }
            const isInitiator = user.uid < remoteUid;
            const remoteCandidatesField = isInitiator ? 'responderCandidates' : 'initiatorCandidates';

            if (isInitiator && !signalData?.offer?.sdp) {
              await ensureOfferForRemote(remoteUid);
              return;
            }

            if (!isInitiator && signalData?.offer?.sdp) {
              const remoteSdp = String(peerConnection.currentRemoteDescription?.sdp ?? '');
              if (!remoteSdp || remoteSdp !== signalData.offer.sdp) {
                try {
                  await peerConnection.setRemoteDescription(signalData.offer);
                  const answer = await peerConnection.createAnswer();
                  await peerConnection.setLocalDescription(answer);
                  await setDoc(
                    signalDocRef,
                    {
                      answer: { type: answer.type, sdp: answer.sdp },
                      responderId: user.uid,
                      sessionId: signalSessionId || knownSessionId || null,
                      updatedAtMs: Date.now(),
                      updatedAt: serverTimestamp(),
                    },
                    { merge: true }
                  );
                } catch (error) {
                  console.error('Voice answer error:', error);
                }
              }
            }

            if (isInitiator && signalData?.answer?.sdp) {
              const remoteSdp = String(peerConnection.currentRemoteDescription?.sdp ?? '');
              const expectedSessionId = String(voiceSessionIdByRemoteRef.current.get(remoteUid) ?? '');
              const sessionMatches =
                !expectedSessionId || !signalSessionId || expectedSessionId === signalSessionId;
              if (
                sessionMatches &&
                peerConnection.localDescription?.type === 'offer' &&
                (!remoteSdp || remoteSdp !== signalData.answer.sdp)
              ) {
                try {
                  await peerConnection.setRemoteDescription(signalData.answer);
                } catch (error) {
                  console.error('Voice remote answer apply error:', error);
                }
              }
            }

            const seenSet = peerCandidateSeenRef.current.get(remoteUid) || new Set();
            const remoteCandidates = Array.isArray(signalData?.[remoteCandidatesField])
              ? signalData[remoteCandidatesField]
              : [];
            for (const candidateData of remoteCandidates) {
              if (!candidateData?.candidate) {
                continue;
              }
              if (candidateData?.toId !== user.uid || candidateData?.fromId !== remoteUid) {
                continue;
              }
              const expectedSessionId = String(voiceSessionIdByRemoteRef.current.get(remoteUid) ?? '');
              const candidateSessionId = String(candidateData?.sessionId ?? '');
              if (expectedSessionId && candidateSessionId && expectedSessionId !== candidateSessionId) {
                continue;
              }
              const candidateId = String(
                candidateData?.id || `${candidateSessionId}_${JSON.stringify(candidateData?.candidate)}`
              );
              if (seenSet.has(candidateId)) {
                continue;
              }
              const normalizedCandidate = serializeIceCandidate(candidateData.candidate);
              if (!normalizedCandidate) {
                continue;
              }
              seenSet.add(candidateId);
              try {
                await peerConnection.addIceCandidate(normalizedCandidate);
              } catch (error) {
                console.error('Voice ICE apply error:', error);
              }
            }
            peerCandidateSeenRef.current.set(remoteUid, seenSet);
          },
          (error) => {
            console.error('Voice signal sync error:', error);
            const errorCode = String(error?.code ?? '').toLowerCase();
            if (errorCode.includes('permission-denied')) {
              setVoiceError('Голос заблокирован правилами Firestore (voice_signals). Нужен доступ read/write.');
              return;
            }

            const isRetryable =
              errorCode.includes('unavailable') ||
              errorCode.includes('resource-exhausted') ||
              errorCode.includes('deadline-exceeded') ||
              errorCode.includes('aborted') ||
              errorCode.includes('cancelled');

            setVoiceError(
              isRetryable
                ? 'Временная ошибка голосовой синхронизации. Пробуем переподключить...'
                : 'Ошибка голосовой синхронизации. Проверьте сеть и разрешение микрофона.'
            );

            if (!voiceSignalRetryTimersRef.current.has(remoteUid)) {
              const timer = setTimeout(() => {
                voiceSignalRetryTimersRef.current.delete(remoteUid);
                closePeer(remoteUid);
                setVoiceSyncRetryKey((prev) => prev + 1);
              }, isRetryable ? 900 : 1300);
              voiceSignalRetryTimersRef.current.set(remoteUid, timer);
            }
          }
        );

        peerSignalUnsubsRef.current.set(remoteUid, () => {
          unsubscribeSignal();
        });
      }

      void ensureOfferForRemote(remoteUid);
    });
  }, [closePeer, ensureOfferForRemote, getOrCreatePeerConnection, isMicActive, isWebRtcSupported, roomData?.participants, roomRef, user?.uid, voiceSyncRetryKey]);

  useEffect(() => {
    if (!isMicActive || !isWebRtcSupported) {
      return;
    }
    if (!localAudioStreamRef.current) {
      void ensureLocalAudioStream().catch((error) => {
        console.error('Mic stream refresh error:', error);
      });
    }
  }, [ensureLocalAudioStream, isMicActive, isWebRtcSupported]);

  useEffect(() => () => {
    Array.from(peerConnectionsRef.current.keys()).forEach((remoteUid) => {
      closePeer(remoteUid);
    });
    Array.from(localCandidateFlushTimersRef.current.values()).forEach((timer) => {
      clearTimeout(timer);
    });
    localCandidateFlushTimersRef.current.clear();
    pendingLocalCandidatesRef.current.clear();
    Array.from(voiceSignalRetryTimersRef.current.values()).forEach((timer) => {
      clearTimeout(timer);
    });
    voiceSignalRetryTimersRef.current.clear();
    const stream = localAudioStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      localAudioStreamRef.current = null;
    }
  }, [closePeer]);

  const lockViewportToTop = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    window.scrollTo(0, 0);
    if (typeof document !== 'undefined') {
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    }
  }, []);

  useEffect(() => {
    if (!isComposerFocused || typeof window === 'undefined') {
      return undefined;
    }

    const keepVideoVisible = () => {
      lockViewportToTop();
      if (messagesRef.current) {
        messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
      }
    };

    keepVideoVisible();
    const tick = setInterval(keepVideoVisible, 260);
    window.addEventListener('scroll', keepVideoVisible, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', keepVideoVisible);
      window.visualViewport.addEventListener('scroll', keepVideoVisible);
    }

    return () => {
      clearInterval(tick);
      window.removeEventListener('scroll', keepVideoVisible);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', keepVideoVisible);
        window.visualViewport.removeEventListener('scroll', keepVideoVisible);
      }
    };
  }, [isComposerFocused, lockViewportToTop]);

  const handleUserActivity = useCallback(() => {
    resumeRemoteAudioPlayback();
    void tryResumeVideoPlayback();
    if (isComposerFocused) {
      setShowControls(false);
      if (hideControlsTimerRef.current) {
        clearTimeout(hideControlsTimerRef.current);
      }
      return;
    }
    setShowControls(true);
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
    }
    hideControlsTimerRef.current = setTimeout(() => {
      setShowControls(false);
    }, 3000);
  }, [isComposerFocused, resumeRemoteAudioPlayback, tryResumeVideoPlayback]);

  useEffect(() => {
    handleUserActivity();
    return () => {
      if (hideControlsTimerRef.current) {
        clearTimeout(hideControlsTimerRef.current);
      }
    };
  }, [handleUserActivity]);

  const togglePlay = useCallback(async () => {
    if (!videoRef.current) {
      return;
    }

    try {
      if (videoRef.current.paused) {
        await videoRef.current.play();
      } else {
        videoRef.current.pause();
      }
      await syncPlaybackState({
        force: true,
        actionType: videoRef.current.paused ? 'pause' : 'play',
      });
    } catch (error) {
      console.error('Toggle play error:', error);
    }
  }, [syncPlaybackState]);

  const handleFullscreen = useCallback(() => {
    const container = videoWrapRef.current;
    const video = videoRef.current;
    const target = container || video;
    if (!target) {
      return;
    }

    if (target.requestFullscreen) {
      target.requestFullscreen().catch((error) => {
        console.warn('Fullscreen blocked:', error);
      });
      return;
    }

    if (target.webkitRequestFullscreen) {
      target.webkitRequestFullscreen();
      return;
    }

    if (target.msRequestFullscreen) {
      target.msRequestFullscreen();
      return;
    }

    if (video?.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    }
  }, []);

  const sendMessage = useCallback(
    async (event) => {
      event.preventDefault();
      if (!user || !inputText.trim()) {
        return;
      }

      const nextText = inputText.trim();
      setInputText('');

      try {
        await addDoc(collection(roomRef, MESSAGE_COLLECTION), {
          text: nextText,
          senderId: user.uid,
          senderName: displayName || getSenderName(user.uid),
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        console.error('Send message error:', error);
        setChatError('Не удалось отправить сообщение');
      }
    },
    [displayName, inputText, roomRef, user]
  );

  const addVideoFromInput = useCallback(async () => {
    const added = await applyVideoUrlToRoom(newVideoUrl, {
      addToHistory: true,
      source: 'manual-link',
    });
    if (added) {
      setNewVideoUrl('');
    }
  }, [applyVideoUrlToRoom, newVideoUrl]);

  const handleAddParticipantFriend = useCallback(
    async (participantUid, participantName) => {
      if (!participantUid || participantUid === user?.uid) {
        return;
      }
      setParticipantsError('');
      setAddingFriendUid(participantUid);
      try {
        const result = await onAddFriend(participantUid, participantName);
        if (!result?.ok) {
          setParticipantsError(result?.message || 'Не удалось добавить в друзья');
        }
      } catch (error) {
        console.error('Participant add friend error:', error);
        setParticipantsError('Не удалось добавить в друзья');
      } finally {
        setAddingFriendUid('');
      }
    },
    [onAddFriend, user?.uid]
  );

  const handleToggleMic = useCallback(async () => {
    if (!isWebRtcSupported) {
      setVoiceError('Голос не поддерживается в этом браузере');
      return;
    }

    if (isMicActive) {
      applyMicStateToLocalTracks(false);
      setIsMicActive(false);
      resumeRemoteAudioPlayback();
      return;
    }

    try {
      const stream = await ensureLocalAudioStream();
      stream.getAudioTracks().forEach((track) => {
        track.enabled = true;
      });
      setVoiceError('');
      setIsMicActive(true);

      Array.from(peerConnectionsRef.current.values()).forEach((peerConnection) => {
        attachLocalTrackToPeer(peerConnection);
      });

      const remotes = (Array.isArray(roomData?.participants) ? roomData.participants : [])
        .map((participantUid) => String(participantUid ?? '').trim())
        .filter((participantUid) => participantUid && participantUid !== user?.uid);
      remotes.forEach((remoteUid) => {
        void ensureOfferForRemote(remoteUid);
      });

      resumeRemoteAudioPlayback();
    } catch (error) {
      console.error('Mic start error:', error);
      const reason = String(error?.name ?? error?.message ?? '').toLowerCase();
      if (reason.includes('notallowed') || reason.includes('permission') || reason.includes('denied')) {
        setVoiceError('Нет доступа к микрофону. Разрешите доступ к микрофону в браузере.');
      } else {
        setVoiceError('Не удалось запустить микрофон. Проверьте разрешения и сеть.');
      }
      setIsMicActive(false);
    }
  }, [
    applyMicStateToLocalTracks,
    attachLocalTrackToPeer,
    ensureLocalAudioStream,
    ensureOfferForRemote,
    isMicActive,
    isWebRtcSupported,
    resumeRemoteAudioPlayback,
    roomData?.participants,
    setIsMicActive,
    user?.uid,
  ]);

  const commitScrubPosition = useCallback(
    async (rawValue) => {
      if (!videoRef.current || !user?.uid) {
        return;
      }

      const duration = Number(videoRef.current.duration ?? timelineDuration);
      let nextTime = Number(rawValue ?? 0);
      if (!Number.isFinite(nextTime)) {
        nextTime = 0;
      }
      if (Number.isFinite(duration) && duration > 0) {
        nextTime = Math.min(Math.max(nextTime, 0), duration);
      } else {
        nextTime = Math.max(nextTime, 0);
      }

      videoRef.current.currentTime = nextTime;
      setTimelinePosition(nextTime);
      setScrubPosition(nextTime);
      setIsScrubbing(false);

      await syncPlaybackState({
        force: true,
        explicitTime: nextTime,
        explicitPlaying: !videoRef.current.paused,
        actionType: 'seek-bar',
      });
    },
    [syncPlaybackState, timelineDuration, user?.uid]
  );

  const effectiveDuration = Math.max(
    0,
    timelineDuration,
    Number(roomData.currentTime ?? 0),
    isScrubbing ? scrubPosition : timelinePosition
  );
  const effectivePosition = isScrubbing ? scrubPosition : timelinePosition;

  return (
    <div
      className={`app room-root ${isComposerFocused ? 'keyboard-open' : ''}`}
      onMouseMove={handleUserActivity}
      onClick={handleUserActivity}
      onTouchStart={handleUserActivity}
    >
      <header className={`top-bar ${showControls && !isComposerFocused ? 'visible' : ''}`}>
        <div className="top-left">
          <button type="button" className="icon-btn" onClick={() => void onExit()}>
            ←
          </button>
          <div>
            <div className="status-line">
              <span className="status-brand">Pingvinenok App</span>
              <span className="status-dot" />
            </div>
            <div className="room-code">{room.id}</div>
          </div>
        </div>

        <div className="top-right">
          <button
            type="button"
            className={`people-chip people-btn ${isPeopleOpen ? 'active' : ''}`}
            onClick={(event) => {
              event.stopPropagation();
              setIsPeopleOpen((prev) => !prev);
            }}
          >
            👥 {roomData.participants?.length || 1}
          </button>
          <div className={`voice-chip ${isMicActive ? 'active' : ''}`}>
            🎤 {isMicActive ? `ON ${connectedVoiceCount}` : 'OFF'}
          </div>
          <button type="button" className="icon-btn">⚙</button>
        </div>
      </header>

      <aside
        className={`people-panel ${isPeopleOpen ? 'open' : ''}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="people-title">Участники комнаты</div>
        {participantsError ? <div className="error-box people-error">{participantsError}</div> : null}
        <div className="people-list">
          {participantsList.map((participant) => (
            <div key={participant.uid} className="people-item">
              <div className="people-name-block">
                <div className="people-name">{participant.name}</div>
                <div className="people-meta">{participant.isSelf ? 'Это вы' : participant.uid.slice(0, 10)}</div>
              </div>
              {participant.isSelf ? (
                <span className="people-tag">Вы</span>
              ) : participant.isFriend ? (
                <span className="people-tag">Друг</span>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost people-add-btn"
                  disabled={addingFriendUid === participant.uid}
                  onClick={() => {
                    void handleAddParticipantFriend(participant.uid, participant.name);
                  }}
                >
                  {addingFriendUid === participant.uid ? '...' : 'Добавить'}
                </button>
              )}
            </div>
          ))}
        </div>
      </aside>

      <section ref={videoWrapRef} className="video-wrap">
        <video
          ref={videoRef}
          src={roomData.videoUrl || DEFAULT_VIDEO_URL}
          className="video"
          playsInline
          onLoadedMetadata={() => {
            if (!videoRef.current) {
              return;
            }
            const duration = Number(videoRef.current.duration ?? 0);
            const current = Number(videoRef.current.currentTime ?? 0);
            if (Number.isFinite(duration)) {
              setTimelineDuration(duration);
            }
            setTimelinePosition(current);
            if (!isScrubbing) {
              setScrubPosition(current);
            }
            if (roomData.playing) {
              void tryResumeVideoPlayback(roomData.playing);
            }
          }}
          onTimeUpdate={() => {
            if (!videoRef.current) {
              return;
            }
            const current = Number(videoRef.current.currentTime ?? 0);
            const duration = Number(videoRef.current.duration ?? 0);
            if (Number.isFinite(duration)) {
              setTimelineDuration(duration);
            }
            if (!isScrubbing) {
              setTimelinePosition(current);
              setScrubPosition(current);
            }
            if (isHostRef.current) {
              void syncPlaybackState({ force: false, actionType: 'tick' });
            }
          }}
          onPlay={() => {
            if (isHostRef.current) {
              void syncPlaybackState({ force: true, actionType: 'play' });
            }
          }}
          onPause={() => {
            if (isHostRef.current) {
              void syncPlaybackState({ force: true, actionType: 'pause' });
            }
          }}
          onSeeked={() => {
            if (isHostRef.current) {
              void syncPlaybackState({ force: true, actionType: 'seek' });
            }
          }}
        />

        <div className={`video-overlay ${showControls && !isComposerFocused ? 'visible' : ''}`}>
          <div className="center-controls">
            <button
              type="button"
              className="skip-btn"
              onClick={() => {
                void seekBy(-SEEK_STEP_SECONDS);
              }}
            >
              -10s
            </button>

            <button
              type="button"
              className="play-btn"
              onClick={() => {
                void togglePlay();
              }}
            >
              {roomData.playing ? '⏸' : '▶'}
            </button>

            <button
              type="button"
              className="skip-btn"
              onClick={() => {
                void seekBy(SEEK_STEP_SECONDS);
              }}
            >
              +10s
            </button>
          </div>

          <div className="video-actions">
            <button
              type="button"
              className={`icon-btn ${isHistoryOpen ? 'active' : ''}`}
              onClick={(event) => {
                event.stopPropagation();
                setIsHistoryOpen((prev) => !prev);
              }}
            >
              ＋
            </button>
            <button type="button" className="icon-btn" onClick={handleFullscreen}>⛶</button>
          </div>
        </div>

        {isVideoPlaybackBlocked && roomData.playing ? (
          <button
            type="button"
            className="resume-video-btn"
            onClick={(event) => {
              event.stopPropagation();
              void tryResumeVideoPlayback(true);
            }}
          >
            Нажмите, чтобы продолжить видео
          </button>
        ) : null}

        <div
          className="timeline-wrap"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="range"
            className="timeline-range"
            min={0}
            max={Math.max(effectiveDuration, 0.1)}
            step={0.1}
            value={Math.min(Math.max(effectivePosition, 0), Math.max(effectiveDuration, 0.1))}
            onPointerDown={() => {
              setIsScrubbing(true);
              setScrubPosition(effectivePosition);
            }}
            onPointerUp={() => {
              void commitScrubPosition(scrubPosition);
            }}
            onBlur={() => {
              if (isScrubbing) {
                void commitScrubPosition(scrubPosition);
              }
            }}
            onChange={(event) => {
              const next = Number(event.target.value);
              setIsScrubbing(true);
              setScrubPosition(next);
              setTimelinePosition(next);
            }}
          />
          <div className="timeline-meta">
            <span>{formatClock(effectivePosition)}</span>
            <span>{formatClock(effectiveDuration)}</span>
          </div>
        </div>
      </section>

      <aside
        className={`history-panel ${isHistoryOpen ? 'open' : ''}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="history-header">
          <div>
            <div className="history-title">История комнаты</div>
            <div className="history-subtitle">Поиск и быстрый выбор видео</div>
          </div>
          <button
            type="button"
            className="icon-btn small-icon"
            onClick={() => setIsHistoryOpen(false)}
          >
            ✕
          </button>
        </div>

        {historyError ? <div className="error-box history-box">{historyError}</div> : null}

        <input
          className="input history-search"
          value={historySearch}
          onChange={(event) => setHistorySearch(event.target.value)}
          placeholder="Поиск по ссылке или имени..."
        />

        <div className="history-list">
          {filteredHistory.length === 0 ? (
            <div className="history-empty">История пока пустая</div>
          ) : null}

          {filteredHistory.map((item) => (
            <button
              key={item.id}
              type="button"
              className="history-item"
              onClick={() => {
                void applyVideoUrlToRoom(item.videoUrl, {
                  addToHistory: false,
                  source: 'history-select',
                });
              }}
            >
              <span className="history-item-url">{item.videoUrl}</span>
              <span className="history-item-meta">
                {item.addedByName || 'Пользователь'} · {formatTimestamp(item.createdAt ?? item.createdAtMs)}
              </span>
            </button>
          ))}
        </div>

        <div className="history-controls">
          <input
            className="input history-url"
            value={newVideoUrl}
            onChange={(event) => setNewVideoUrl(event.target.value)}
            placeholder="Вставьте ссылку на видео (https://...)"
          />
          <button type="button" className="btn btn-primary small-btn" onClick={() => void addVideoFromInput()}>
            Добавить видео
          </button>
        </div>
      </aside>

      <section
        className="chat-wrap"
        onMouseMove={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {chatError ? <div className="error-box chat-error">{chatError}</div> : null}
        {voiceError ? <div className="error-box chat-error">{voiceError}</div> : null}

        <div className="messages" ref={messagesRef}>
          {messages.length === 0 ? (
            <div className="empty-chat">Чат пуст</div>
          ) : null}

          {messages.map((message) => {
            const isMine = message.senderId === user?.uid;
            return (
              <div key={message.id} className={`message-row ${isMine ? 'mine' : ''}`}>
                <div className="message-author">{message.senderName || 'Пользователь'}</div>
                <div className={`message-bubble ${isMine ? 'mine' : ''}`}>{message.text}</div>
              </div>
            );
          })}
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={sendMessage}>
            <button
              type="button"
              className={`mic-btn ${isMicActive ? 'active' : ''}`}
              onClick={() => {
                void handleToggleMic();
              }}
            >
              🎤
            </button>

            <input
              value={inputText}
              onChange={(event) => setInputText(event.target.value)}
              onFocus={() => {
                setIsComposerFocused(true);
                lockViewportToTop();
              }}
              onBlur={() => {
                setIsComposerFocused(false);
                setTimeout(() => {
                  lockViewportToTop();
                }, 0);
              }}
              placeholder="Ваше сообщение..."
              className="composer-input"
            />
            <button type="submit" className="send-btn">➤</button>
          </form>
        </div>
      </section>
    </div>
  );
}

const WEB_CSS = `
* { box-sizing: border-box; }
html, body, #root {
  width: 100%;
  height: 100%;
  margin: 0;
  overflow: hidden;
  overscroll-behavior: none;
}

.app {
  width: 100%;
  min-height: 100vh;
  background: #050505;
  color: #ffffff;
  font-family: Inter, Segoe UI, Arial, sans-serif;
}

.auth-root {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 16px 16px 24px;
  overflow-x: hidden;
  overflow-y: auto;
}

.bg-orb {
  position: absolute;
  width: 42vw;
  height: 42vw;
  border-radius: 999px;
  filter: blur(110px);
  pointer-events: none;
}

.orb-left {
  top: -12vw;
  left: -10vw;
  background: rgba(132, 60, 255, 0.2);
}

.orb-right {
  bottom: -12vw;
  right: -10vw;
  background: rgba(75, 90, 255, 0.18);
}

.auth-wrap {
  width: 100%;
  max-width: 560px;
  position: relative;
  z-index: 1;
}

.auth-layout {
  width: 100%;
  max-width: 1180px;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 14px;
  position: relative;
  z-index: 1;
}

.auth-header {
  text-align: center;
  margin-bottom: 14px;
}

.brand {
  margin: 0;
  font-size: clamp(30px, 4.2vw, 46px);
  line-height: 1;
  letter-spacing: -0.03em;
}

.brand-sub {
  margin: 7px 0 0;
  color: rgba(255, 255, 255, 0.68);
  font-size: 13px;
}

.panel {
  border-radius: 30px;
  padding: 18px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  backdrop-filter: blur(20px);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
}

.auth-after-login {
  margin-top: 14px;
}

.auth-hint {
  margin-top: 12px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.62);
}

.label {
  display: block;
  margin: 0 0 8px;
  color: rgba(255, 255, 255, 0.66);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.input {
  width: 100%;
  height: 52px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.15);
  background: rgba(0, 0, 0, 0.32);
  color: white;
  padding: 0 14px;
  outline: none;
  font-size: 15px;
}

.input:focus {
  border-color: rgba(146, 96, 255, 0.8);
  box-shadow: 0 0 0 3px rgba(146, 96, 255, 0.2);
}

.input-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  text-align: center;
}

.row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.btn {
  border: 0;
  border-radius: 16px;
  font-weight: 700;
  cursor: pointer;
  transition: transform 0.15s ease, opacity 0.15s ease, background 0.15s ease;
}

.btn:active { transform: scale(0.98); }

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn-primary {
  width: 100%;
  margin-top: 14px;
  height: 52px;
  color: white;
  background: linear-gradient(135deg, #6a3bff 0%, #4f46e5 100%);
}

.btn-ghost {
  min-width: 110px;
  height: 52px;
  color: white;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
}

.divider {
  margin: 14px 0;
  text-align: center;
  color: rgba(255, 255, 255, 0.42);
  text-transform: uppercase;
  letter-spacing: 0.2em;
  font-size: 11px;
}

.friends-wrap {
  width: min(380px, 100%);
  display: block;
}

.friends-panel {
  width: 100%;
}

.friends-title {
  font-size: 15px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-weight: 800;
  margin-bottom: 10px;
}

.friends-empty {
  color: rgba(255, 255, 255, 0.62);
  font-size: 13px;
  line-height: 1.45;
}

.friend-card {
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  padding: 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
}

.friend-main {
  min-width: 0;
}

.friend-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.friend-name {
  font-weight: 700;
  font-size: 14px;
}

.friend-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.7);
  border: 1px solid rgba(255, 255, 255, 0.25);
}

.friend-dot.online {
  background: #22c55e;
  border-color: rgba(34, 197, 94, 0.75);
  box-shadow: 0 0 0 4px rgba(34, 197, 94, 0.14);
}

.friend-status {
  margin-top: 4px;
  color: rgba(255, 255, 255, 0.55);
  font-size: 12px;
}

.friend-status.watching {
  color: #7dd3fc;
}

.friend-join {
  min-width: 142px;
  height: 40px;
  border-radius: 12px;
}

.error-box {
  margin-bottom: 12px;
  border: 1px solid rgba(255, 111, 145, 0.5);
  border-radius: 14px;
  background: rgba(172, 44, 72, 0.25);
  color: #ffd5df;
  padding: 10px 12px;
  font-size: 13px;
}

.room-root {
  position: fixed;
  inset: 0;
  height: 100vh;
  height: 100svh;
  height: 100lvh;
  min-height: 100vh;
  min-height: 100svh;
  min-height: 100lvh;
  display: flex;
  flex-direction: column;
  background: #050505;
  overflow: hidden;
}

.room-root.keyboard-open .top-bar,
.room-root.keyboard-open .video-overlay {
  opacity: 0;
  pointer-events: none;
}

.room-root.keyboard-open .history-panel,
.room-root.keyboard-open .people-panel {
  display: none;
}

.top-bar {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  z-index: 50;
  height: 78px;
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  opacity: 0;
  transition: opacity 0.35s ease;
}

.top-bar.visible {
  opacity: 1;
}

.top-left, .top-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.status-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-brand {
  color: #a98bff;
  font-weight: 800;
  letter-spacing: 0.08em;
  font-size: 11px;
  text-transform: uppercase;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #22c55e;
}

.room-code {
  margin-top: 2px;
  font-weight: 700;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: 0.08em;
}

.people-chip {
  border-radius: 14px;
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  font-weight: 700;
  font-size: 13px;
}

.people-btn {
  color: white;
  cursor: pointer;
}

.people-btn.active {
  border-color: rgba(125, 211, 252, 0.7);
  background: rgba(125, 211, 252, 0.18);
}

.voice-chip {
  border-radius: 14px;
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  font-size: 12px;
  font-weight: 700;
  color: rgba(255, 255, 255, 0.85);
}

.voice-chip.active {
  border-color: rgba(34, 197, 94, 0.65);
  background: rgba(34, 197, 94, 0.2);
}

.icon-btn {
  width: 44px;
  height: 44px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
  font-size: 18px;
  cursor: pointer;
}

.icon-btn.active {
  background: rgba(124, 58, 237, 0.45);
  border-color: rgba(124, 58, 237, 0.85);
}

.small-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  font-size: 14px;
}

.video-wrap {
  position: relative;
  width: 100%;
  height: min(56.25vw, 48vh);
  min-height: 220px;
  max-height: 50vh;
  flex: 0 0 auto;
  background: black;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}

.video-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.3s ease;
  pointer-events: none;
}

.video-overlay.visible {
  opacity: 1;
  pointer-events: auto;
}

.resume-video-btn {
  position: absolute;
  left: 50%;
  bottom: 54px;
  transform: translateX(-50%);
  z-index: 7;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(7, 9, 18, 0.88);
  color: #fff;
  padding: 10px 16px;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.people-panel {
  position: absolute;
  top: 88px;
  right: 12px;
  z-index: 53;
  width: min(360px, calc(100% - 24px));
  max-height: min(58vh, 420px);
  border-radius: 18px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(8, 12, 22, 0.98);
  box-shadow: 0 18px 36px rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(18px);
  padding: 12px;
  display: none;
  flex-direction: column;
  gap: 10px;
}

.people-panel.open {
  display: flex;
}

.people-title {
  font-size: 13px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-weight: 800;
}

.people-error {
  margin-bottom: 0;
}

.people-list {
  max-height: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.people-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  padding: 9px;
}

.people-name-block {
  min-width: 0;
}

.people-name {
  font-size: 13px;
  font-weight: 700;
}

.people-meta {
  margin-top: 3px;
  color: rgba(255, 255, 255, 0.55);
  font-size: 11px;
}

.people-tag {
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.08);
  padding: 4px 10px;
  font-size: 11px;
}

.people-add-btn {
  min-width: 110px;
  height: 34px;
  border-radius: 10px;
}

.center-controls {
  display: flex;
  align-items: center;
  gap: 12px;
}

.skip-btn {
  min-width: 72px;
  height: 42px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  color: #ffffff;
  background: rgba(255, 255, 255, 0.15);
  font-weight: 700;
  cursor: pointer;
}

.play-btn {
  width: 84px;
  height: 84px;
  border-radius: 999px;
  border: 0;
  background: #7c3aed;
  color: white;
  font-size: 34px;
  cursor: pointer;
}

.play-btn.disabled {
  opacity: 0.45;
  cursor: default;
}

.timeline-wrap {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 12px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  gap: 4px;
  pointer-events: auto;
}

.timeline-range {
  width: 100%;
  margin: 0;
  accent-color: #7c3aed;
}

.timeline-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.88);
}

.video-actions {
  position: absolute;
  right: 16px;
  bottom: 58px;
  display: flex;
  gap: 8px;
}

.history-panel {
  position: absolute;
  top: 88px;
  right: 12px;
  z-index: 52;
  width: min(430px, calc(100% - 24px));
  max-height: min(72vh, 620px);
  border-radius: 20px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(8, 12, 22, 0.98);
  box-shadow: 0 18px 36px rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(18px);
  padding: 12px;
  display: none;
  flex-direction: column;
  gap: 10px;
}

.history-panel.open {
  display: flex;
}

.history-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.history-title {
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.history-subtitle {
  margin-top: 4px;
  color: rgba(255, 255, 255, 0.62);
  font-size: 12px;
}

.history-box {
  margin-bottom: 0;
}

.history-search,
.history-url {
  height: 44px;
  border-radius: 12px;
  font-size: 14px;
}

.history-list {
  min-height: 120px;
  max-height: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
}

.history-empty {
  border-radius: 14px;
  border: 1px dashed rgba(255, 255, 255, 0.2);
  color: rgba(255, 255, 255, 0.55);
  padding: 14px;
  text-align: center;
}

.history-item {
  width: 100%;
  text-align: left;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #ffffff;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
}

.history-item:hover {
  border-color: rgba(147, 106, 255, 0.6);
  background: rgba(147, 106, 255, 0.12);
}

.history-item-url {
  font-size: 13px;
  line-height: 1.32;
  word-break: break-all;
}

.history-item-meta {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.6);
}

.history-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.small-btn {
  margin-top: 0;
  height: 44px;
  border-radius: 12px;
  font-size: 14px;
}

.chat-wrap {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
  overscroll-behavior: contain;
  background: #080808;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  margin-top: -6px;
  padding-top: 8px;
}

.chat-error {
  margin: 12px 14px 0;
}

.messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 14px 10px;
}

.empty-chat {
  min-height: 180px;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.4;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.1em;
}

.message-row {
  display: flex;
  flex-direction: column;
  margin-bottom: 14px;
  align-items: flex-start;
}

.message-row.mine {
  align-items: flex-end;
}

.message-author {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgba(255, 255, 255, 0.45);
  margin: 0 10px 4px;
}

.message-bubble {
  max-width: min(86%, 560px);
  border-radius: 18px;
  border-top-left-radius: 4px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  padding: 10px 12px;
  line-height: 1.4;
}

.message-bubble.mine {
  border-top-left-radius: 18px;
  border-top-right-radius: 4px;
  background: #7c3aed;
  border-color: transparent;
}

.composer-wrap {
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  padding: 10px 12px calc(16px + env(safe-area-inset-bottom, 0px));
  position: relative;
  background: rgba(8, 8, 8, 0.98);
  backdrop-filter: blur(8px);
  z-index: 6;
}

.composer {
  display: flex;
  align-items: center;
  gap: 10px;
}

.composer-input {
  flex: 1;
  height: 50px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: white;
  padding: 0 18px;
  outline: none;
}

.send-btn {
  width: 44px;
  height: 44px;
  border-radius: 999px;
  border: 0;
  background: #7c3aed;
  color: #fff;
  font-size: 18px;
  cursor: pointer;
}

.mic-btn {
  width: 52px;
  height: 52px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #fff;
  font-size: 22px;
  cursor: pointer;
}

.mic-btn.active {
  background: #ef4444;
  border-color: #ef4444;
}

@media (max-width: 700px) {
  .auth-root {
    padding: 10px 10px 16px;
  }

  .auth-layout {
    flex-direction: column;
    gap: 8px;
    max-width: 560px;
  }

  .friends-wrap {
    width: 100%;
    display: block;
  }

  .friend-card {
    flex-direction: column;
    align-items: flex-start;
  }

  .friend-join {
    width: 100%;
  }

  .panel {
    border-radius: 22px;
    padding: 14px;
  }

  .top-bar {
    padding: 10px 12px;
  }

  .top-right {
    gap: 8px;
  }

  .people-chip,
  .voice-chip {
    padding: 8px 10px;
    font-size: 11px;
  }

  .video-wrap {
    height: min(56.25vw, 39vh);
    min-height: 180px;
    max-height: 41vh;
  }

  .history-panel {
    top: 72px;
    right: 8px;
    left: 8px;
    width: auto;
    max-height: 62vh;
  }

  .people-panel {
    top: 72px;
    right: 8px;
    left: 8px;
    width: auto;
    max-height: 56vh;
  }

  .center-controls {
    gap: 8px;
  }

  .timeline-wrap {
    left: 10px;
    right: 10px;
    bottom: 10px;
  }

  .timeline-meta {
    font-size: 11px;
  }

  .skip-btn {
    min-width: 62px;
    height: 38px;
    font-size: 13px;
  }

  .play-btn {
    width: 72px;
    height: 72px;
  }

  .video-actions {
    right: 10px;
    bottom: 50px;
  }

  .composer-wrap {
    padding-bottom: calc(68px + env(safe-area-inset-bottom, 0px));
  }

  .composer {
    gap: 8px;
  }

  .composer-input {
    height: 46px;
  }

  .send-btn {
    width: 42px;
    height: 42px;
  }

  .mic-btn {
    width: 46px;
    height: 46px;
    font-size: 20px;
  }

  .messages {
    padding-bottom: 22px;
  }

  .auth-hint {
    margin-top: 8px;
    font-size: 12px;
  }

  .friend-name {
    font-size: 13px;
  }

  .friend-status {
    font-size: 11px;
  }

  .friends-panel {
    max-height: 36vh;
    overflow-y: auto;
  }

  .brand {
    font-size: 28px;
  }

  .brand-sub {
    font-size: 12px;
  }

  .label {
    font-size: 11px;
    margin-bottom: 6px;
  }

  .input {
    height: 46px;
    font-size: 14px;
  }

  .btn-primary,
  .btn-ghost {
    height: 46px;
  }

  .divider {
    margin: 10px 0;
    font-size: 10px;
  }

  .room-root {
    height: 100vh;
    height: 100svh;
    height: 100lvh;
    min-height: 100vh;
    min-height: 100svh;
    min-height: 100lvh;
  }

  .chat-wrap {
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
}
`;
