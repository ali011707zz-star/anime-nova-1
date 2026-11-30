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

const ROW_RTL = I18nManager.isRTL ? "row" : "row-reverse";
const QUICK_REACTIONS = ["🔥", "😂", "😱", "❤️", "👏", "🤯"];

export interface PartyMember {
  id: string;
  name: string;
  isHost: boolean;
}

export interface PartyMessage {
  id: string;
  system?: boolean;
  memberId: string;
  name: string;
  text: string;
  createdAt: number;
}

export interface PartyRoomState {
  playing: boolean;
  positionSec: number;
  episodeNumber: number | null;
  chapterSlug: string | null;
  chapterLabel: string | null;
  scrollPct: number;
  updatedAt: number;
}

export interface PartyRoom {
  code: string;
  mode: "anime" | "manga";
  mediaId: string;
  title: string;
  cover?: string;
  hostId: string;
  version: number;
  state: PartyRoomState;
  members: PartyMember[];
  messages: PartyMessage[];
}

export interface ActivePartySession {
  code: string;
  memberId: string;
  isHost: boolean;
  room: PartyRoom;
}

export function usePartyRoom({
  mode,
  mediaId,
  title,
  cover,
  getCurrentState,
  onRemoteState,
}: {
  mode: "anime" | "manga";
  mediaId: string;
  title: string;
  cover?: string;
  getCurrentState: () => Partial<PartyRoomState>;
  onRemoteState?: (state: PartyRoomState, room: PartyRoom) => void;
}) {
  const { currentUser } = useApp();
  const [session, setSession] = useState<ActivePartySession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<ActivePartySession | null>(null);
  sessionRef.current = session;
  const onRemoteRef = useRef(onRemoteState);
  onRemoteRef.current = onRemoteState;
  const getStateRef = useRef(getCurrentState);
  getStateRef.current = getCurrentState;
  const lastRemoteUpdatedAtRef = useRef(0);

  const memberName = currentUser?.displayName || currentUser?.username || "مشاهد";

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
          cover: cover || "",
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
      setSession(next);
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
      const code = String(rawCode || "").trim().toUpperCase();
      if (code.length < 4) {
        setError("أدخل كود الغرفة الصحيح");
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
        setSession(next);
        if (data.room.state) {
          lastRemoteUpdatedAtRef.current = data.room.state.updatedAt || Date.now();
          onRemoteRef.current?.(data.room.state, data.room);
        }
        return next;
      } catch {
        setError("تعذر الاتصال بالخادم");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, memberName]
  );

  const pushHostSync = useCallback(async (patch?: Partial<PartyRoomState>) => {
    const cur = sessionRef.current;
    if (!cur || !cur.isHost) return;
    try {
      const base = getBaseUrl();
      const payload = { memberId: cur.memberId, ...getStateRef.current(), ...(patch || {}) };
      await secureFetch(`${base}/api/party/${encodeURIComponent(cur.code)}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      /* non-fatal */
    }
  }, []);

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
        setSession((prev) =>
          prev
            ? {
                ...prev,
                room: {
                  ...prev.room,
                  version: data.version || prev.room.version + 1,
                  messages: [...prev.room.messages, data.message].slice(-50),
                },
              }
            : null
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
    const cur = sessionRef.current;
    setSession(null);
    setError(null);
    if (!cur) return;
    try {
      const base = getBaseUrl();
      await secureFetch(`${base}/api/party/${encodeURIComponent(cur.code)}/leave`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: cur.memberId }),
      });
    } catch {
      /* ignore */
    }
  }, []);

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
          setSession(null);
          setError("انتهت الغرفة");
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (data?.unchanged || !data?.room) return;
        const nextRoom: PartyRoom = data.room;
        const isHost = nextRoom.hostId === cur.memberId;
        setSession({ code: cur.code, memberId: cur.memberId, isHost, room: nextRoom });
        if (!isHost && nextRoom.state && nextRoom.state.updatedAt > lastRemoteUpdatedAtRef.current) {
          lastRemoteUpdatedAtRef.current = nextRoom.state.updatedAt;
          onRemoteRef.current?.(nextRoom.state, nextRoom);
        }
      } catch {
        /* ignore */
      }
    };

    const pollTimer = setInterval(poll, 2600);
    const hostSyncTimer = setInterval(() => {
      if (sessionRef.current?.isHost) {
        void pushHostSync();
      }
    }, 6000);

    return () => {
      alive = false;
      clearInterval(pollTimer);
      clearInterval(hostSyncTimer);
    };
  }, [session?.code, pushHostSync]);

  useEffect(() => {
    return () => {
      const cur = sessionRef.current;
      if (!cur) return;
      const base = getBaseUrl();
      void secureFetch(`${base}/api/party/${encodeURIComponent(cur.code)}/leave`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: cur.memberId }),
      }).catch(() => {});
    };
  }, []);

  return {
    session,
    busy,
    error,
    setError,
    createRoom,
    joinRoom,
    pushHostSync,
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

  const [joinCode, setJoinCode] = useState("");
  const [chatText, setChatText] = useState("");
  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (visible && session?.room.messages.length) {
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    }
  }, [visible, session?.room.messages.length]);

  if (!visible) return null;

  const handleShareCode = () => {
    if (!session) return;
    const kind = mode === "manga" ? "قراءة مشتركة" : "مشاهدة مشتركة";
    void Share.share({
      message: `انضم معي في غرفة ${kind} على Anime NOVA!\nالعمل: ${title}\nكود الغرفة: ${session.code}`,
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
            الدردشة المباشرة جاهزة — اكتب رسالة أو أرسل تفاعلاً سريعاً بالأسفل!
          </Text>
        ) : null}
      </ScrollView>

      <View style={[s.reactRow, { flexDirection: ROW_RTL }]}>
        {QUICK_REACTIONS.map((emoji) => (
          <Pressable
            key={emoji}
            onPress={() => void onSendChat(emoji)}
            style={[s.reactBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
          >
            <Text style={{ fontSize: 14 }}>{emoji}</Text>
          </Pressable>
        ))}
      </View>

      <View style={[s.inputRow, { flexDirection: ROW_RTL }]}>
        <TextInput
          value={chatText}
          onChangeText={setChatText}
          placeholder="اكتب رسالة للأصدقاء..."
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
      <View style={[s.roomBar, { backgroundColor: colors.card, borderColor: colors.border, flexDirection: isCompactLandscape ? "column" : ROW_RTL }]}>
        <View style={isCompactLandscape ? { width: "100%" } : { flex: 1 }}>
          <Text style={[s.codeLabel, { color: colors.textMuted }]}>كود الغرفة (أعطه لصديقك)</Text>
          <Text style={[s.codeVal, { color: colors.accent }]}>{session.code}</Text>
        </View>

        <View style={{ flexDirection: ROW_RTL, gap: 6, flexWrap: "wrap", width: isCompactLandscape ? "100%" : undefined }}>
          <Pressable onPress={handleShareCode} style={[s.barBtn, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
            <Ionicons name="share-social-outline" size={14} color={colors.accent} />
            <Text style={[s.barBtnText, { color: colors.accent }]}>مشاركة</Text>
          </Pressable>

          {session.isHost && onSyncNow ? (
            <Pressable onPress={onSyncNow} style={[s.barBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
              <Ionicons name="sync-outline" size={14} color={colors.textPrimary} />
              <Text style={[s.barBtnText, { color: colors.textPrimary }]}>مزامنة</Text>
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
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={[
          s.backdrop,
          isCompactLandscape && { justifyContent: "center", alignItems: "center", paddingHorizontal: 14, paddingVertical: 10 },
        ]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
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
                  {title}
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
                      إنشاء غرفة جديدة ودعوة الأصدقاء
                    </Text>
                  </>
                )}
              </Pressable>

              <View style={s.dividerRow}>
                <View style={[s.divLine, { backgroundColor: colors.border }]} />
                <Text style={[s.divText, { color: colors.textMuted }]}>أو الانضمام بكود</Text>
                <View style={[s.divLine, { backgroundColor: colors.border }]} />
              </View>

              <View style={[s.joinRow, { flexDirection: ROW_RTL }]}>
                <TextInput
                  value={joinCode}
                  onChangeText={(t) => setJoinCode(t.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
                  placeholder="أدخل كود الغرفة (6 رموز)"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                  maxLength={6}
                  style={[
                    s.codeInput,
                    { backgroundColor: colors.card, borderColor: colors.border, color: colors.textPrimary },
                  ]}
                />
                <Pressable
                  onPress={() => void onJoin(joinCode)}
                  disabled={busy || joinCode.length < 4}
                  style={[
                    s.joinBtn,
                    {
                      backgroundColor: joinCode.length >= 4 ? colors.accent : colors.surfaceElevated,
                      opacity: busy ? 0.6 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      s.joinBtnText,
                      { color: joinCode.length >= 4 ? colors.buttonText : colors.textMuted },
                    ]}
                  >
                    انضمام
                  </Text>
                </Pressable>
              </View>

              <Text style={[s.hintText, { color: colors.textMuted }]}>
                {mode === "manga"
                  ? "يتحكم مضيف الغرفة بمزامنة الفصل مع دردشة فورية بجانب القارئ."
                  : "يتحكم مضيف الغرفة بالتشغيل والإيقاف والوقت للجميع مع دردشة فورية."}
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
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.62)" },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    padding: 14,
    gap: 10,
    maxHeight: "86%",
  },
  sheetLandscape: {
    width: "96%",
    maxWidth: 740,
    height: "92%",
    maxHeight: "92%",
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  header: { alignItems: "center", gap: 10 },
  title: { fontSize: 15, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  sub: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "right" },
  closeBtn: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  errBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: "rgba(239,68,68,0.14)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.4)",
  },
  errText: { color: "#FCA5A5", fontSize: 11.5, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" },
  lobby: { gap: 10, paddingBottom: 8 },
  primaryBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 11,
    borderRadius: 13,
  },
  primaryBtnText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold" },
  dividerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  divLine: { flex: 1, height: 1 },
  divText: { fontSize: 11, fontFamily: "Cairo_600SemiBold" },
  joinRow: { gap: 8, alignItems: "center" },
  codeInput: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "center",
    letterSpacing: 2,
  },
  joinBtn: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 12 },
  joinBtnText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold" },
  hintText: { fontSize: 11, fontFamily: "Cairo_500Medium", textAlign: "center", lineHeight: 18 },
  roomWrap: { gap: 8, paddingBottom: 4 },
  landscapeSplit: {
    flex: 1,
    flexDirection: ROW_RTL,
    gap: 10,
    minHeight: 0,
  },
  landscapeSideCol: {
    width: "39%",
    gap: 8,
  },
  chatCol: {
    gap: 7,
    minHeight: 0,
  },
  roomBar: { borderRadius: 12, borderWidth: 1, padding: 9, alignItems: "center", gap: 8 },
  codeLabel: { fontSize: 10, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  codeVal: { fontSize: 17, fontFamily: "Cairo_800ExtraBold", letterSpacing: 2, textAlign: "right" },
  barBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
  },
  barBtnText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  leaveBtn: {
    width: 31,
    height: 31,
    borderRadius: 9,
    backgroundColor: "rgba(239,68,68,0.14)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.4)",
    alignItems: "center",
    justifyContent: "center",
  },
  membersRow: { gap: 6, paddingVertical: 2 },
  memberChip: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  memberText: { fontSize: 10.5, fontFamily: "Cairo_700Bold" },
  chatBox: { borderRadius: 12, borderWidth: 1 },
  sysMsg: { fontSize: 10.5, fontFamily: "Cairo_600SemiBold", textAlign: "center" },
  emptyChatHint: { fontSize: 11, fontFamily: "Cairo_500Medium", textAlign: "center", marginTop: 10 },
  msgBubble: { maxWidth: "84%", borderRadius: 11, borderWidth: 1, paddingHorizontal: 9, paddingVertical: 5 },
  msgName: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  msgText: { fontSize: 12, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  reactRow: { justifyContent: "space-between", gap: 5 },
  reactBtn: { flex: 1, height: 30, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  inputRow: { gap: 7, alignItems: "center" },
  chatInput: {
    flex: 1,
    borderRadius: 11,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  sendBtn: { width: 38, height: 38, borderRadius: 11, alignItems: "center", justifyContent: "center" },
});
