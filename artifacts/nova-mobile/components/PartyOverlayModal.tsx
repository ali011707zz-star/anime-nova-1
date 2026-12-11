import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  I18nManager,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TvPressable as Pressable } from "@/utils/tv";
import { useColors } from "@/hooks/useColors";
import { useApp } from "@/context/AppContext";
import { getBaseUrl } from "@/utils/api";
import { secureFetch } from "@/utils/secureApi";
import {
  ActivePartySession,
  cleanPartyDigits,
  formatPartyCode,
  getActivePartySession,
  isSamePartyMedia,
  leaveActivePartyRoom,
  PartyMember,
  PartyMessage,
  PartyNavParams,
  PartyRoom,
  PartyRoomState,
  setActivePartySession,
  useActivePartySession,
} from "@/utils/partySessionStore";

export type {
  ActivePartySession,
  PartyMember,
  PartyMessage,
  PartyNavParams,
  PartyRoom,
  PartyRoomState,
};

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const QUICK_REACTIONS = ["🔥", "😂", "😱", "❤️", "👏", "🤯"];

export interface PartyFloatingToast {
  id: string;
  text: string;
  sender?: string;
  system?: boolean;
}

export function usePartyRoom({
  mode,
  mediaId,
  title,
  cover,
  navParams,
  getCurrentState,
  onRemoteState,
  onNavigateToRoom,
}: {
  mode: "anime" | "manga";
  mediaId: string;
  title: string;
  cover?: string;
  navParams?: PartyNavParams;
  getCurrentState: () => Partial<PartyRoomState>;
  onRemoteState?: (state: PartyRoomState, room: PartyRoom) => void;
  onNavigateToRoom?: (room: PartyRoom) => void;
}) {
  const { currentUser } = useApp();
  const globalSession = useActivePartySession();

  // Only treat the global session as active for THIS player/reader if mode matches
  const session = globalSession && globalSession.room.mode === mode ? globalSession : null;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [floatingToast, setFloatingToast] = useState<PartyFloatingToast | null>(null);

  const sessionRef = useRef<ActivePartySession | null>(session);
  sessionRef.current = session;
  const onRemoteRef = useRef(onRemoteState);
  onRemoteRef.current = onRemoteState;
  const onNavigateRef = useRef(onNavigateToRoom);
  onNavigateRef.current = onNavigateToRoom;
  const getStateRef = useRef(getCurrentState);
  getStateRef.current = getCurrentState;
  const navParamsRef = useRef(navParams);
  navParamsRef.current = navParams;
  const lastRemoteUpdatedAtRef = useRef(0);
  const lastToastMsgIdRef = useRef<string>("");
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const memberName = currentUser?.displayName || currentUser?.username || "مشاهد";

  const triggerToast = useCallback((msg: PartyMessage) => {
    if (!msg?.id || msg.id === lastToastMsgIdRef.current) return;
    lastToastMsgIdRef.current = msg.id;
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setFloatingToast({
      id: msg.id,
      text: msg.text,
      sender: msg.system ? undefined : msg.name,
      system: Boolean(msg.system),
    });
    toastTimerRef.current = setTimeout(() => {
      setFloatingToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const createRoom = useCallback(async () => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      const base = getBaseUrl();
      const snap = getStateRef.current();
      const res = await secureFetch(`${base}/api/party/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          mediaId: String(mediaId || "unknown"),
          title,
          cover: cover || navParamsRef.current?.cover || "",
          navParams: navParamsRef.current || {},
          memberName,
          ...snap,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.code || !data?.room) {
        setError(data?.error || "تعذر إنشاء الغرفة حالياً");
        return null;
      }
      const next: ActivePartySession = {
        code: data.code,
        memberId: data.memberId,
        isHost: data.room.hostId === data.memberId,
        room: data.room,
      };
      const msgs = Array.isArray(data.room.messages) ? data.room.messages : [];
      if (msgs.length) lastToastMsgIdRef.current = msgs[msgs.length - 1].id;
      setActivePartySession(next);
      return next;
    } catch {
      setError("تعذر الاتصال بالخادم");
      return null;
    } finally {
      setBusy(false);
    }
  }, [busy, mode, mediaId, title, cover, memberName]);

  const joinRoom = useCallback(
    async (rawCode: string) => {
      const code = cleanPartyDigits(rawCode);
      if (code.length < 6) {
        setError("أدخل كود الغرفة المكون من 6 أرقام");
        return null;
      }
      if (busy) return null;
      setBusy(true);
      setError(null);
      try {
        const base = getBaseUrl();
        const res = await secureFetch(`${base}/api/party/${encodeURIComponent(code)}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberName }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.room) {
          setError(data?.error || "كود الغرفة غير صحيح أو انتهت الغرفة");
          return null;
        }
        const next: ActivePartySession = {
          code: data.code,
          memberId: data.memberId,
          isHost: data.room.hostId === data.memberId,
          room: data.room,
        };
        const msgs = Array.isArray(data.room.messages) ? data.room.messages : [];
        if (msgs.length) lastToastMsgIdRef.current = msgs[msgs.length - 1].id;
        setActivePartySession(next);

        const joinedRoom: PartyRoom = data.room;
        if (!isSamePartyMedia(joinedRoom, mode, mediaId)) {
          onNavigateRef.current?.(joinedRoom);
        } else if (joinedRoom.state) {
          lastRemoteUpdatedAtRef.current = joinedRoom.state.updatedAt || Date.now();
          onRemoteRef.current?.(joinedRoom.state, joinedRoom);
        }
        return next;
      } catch {
        setError("تعذر الاتصال بالخادم");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, memberName, mode, mediaId]
  );

  const pushHostSync = useCallback(async (patch?: Partial<PartyRoomState>) => {
    const cur = sessionRef.current;
    if (!cur || !cur.isHost) return;
    try {
      const base = getBaseUrl();
      const payload = {
        memberId: cur.memberId,
        ...getStateRef.current(),
        ...(patch || {}),
        navParams: navParamsRef.current || undefined,
      };
      await secureFetch(`${base}/api/party/${encodeURIComponent(cur.code)}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      /* non-fatal */
    }
  }, []);

  const pullGuestSyncNow = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur) return;
    if (cur.isHost) {
      await pushHostSync();
      return;
    }
    try {
      const base = getBaseUrl();
      const url = `${base}/api/party/${encodeURIComponent(cur.code)}/state?memberId=${encodeURIComponent(cur.memberId)}&since=0`;
      const res = await secureFetch(url);
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.room) return;
      const nextRoom: PartyRoom = data.room;
      const isHost = nextRoom.hostId === cur.memberId;
      setActivePartySession({ code: cur.code, memberId: cur.memberId, isHost, room: nextRoom });
      if (!isHost && nextRoom.state) {
        lastRemoteUpdatedAtRef.current = nextRoom.state.updatedAt || Date.now();
        onRemoteRef.current?.(nextRoom.state, nextRoom);
      }
    } catch {
      /* ignore */
    }
  }, [pushHostSync]);

  const sendChat = useCallback(async (text: string) => {
    const cur = sessionRef.current;
    const clean = text.trim();
    if (!cur || !clean) return false;
    try {
      const base = getBaseUrl();
      const res = await secureFetch(`${base}/api/party/${encodeURIComponent(cur.code)}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: cur.memberId, text: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || "تعذر إرسال الرسالة");
        return false;
      }
      if (data?.message) {
        lastToastMsgIdRef.current = data.message.id;
        setActivePartySession((prev) =>
          prev && prev.code === cur.code
            ? {
                ...prev,
                room: {
                  ...prev.room,
                  version: data.version || prev.room.version + 1,
                  messages: [...prev.room.messages, data.message].slice(-50),
                },
              }
            : prev
        );
      }
      setError(null);
      return true;
    } catch {
      setError("تعذر إرسال الرسالة");
      return false;
    }
  }, []);

  const leaveRoom = useCallback(async () => {
    setError(null);
    setFloatingToast(null);
    await leaveActivePartyRoom();
  }, []);

  // On mount with an existing active session (e.g., joined from Home or switched episode):
  // - If host: immediately push current episode/chapter state so guests follow!
  // - If guest: immediately apply latest room state (timestamp/play/episode) after player mounts!
  useEffect(() => {
    const cur = getActivePartySession();
    if (!cur || cur.room.mode !== mode) return;
    const msgs = Array.isArray(cur.room.messages) ? cur.room.messages : [];
    if (msgs.length && !lastToastMsgIdRef.current) {
      lastToastMsgIdRef.current = msgs[msgs.length - 1].id;
    }
    const t = setTimeout(() => {
      const latest = sessionRef.current;
      if (!latest) return;
      if (latest.isHost) {
        void pushHostSync();
      } else if (latest.room.state) {
        lastRemoteUpdatedAtRef.current = latest.room.state.updatedAt || Date.now();
        onRemoteRef.current?.(latest.room.state, latest.room);
      }
    }, 900);
    return () => clearTimeout(t);
  }, [session?.code, mode, mediaId, pushHostSync]);

  // Poll server state while session is active
  useEffect(() => {
    if (!session) return;
    let alive = true;
    const poll = async () => {
      const cur = sessionRef.current;
      if (!cur || !alive) return;
      try {
        const base = getBaseUrl();
        const url = `${base}/api/party/${encodeURIComponent(cur.code)}/state?memberId=${encodeURIComponent(cur.memberId)}&since=${cur.room.version}`;
        const res = await secureFetch(url);
        if (!alive) return;
        if (res.status === 404) {
          setActivePartySession(null);
          setError("انتهت الغرفة");
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (data?.unchanged || !data?.room) return;
        const nextRoom: PartyRoom = data.room;
        const isHost = nextRoom.hostId === cur.memberId;

        const nextMsgs = Array.isArray(nextRoom.messages) ? nextRoom.messages : [];
        const newestMsg = nextMsgs[nextMsgs.length - 1];
        if (newestMsg && newestMsg.id !== lastToastMsgIdRef.current && newestMsg.memberId !== cur.memberId) {
          triggerToast(newestMsg);
        }

        setActivePartySession({ code: cur.code, memberId: cur.memberId, isHost, room: nextRoom });
        if (!isHost && nextRoom.state && nextRoom.state.updatedAt > lastRemoteUpdatedAtRef.current) {
          lastRemoteUpdatedAtRef.current = nextRoom.state.updatedAt;
          const elapsedSec = nextRoom.state.playing
            ? Math.min(10, Math.max(0, (Date.now() - nextRoom.state.updatedAt) / 1000))
            : 0;
          onRemoteRef.current?.(
            { ...nextRoom.state, positionSec: nextRoom.state.positionSec + elapsedSec },
            nextRoom
          );
        }
      } catch {
        /* ignore */
      }
    };

    const pollTimer = setInterval(poll, 1500);
    const hostSyncTimer = setInterval(() => {
      if (sessionRef.current?.isHost) {
        void pushHostSync();
      }
    }, 2000);

    return () => {
      alive = false;
      clearInterval(pollTimer);
      clearInterval(hostSyncTimer);
    };
  }, [session?.code, pushHostSync, triggerToast]);

  return {
    session,
    busy,
    error,
    setError,
    floatingToast,
    createRoom,
    joinRoom,
    pushHostSync,
    pullGuestSyncNow,
    sendChat,
    leaveRoom,
  };
}

export function PartyOverlayModal({
  visible,
  mode,
  title,
  session,
  busy,
  error,
  onClose,
  onCreate,
  onJoin,
  onSendChat,
  onSyncNow,
  onLeave,
}: {
  visible: boolean;
  mode: "anime" | "manga";
  title: string;
  session: ActivePartySession | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onCreate: () => Promise<any>;
  onJoin: (code: string) => Promise<any>;
  onSendChat: (text: string) => Promise<boolean>;
  onSyncNow?: () => void;
  onLeave: () => Promise<void>;
}) {
  const colors = useColors();
  const { width, height } = useWindowDimensions();
  const isCompactLandscape = width > height && height < 540;
  const [joinDigits, setJoinDigits] = useState("");
  const [chatText, setChatText] = useState("");
  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (visible && session?.room.messages.length) {
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    }
  }, [visible, session?.room.messages.length]);

  if (!visible) return null;

  const formattedCode = session ? formatPartyCode(session.code) : "";

  const handleShareCode = () => {
    if (!session) return;
    const kind = mode === "manga" ? "قراءة مشتركة" : "مشاهدة مشتركة";
    const epPart =
      mode === "manga"
        ? session.room.state?.chapterLabel
          ? `\nالفصل: ${session.room.state.chapterLabel}`
          : ""
        : session.room.state?.episodeNumber
          ? `\nالحلقة: ${session.room.state.episodeNumber}`
          : "";
    void Share.share({
      message: `انضم معي في غرفة ${kind} على Anime NOVA!\nالعمل: ${session.room.title || title}${epPart}\nكود الغرفة: ${formattedCode}`,
    }).catch(() => {});
  };

  const handleSend = async () => {
    if (!chatText.trim()) return;
    const ok = await onSendChat(chatText);
    if (ok) setChatText("");
  };

  const userMessagesCount = session ? session.room.messages.filter((m) => !m.system).length : 0;

  const chatColumn = session ? (
    <View style={[s.chatCol, isCompactLandscape && { flex: 1, height: "100%" }]}>
      <ScrollView
        ref={scrollRef}
        style={[
          s.chatBox,
          { backgroundColor: colors.card, borderColor: colors.border },
          isCompactLandscape ? { flex: 1, height: undefined, minHeight: 110 } : { height: 185 },
        ]}
        contentContainerStyle={{ padding: 9, gap: 6 }}
      >
        {session.room.messages.map((msg) =>
          msg.system ? (
            <Text key={msg.id} style={[s.sysMsg, { color: colors.textMuted }]}>
              • {msg.text}
            </Text>
          ) : (
            <View
              key={msg.id}
              style={[
                s.msgBubble,
                {
                  alignSelf: msg.memberId === session.memberId ? "flex-end" : "flex-start",
                  backgroundColor:
                    msg.memberId === session.memberId ? colors.accentSurface : colors.surfaceElevated,
                  borderColor:
                    msg.memberId === session.memberId ? colors.accentBorder : colors.border,
                },
              ]}
            >
              <Text style={[s.msgName, { color: colors.accent }]}>{msg.name}</Text>
              <Text style={[s.msgText, { color: colors.textPrimary }]}>{msg.text}</Text>
            </View>
          )
        )}
        {userMessagesCount === 0 ? (
          <Text style={[s.emptyChatHint, { color: colors.textMuted }]}>
            أرسل رسالة أو اختر تفاعلاً سريعاً لبدء الدردشة...
          </Text>
        ) : null}
      </ScrollView>

      <View style={[s.reactRow, { flexDirection: ROW_RTL }]}>
        {QUICK_REACTIONS.map((emoji) => (
          <Pressable
            key={emoji}
            onPress={() => void onSendChat(emoji)}
            style={[s.reactChip, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <Text style={s.reactEmoji}>{emoji}</Text>
          </Pressable>
        ))}
      </View>

      <View style={[s.chatInputRow, { flexDirection: ROW_RTL }]}>
        <TextInput
          value={chatText}
          onChangeText={setChatText}
          placeholder="اكتب رسالة للغرفة..."
          placeholderTextColor={colors.textMuted}
          maxLength={220}
          onSubmitEditing={() => void handleSend()}
          style={[
            s.chatInput,
            { backgroundColor: colors.card, borderColor: colors.border, color: colors.textPrimary },
          ]}
        />
        <Pressable
          onPress={() => void handleSend()}
          disabled={!chatText.trim()}
          style={[
            s.sendBtn,
            { backgroundColor: chatText.trim() ? colors.accent : colors.surfaceElevated },
          ]}
        >
          <Ionicons
            name="send"
            size={15}
            color={chatText.trim() ? colors.buttonText : colors.textMuted}
          />
        </Pressable>
      </View>
    </View>
  ) : null;

  const infoColumn = session ? (
    <View style={isCompactLandscape ? s.landscapeSideCol : { gap: 8 }}>
      <View
        style={[
          s.roomBar,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            flexDirection: isCompactLandscape ? "column" : ROW_RTL,
          },
        ]}
      >
        <View style={isCompactLandscape ? { width: "100%" } : { flex: 1 }}>
          <Text style={[s.codeLabel, { color: colors.textMuted }]}>
            كود الغرفة (أعطه لصديقك من الرئيسية)
          </Text>
          <Text selectable style={[s.codeVal, { color: colors.accent }]}>
            {formattedCode}
          </Text>
          {mode === "anime" && session.room.state?.episodeNumber ? (
            <Text style={[s.epSyncNote, { color: colors.textMuted }]}>
              الحلقة الحالية: {session.room.state.episodeNumber}
            </Text>
          ) : null}
        </View>
        <View
          style={{
            flexDirection: ROW_RTL,
            gap: 6,
            flexWrap: "wrap",
            width: isCompactLandscape ? "100%" : undefined,
          }}
        >
          <Pressable
            onPress={handleShareCode}
            style={[s.barBtn, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}
          >
            <Ionicons name="share-social-outline" size={14} color={colors.accent} />
            <Text style={[s.barBtnText, { color: colors.accent }]}>مشاركة</Text>
          </Pressable>
          {onSyncNow ? (
            <Pressable
              onPress={onSyncNow}
              style={[s.barBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
            >
              <Ionicons name="sync-outline" size={14} color={colors.textPrimary} />
              <Text style={[s.barBtnText, { color: colors.textPrimary }]}>
                {session.isHost ? "بث الوقت" : "مزامنة الآن"}
              </Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => void onLeave()} style={s.leaveBtn}>
            <Ionicons name="exit-outline" size={14} color="#F87171" />
          </Pressable>
        </View>
      </View>
      <ScrollView
        horizontal={!isCompactLandscape}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[s.membersRow, isCompactLandscape && { flexWrap: "wrap" }]}
      >
        {session.room.members.map((m) => (
          <View
            key={m.id}
            style={[
              s.memberChip,
              {
                backgroundColor: m.isHost ? colors.accentSurface : colors.card,
                borderColor: m.isHost ? colors.accentBorder : colors.border,
              },
            ]}
          >
            <Ionicons
              name={m.isHost ? "star" : "person"}
              size={10}
              color={m.isHost ? colors.accent : colors.textMuted}
            />
            <Text style={[s.memberText, { color: colors.textPrimary }]}>
              {m.name} {m.isHost ? "(المضيف)" : ""}
            </Text>
          </View>
        ))}
      </ScrollView>
    </View>
  ) : null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView testID="nova-tv-modal-root" nativeID="nova-tv-modal-root" behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[
          s.backdrop,
          isCompactLandscape && {
            justifyContent: "center",
            alignItems: "center",
            paddingHorizontal: 14,
            paddingVertical: 10,
          },
        ]}
      >
        <Pressable focusable={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            s.sheet,
            { backgroundColor: colors.surface, borderColor: colors.border },
            isCompactLandscape && s.sheetLandscape,
          ]}
        >
          {/* Header */}
          <View style={[s.header, { flexDirection: ROW_RTL }]}>
            <View style={{ flex: 1 }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>
                {mode === "manga" ? "غرفة القراءة المشتركة" : "غرفة المشاهدة المشتركة"}
              </Text>
              {!isCompactLandscape ? (
                <Text style={[s.sub, { color: colors.textMuted }]} numberOfLines={1}>
                  {session?.room.title || title}
                </Text>
              ) : null}
            </View>
            <Pressable onPress={onClose} style={[s.closeBtn, { backgroundColor: colors.surfaceElevated }]}>
              <Ionicons name="close" size={17} color={colors.textPrimary} />
            </Pressable>
          </View>

          {error ? (
            <View style={s.errBox}>
              <Ionicons name="alert-circle" size={14} color="#F87171" />
              <Text style={s.errText}>{error}</Text>
            </View>
          ) : null}

          {!session ? (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.lobby}>
              <Pressable
                onPress={() => void onCreate()}
                disabled={busy}
                style={[s.primaryBtn, { backgroundColor: colors.accent }]}
              >
                {busy ? (
                  <ActivityIndicator size="small" color={colors.buttonText} />
                ) : (
                  <>
                    <Ionicons name="people" size={17} color={colors.buttonText} />
                    <Text style={[s.primaryBtnText, { color: colors.buttonText }]}>
                      إنشاء غرفة جديدة (كود من 6 أرقام)
                    </Text>
                  </>
                )}
              </Pressable>

              <View style={s.dividerRow}>
                <View style={[s.divLine, { backgroundColor: colors.border }]} />
                <Text style={[s.divText, { color: colors.textMuted }]}>أو الانضمام بكود صديق</Text>
                <View style={[s.divLine, { backgroundColor: colors.border }]} />
              </View>

              <View style={[s.joinRow, { flexDirection: ROW_RTL }]}>
                <TextInput
                  value={joinDigits}
                  onChangeText={(t) => setJoinDigits(cleanPartyDigits(t))}
                  placeholder="123456"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="number-pad"
                  maxLength={6}
                  autoCorrect={false}
                  textAlign="center"
                  textAlignVertical="center"
                  style={[
                    s.codeInput,
                    { backgroundColor: colors.card, borderColor: colors.border, color: colors.textPrimary },
                  ]}
                />
                <Pressable
                  onPress={() => void onJoin(joinDigits)}
                  disabled={busy || joinDigits.length < 6}
                  style={[
                    s.joinBtn,
                    {
                      backgroundColor: joinDigits.length >= 6 ? colors.accent : colors.surfaceElevated,
                      opacity: busy ? 0.6 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      s.joinBtnText,
                      { color: joinDigits.length >= 6 ? colors.buttonText : colors.textMuted },
                    ]}
                  >
                    انضمام
                  </Text>
                </Pressable>
              </View>

              <Text style={[s.hintText, { color: colors.textMuted }]}>
                {mode === "manga"
                  ? "يتحكم المضيف بمزامنة الفصل تلقائياً مع دردشة فورية بجانب القارئ."
                  : "ينتقل أصدقاؤك تلقائياً لنفس الأنمي ونفس الحلقة مع مزامنة الوقت والتشغيل ودردشة فورية."}
              </Text>
            </ScrollView>
          ) : isCompactLandscape ? (
            <View style={s.landscapeSplit}>
              {infoColumn}
              {chatColumn}
            </View>
          ) : (
            <View style={s.roomWrap}>
              {infoColumn}
              {chatColumn}
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.68)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    padding: 15,
    maxHeight: "82%",
    gap: 10,
  },
  sheetLandscape: {
    width: "92%",
    maxWidth: 740,
    height: "92%",
    maxHeight: "94%",
    borderRadius: 18,
    borderBottomWidth: 1,
    padding: 12,
    gap: 8,
  },
  header: { alignItems: "center", gap: 10 },
  title: { fontFamily: "Cairo_700Bold", fontSize: 15, textAlign: "right" },
  sub: { fontFamily: "Cairo_400Regular", fontSize: 11.5, textAlign: "right" },
  closeBtn: { width: 32, height: 32, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  errBox: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(239,68,68,0.13)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.3)",
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  errText: { flex: 1, fontFamily: "Cairo_600SemiBold", fontSize: 11.5, color: "#F87171", textAlign: "right" },
  lobby: { gap: 11, paddingBottom: 6 },
  primaryBtn: {
    height: 44,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  primaryBtnText: { fontFamily: "Cairo_700Bold", fontSize: 13.5 },
  dividerRow: { flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 2 },
  divLine: { flex: 1, height: 1 },
  divText: { fontFamily: "Cairo_600SemiBold", fontSize: 11 },
  joinRow: { gap: 8, alignItems: "center" },
  codeInput: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 0,
    fontFamily: Platform.OS === "android" ? "sans-serif-medium" : "Cairo_700Bold",
    fontWeight: "700",
    fontSize: 19,
    letterSpacing: 5,
    textAlign: "center",
    writingDirection: "ltr",
    textAlignVertical: "center",
    includeFontPadding: false,
  },
  joinBtn: { height: 44, paddingHorizontal: 18, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  joinBtnText: { fontFamily: "Cairo_700Bold", fontSize: 13 },
  hintText: { fontFamily: "Cairo_400Regular", fontSize: 11.5, textAlign: "center", lineHeight: 18 },
  roomWrap: { gap: 9 },
  landscapeSplit: { flex: 1, flexDirection: "row-reverse", gap: 10, minHeight: 0 },
  landscapeSideCol: { width: 225, gap: 8 },
  roomBar: { borderRadius: 14, borderWidth: 1, padding: 10, gap: 8, alignItems: "center" },
  codeLabel: { fontFamily: "Cairo_400Regular", fontSize: 10.5, textAlign: "right" },
  codeVal: { fontFamily: "Cairo_700Bold", fontSize: 22, letterSpacing: 3, textAlign: "right", writingDirection: "ltr" },
  epSyncNote: { fontFamily: "Cairo_600SemiBold", fontSize: 10.5, textAlign: "right" },
  barBtn: {
    height: 31,
    paddingHorizontal: 9,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  barBtnText: { fontFamily: "Cairo_700Bold", fontSize: 11 },
  leaveBtn: {
    width: 31,
    height: 31,
    borderRadius: 9,
    backgroundColor: "rgba(239,68,68,0.14)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.3)",
    alignItems: "center",
    justifyContent: "center",
  },
  membersRow: { gap: 6, flexDirection: "row-reverse" },
  memberChip: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: 1,
  },
  memberText: { fontFamily: "Cairo_600SemiBold", fontSize: 11 },
  chatCol: { gap: 7 },
  chatBox: { borderRadius: 14, borderWidth: 1 },
  sysMsg: { fontFamily: "Cairo_400Regular", fontSize: 11, textAlign: "center" },
  emptyChatHint: { fontFamily: "Cairo_400Regular", fontSize: 11.5, textAlign: "center", marginTop: 20 },
  msgBubble: {
    maxWidth: "84%",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 2,
  },
  msgName: { fontFamily: "Cairo_700Bold", fontSize: 10.5, textAlign: "right" },
  msgText: { fontFamily: "Cairo_400Regular", fontSize: 12.5, textAlign: "right" },
  reactRow: { gap: 6, justifyContent: "space-between" },
  reactChip: {
    flex: 1,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  reactEmoji: { fontSize: 16 },
  chatInputRow: { gap: 7, alignItems: "center" },
  chatInput: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontFamily: "Cairo_400Regular",
    fontSize: 12.5,
    textAlign: "right",
  },
  sendBtn: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
