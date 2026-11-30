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

  // Lightweight polling ONLY while inside a room (returns tiny 25-byte unchanged response when idle)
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
        /* ignore transient network hiccup */
      }
    };

    const pollTimer = setInterval(poll, 2600);
    // Host periodically pushes subtle heartbeat sync every 6s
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

  // Clean leave on unmount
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

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={s.backdrop}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[s.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={[s.header, { flexDirection: ROW_RTL }]}>
            <View style={{ flex: 1 }}>
              <Text style={[s.title, { color: colors.textPrimary }]}>
                {mode === "manga" ? "غرفة القراءة المشتركة" : "غرفة المشاهدة المشتركة"}
              </Text>
              <Text style={[s.sub, { color: colors.textMuted }]} numberOfLines={1}>
                {title}
              </Text>
            </View>
            <Pressable onPress={onClose} style={[s.closeBtn, { backgroundColor: colors.surfaceElevated }]}>
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          {error ? (
            <View style={s.errBox}>
              <Ionicons name="alert-circle" size={15} color="#F87171" />
              <Text style={s.errText}>{error}</Text>
            </View>
          ) : null}

          {!session ? (
            <View style={s.lobby}>
              <Pressable
                onPress={() => void onCreate()}
                disabled={busy}
                style={[s.primaryBtn, { backgroundColor: colors.accent }]}
              >
                {busy ? (
                  <ActivityIndicator size="small" color={colors.buttonText} />
                ) : (
                  <>
                    <Ionicons name="people" size={18} color={colors.buttonText} />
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
                  ? "يتحكم مضيف الغرفة بمزامنة الفصل وموضع القراءة مع دردشة فورية بجانب القارئ."
                  : "يتحكم مضيف الغرفة بالتشغيل والإيقاف والوقت للجميع مع دردشة فورية داخل المشغّل."}
              </Text>
            </View>
          ) : (
            <View style={s.roomWrap}>
              {/* Room Code & Controls Bar */}
              <View style={[s.roomBar, { backgroundColor: colors.card, borderColor: colors.border, flexDirection: ROW_RTL }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[s.codeLabel, { color: colors.textMuted }]}>كود الغرفة</Text>
                  <Text style={[s.codeVal, { color: colors.accent }]}>{session.code}</Text>
                </View>

                <Pressable onPress={handleShareCode} style={[s.barBtn, { backgroundColor: colors.accentSurface, borderColor: colors.accentBorder }]}>
                  <Ionicons name="share-social-outline" size={15} color={colors.accent} />
                  <Text style={[s.barBtnText, { color: colors.accent }]}>مشاركة</Text>
                </Pressable>

                {session.isHost && onSyncNow ? (
                  <Pressable onPress={onSyncNow} style={[s.barBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}>
                    <Ionicons name="sync-outline" size={15} color={colors.textPrimary} />
                    <Text style={[s.barBtnText, { color: colors.textPrimary }]}>مزامنة</Text>
                  </Pressable>
                ) : null}

                <Pressable onPress={() => void onLeave()} style={s.leaveBtn}>
                  <Ionicons name="exit-outline" size={15} color="#F87171" />
                </Pressable>
              </View>

              {/* Members chips */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.membersRow}>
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
                      size={11}
                      color={m.isHost ? colors.accent : colors.textMuted}
                    />
                    <Text style={[s.memberText, { color: colors.textPrimary }]}>
                      {m.name} {m.isHost ? "(المضيف)" : ""}
                    </Text>
                  </View>
                ))}
              </ScrollView>

              {/* Chat Messages */}
              <ScrollView
                ref={scrollRef}
                style={[s.chatBox, { backgroundColor: colors.card, borderColor: colors.border }]}
                contentContainerStyle={{ padding: 10, gap: 8 }}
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
              </ScrollView>

              {/* Quick Emoji Reactions */}
              <View style={[s.reactRow, { flexDirection: ROW_RTL }]}>
                {QUICK_REACTIONS.map((emoji) => (
                  <Pressable
                    key={emoji}
                    onPress={() => void onSendChat(emoji)}
                    style={[s.reactBtn, { backgroundColor: colors.surfaceElevated, borderColor: colors.border }]}
                  >
                    <Text style={{ fontSize: 16 }}>{emoji}</Text>
                  </Pressable>
                ))}
              </View>

              {/* Chat Input */}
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
                    size={16}
                    color={chatText.trim() ? colors.buttonText : colors.textMuted}
                  />
                </Pressable>
              </View>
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
    padding: 16,
    gap: 12,
    maxHeight: "82%",
  },
  header: { alignItems: "center", gap: 10 },
  title: { fontSize: 15.5, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  sub: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "right" },
  closeBtn: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  errBox: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: "rgba(239,68,68,0.14)",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.4)",
  },
  errText: { color: "#FCA5A5", fontSize: 12, fontFamily: "Cairo_700Bold", flex: 1, textAlign: "right" },
  lobby: { gap: 12, paddingBottom: 10 },
  primaryBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
  },
  primaryBtnText: { fontSize: 13.5, fontFamily: "Cairo_800ExtraBold" },
  dividerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  divLine: { flex: 1, height: 1 },
  divText: { fontSize: 11.5, fontFamily: "Cairo_600SemiBold" },
  joinRow: { gap: 8, alignItems: "center" },
  codeInput: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    fontFamily: "Cairo_800ExtraBold",
    textAlign: "center",
    letterSpacing: 2,
  },
  joinBtn: { paddingHorizontal: 18, paddingVertical: 11, borderRadius: 12 },
  joinBtnText: { fontSize: 13, fontFamily: "Cairo_800ExtraBold" },
  hintText: { fontSize: 11.5, fontFamily: "Cairo_500Medium", textAlign: "center", lineHeight: 19 },
  roomWrap: { gap: 10, paddingBottom: 6 },
  roomBar: { borderRadius: 14, borderWidth: 1, padding: 10, alignItems: "center", gap: 8 },
  codeLabel: { fontSize: 10, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  codeVal: { fontSize: 18, fontFamily: "Cairo_800ExtraBold", letterSpacing: 2, textAlign: "right" },
  barBtn: {
    flexDirection: ROW_RTL,
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  barBtnText: { fontSize: 11.5, fontFamily: "Cairo_700Bold" },
  leaveBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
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
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  memberText: { fontSize: 11, fontFamily: "Cairo_700Bold" },
  chatBox: { height: 190, borderRadius: 14, borderWidth: 1 },
  sysMsg: { fontSize: 11, fontFamily: "Cairo_600SemiBold", textAlign: "center" },
  msgBubble: { maxWidth: "82%", borderRadius: 12, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6 },
  msgName: { fontSize: 10, fontFamily: "Cairo_800ExtraBold", textAlign: "right" },
  msgText: { fontSize: 12.5, fontFamily: "Cairo_600SemiBold", textAlign: "right" },
  reactRow: { justifyContent: "space-between", gap: 6 },
  reactBtn: { flex: 1, height: 34, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  inputRow: { gap: 8, alignItems: "center" },
  chatInput: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 12.5,
    fontFamily: "Cairo_600SemiBold",
    textAlign: "right",
  },
  sendBtn: { width: 42, height: 42, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
