import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { getOutboxSummary, listCategories, type CategoryItem } from "../../src/db/queries";
import type { CategoryType } from "../../src/domain";
import { deleteCategory, saveCategory } from "../../src/features/categories/actions";
import {
  exportTransactionsCsv,
  shareTransactionsCsv,
  type CsvExportResult,
} from "../../src/features/export/csv";
import { useDbQuery } from "../../src/features/shared/useDbQuery";
import {
  getAppLock,
  getPrivacyScreen,
  useAppLock,
  usePrivacyScreen,
} from "../../src/security/runtime-lock";
import { useUiStore } from "../../src/store/ui-store";
import {
  deleteAccountAndClearLocal,
  discardFailedSyncOp,
  getRuntime,
  getUnsyncedCountForLogout,
  loginAndSync,
  logoutAccount,
  registerAndSync,
  resolveLoginConflictChoice,
  retryFailedSyncOp,
  triggerFullResync,
  triggerSyncNow,
} from "../../src/sync/runtime";
import { describeSyncStatus } from "../../src/sync/status-label";
import { Card, FormField, PrimaryButton, ScreenContainer } from "../../src/ui/components";
import { radius, spacing, useTheme } from "../../src/ui/theme";

const CATEGORY_COLORS = ["#E11D48", "#F97316", "#D97706", "#059669", "#0284C7", "#0D9488"];
const LOCK_TIMEOUT_OPTIONS = [
  { label: "Ngay lập tức", ms: 0 },
  { label: "30 giây", ms: 30_000 },
  { label: "5 phút", ms: 300_000 },
] as const;

export default function SettingsScreen() {
  const t = useTheme();
  const [catType, setCatType] = useState<CategoryType>("expense");
  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<CategoryItem | null>(null);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState<string | null>(null);
  const [color, setColor] = useState(CATEGORY_COLORS[0] ?? "#E11D48");
  const [error, setError] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [csvResult, setCsvResult] = useState<CsvExportResult | null>(null);
  const [csvModalVisible, setCsvModalVisible] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);
  const [lockModalVisible, setLockModalVisible] = useState(false);
  const [lockPinInput, setLockPinInput] = useState("");
  const [lockTimeoutInput, setLockTimeoutInput] = useState(30_000);
  const [lockError, setLockError] = useState<string | null>(null);
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const lockState = useAppLock();
  const privacyState = usePrivacyScreen();
  const syncStatus = useUiStore((s) => s.syncStatus);
  const syncUserEmail = useUiStore((s) => s.syncUserEmail);
  const pendingAuthChoiceUserId = useUiStore((s) => s.pendingAuthChoiceUserId);
  const syncError = useUiStore((s) => s.syncError);

  const categoriesQuery = useDbQuery(
    (db) => listCategories(db, catType),
    [],
    [catType],
    ["category"],
  );
  const outboxQuery = useDbQuery(
    (db) => getOutboxSummary(db),
    { pending: 0, sending: 0, failed: 0 },
    [],
    ["wallet", "category", "transaction", "budget"],
  );
  const failedOpsQuery = useDbQuery(
    () => getRuntime().store.listFailedOutboxItems(),
    [],
    [],
    ["wallet", "category", "transaction", "budget"],
  );

  const rootCategories = categoriesQuery.data.filter((c) => c.parent_id === null);
  const deviceId = getRuntime().deviceId;
  const syncStatusLabel = describeSyncStatus({
    syncUserEmail,
    syncStatus,
    ...outboxQuery.data,
  });

  const handleExportCsv = async () => {
    setCsvBusy(true);
    try {
      const result = await exportTransactionsCsv(getRuntime().db);
      setCsvResult(result);
      setCsvModalVisible(true);
    } finally {
      setCsvBusy(false);
    }
  };

  const handleEnableLock = async () => {
    setLockError(null);
    try {
      await getAppLock().enable(lockPinInput.trim(), lockTimeoutInput);
      setLockPinInput("");
      setLockModalVisible(false);
      Keyboard.dismiss();
    } catch (err) {
      setLockError((err as Error).message);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (!deletePassword) {
      setDeleteError("Vui lòng nhập mật khẩu hiện tại để xác nhận");
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteAccountAndClearLocal(deletePassword);
      setDeletePassword("");
      setDeleteModalVisible(false);
      Keyboard.dismiss();
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const openModal = (cat: CategoryItem | null, defaultParentId: string | null = null) => {
    setEditing(cat);
    setName(cat?.name ?? "");
    setParentId(cat ? cat.parent_id : defaultParentId);
    setColor(cat?.color ?? CATEGORY_COLORS[0] ?? "#E11D48");
    setError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    setError(null);
    try {
      await saveCategory({
        id: editing?.id,
        name,
        type: catType,
        parent_id: parentId,
        color,
        icon: editing?.icon ?? "pricetag-outline",
      });
      setModalVisible(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const confirmDelete = (cat: CategoryItem) => {
    Alert.alert(
      `Xóa danh mục "${cat.name}"?`,
      "Giao dịch đang dùng danh mục này sẽ chuyển về 'Chưa phân loại'. Danh mục con (nếu có) sẽ tách lên cấp 1 và ngân sách gắn danh mục này sẽ bị xóa.",
      [
        { text: "Hủy", style: "cancel" },
        {
          text: "Xóa",
          style: "destructive",
          onPress: () => {
            void deleteCategory(cat.id);
          },
        },
      ],
    );
  };

  const handleAuth = async (mode: "login" | "register") => {
    setAuthMsg(null);
    setAuthBusy(true);
    try {
      const outcome =
        mode === "login"
          ? await loginAndSync(authEmail, authPassword)
          : await registerAndSync(authEmail, authPassword);
      setAuthEmail("");
      setAuthPassword("");
      if (outcome === "needs_choice") {
        setAuthMsg("Tài khoản đã có dữ liệu trên server. Hãy chọn Gộp hoặc Xóa dữ liệu local.");
      }
    } catch (err) {
      setAuthMsg((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    const unsynced = await getUnsyncedCountForLogout();
    if (unsynced > 0) {
      Alert.alert(
        "Còn dữ liệu chưa đồng bộ",
        `Đang có ${unsynced} thay đổi chưa lên server. Nếu đăng xuất ngay, dữ liệu local chưa đồng bộ sẽ bị xóa khỏi máy.`,
        [
          { text: "Hủy", style: "cancel" },
          {
            text: "Vẫn đăng xuất",
            style: "destructive",
            onPress: () => {
              void logoutAccount();
            },
          },
        ],
      );
      return;
    }
    await logoutAccount();
  };

  return (
    <ScreenContainer
      title="Danh mục & Đồng bộ"
      rightAction={
        <PrimaryButton
          testID="btn-open-category-modal"
          label="Thêm danh mục"
          icon="add"
          onPress={() => openModal(null, null)}
        />
      }
    >
      <Card>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>
          Trạng thái Offline-first & Đồng bộ
        </Text>
        <Text testID="text-sync-account" style={[styles.meta, { color: t.textSecondary }]}>
          Tài khoản: {syncUserEmail ?? "Local-only (chưa đăng nhập)"}
        </Text>
        <Text testID="text-sync-status" style={[styles.meta, { color: t.textSecondary }]}>
          Trạng thái: {syncStatusLabel}
        </Text>
        <Text style={[styles.meta, { color: t.textSecondary }]}>
          Device ID (SecureStore): {deviceId}
        </Text>
        <Text style={[styles.meta, { color: t.textSecondary }]}>
          Outbox sẵn sàng sync: {outboxQuery.data.pending} pending · {outboxQuery.data.sending}{" "}
          sending · {outboxQuery.data.failed} failed
        </Text>
        {syncStatus === "paused_clock_drift" ? (
          <Text style={{ color: t.expense, fontWeight: "600", fontSize: 12 }}>
            Đồng hồ thiết bị bị chậm hơn thực tế &gt; 24h: đã tạm dừng đẩy dữ liệu mới (outbox vẫn
            an toàn). Chỉnh đúng giờ để tự đồng bộ lại.
          </Text>
        ) : null}
        {syncError ? <Text style={{ color: t.expense, fontSize: 12 }}>{syncError}</Text> : null}

        {pendingAuthChoiceUserId ? (
          <View style={styles.authBox}>
            <Text style={{ color: t.textPrimary, fontWeight: "600", fontSize: 13 }}>
              Phát hiện dữ liệu cả trên máy và trên tài khoản:
            </Text>
            <View style={styles.chipRow}>
              <PrimaryButton
                label="Gộp vào tài khoản"
                onPress={() => void resolveLoginConflictChoice("merge")}
              />
              <PrimaryButton
                label="Xóa local & Tải từ server"
                variant="danger"
                onPress={() => void resolveLoginConflictChoice("discard")}
              />
            </View>
          </View>
        ) : syncUserEmail ? (
          <View style={styles.chipRow}>
            <PrimaryButton
              testID="btn-auth-sync-now"
              label="Đồng bộ ngay"
              icon="sync-outline"
              onPress={() => void triggerSyncNow()}
            />
            <PrimaryButton
              testID="btn-full-resync"
              label="Đồng bộ lại toàn bộ"
              variant="secondary"
              onPress={() => void triggerFullResync()}
            />
            <PrimaryButton
              testID="btn-auth-logout"
              label="Đăng xuất"
              variant="danger"
              onPress={() => void handleLogout()}
            />
          </View>
        ) : (
          <View style={styles.authBox}>
            <FormField
              testID="input-auth-email"
              label="Email"
              value={authEmail}
              onChangeText={setAuthEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="you@example.com"
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
            />
            <FormField
              testID="input-auth-password"
              label="Mật khẩu (tối thiểu 8 ký tự)"
              value={authPassword}
              onChangeText={setAuthPassword}
              secureTextEntry
              placeholder="••••••••"
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
            />
            {authMsg ? <Text style={{ color: t.expense, fontSize: 12 }}>{authMsg}</Text> : null}
            <View style={styles.chipRow}>
              <PrimaryButton
                testID="btn-auth-login"
                label={authBusy ? "Đang xử lý..." : "Đăng nhập"}
                disabled={authBusy}
                onPress={() => void handleAuth("login")}
              />
              <PrimaryButton
                testID="btn-auth-register"
                label="Đăng ký"
                variant="secondary"
                disabled={authBusy}
                onPress={() => void handleAuth("register")}
              />
            </View>
          </View>
        )}
      </Card>

      {failedOpsQuery.data.length > 0 ? (
        <Card>
          <Text style={[styles.sectionTitle, { color: t.expense }]}>
            Mục đồng bộ bị từ chối ({failedOpsQuery.data.length})
          </Text>
          {failedOpsQuery.data.map((item) => (
            <View key={item.opId} style={[styles.failedRow, { borderTopColor: t.border }]}>
              <View style={styles.failedInfo}>
                <Text style={{ color: t.textPrimary, fontWeight: "600" }}>{item.summary}</Text>
                <Text style={{ color: t.expense, fontSize: 12 }}>{item.lastError}</Text>
              </View>
              <View style={styles.chipRow}>
                <PrimaryButton
                  label="Thử lại"
                  variant="secondary"
                  onPress={() => void retryFailedSyncOp(item.opId)}
                />
                <PrimaryButton
                  label="Bỏ"
                  variant="danger"
                  onPress={() => void discardFailedSyncOp(item.opId)}
                />
              </View>
            </View>
          ))}
        </Card>
      ) : null}

      <Card>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>Xuất dữ liệu CSV</Text>
        <Text style={[styles.meta, { color: t.textSecondary }]}>
          Định dạng UTF-8 BOM hỗ trợ Excel, số tiền major unit và tự bảo vệ CSV formula injection.
        </Text>
        <PrimaryButton
          testID="btn-export-csv"
          label={csvBusy ? "Đang tạo CSV..." : "Xuất file CSV"}
          icon="download-outline"
          disabled={csvBusy}
          onPress={() => void handleExportCsv()}
        />
      </Card>

      <Card>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>
          Khóa ứng dụng (PIN / Sinh trắc học)
        </Text>
        <Text style={[styles.meta, { color: t.textSecondary }]}>
          Trạng thái: {lockState.enabled ? "Đang bật" : "Đang tắt"}
          {lockState.enabled
            ? ` · Tự khóa sau ${LOCK_TIMEOUT_OPTIONS.find((o) => o.ms === lockState.timeoutMs)?.label ?? `${lockState.timeoutMs}ms`}`
            : ""}
        </Text>
        {lockState.enabled ? (
          <View style={styles.authBox}>
            <View style={styles.chipRow}>
              {LOCK_TIMEOUT_OPTIONS.map((opt) => {
                const active = lockState.timeoutMs === opt.ms;
                return (
                  <Pressable
                    key={opt.ms}
                    accessibilityRole="button"
                    accessibilityLabel={`Tự khóa sau ${opt.label}`}
                    onPress={() => void getAppLock().setTimeoutMs(opt.ms)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? t.accent : t.surfaceMuted,
                        borderColor: active ? t.accent : t.border,
                      },
                    ]}
                  >
                    <Text style={{ color: active ? "#FFFFFF" : t.textPrimary, fontSize: 12 }}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.chipRow}>
              <PrimaryButton
                testID="btn-lock-app-now"
                label="Khóa ngay"
                variant="secondary"
                icon="lock-closed-outline"
                onPress={() => getAppLock().lockNow()}
              />
              <PrimaryButton
                testID="btn-disable-app-lock"
                label="Tắt khóa"
                variant="danger"
                onPress={() => void getAppLock().disable()}
              />
            </View>
          </View>
        ) : (
          <PrimaryButton
            testID="btn-setup-app-lock"
            label="Thiết lập PIN & Sinh trắc học"
            icon="shield-checkmark-outline"
            variant="secondary"
            onPress={() => {
              setLockPinInput("");
              setLockTimeoutInput(30_000);
              setLockError(null);
              setLockModalVisible(true);
            }}
          />
        )}
        <PrimaryButton
          testID="btn-toggle-privacy-screen"
          label={`Che nội dung chuyển app: ${privacyState.enabled ? "Đang bật" : "Đang tắt"}`}
          variant="secondary"
          icon="eye-off-outline"
          onPress={() => void getPrivacyScreen().setEnabled(!privacyState.enabled)}
        />
      </Card>

      {syncUserEmail ? (
        <Card>
          <Text style={[styles.sectionTitle, { color: t.expense }]}>Xóa tài khoản vĩnh viễn</Text>
          <Text style={[styles.meta, { color: t.textSecondary }]}>
            Xóa toàn bộ dữ liệu trên server và thiết bị này. Không thể hoàn tác.
          </Text>
          <PrimaryButton
            testID="btn-open-delete-account"
            label="Xóa tài khoản"
            variant="danger"
            icon="trash-outline"
            onPress={() => {
              setDeletePassword("");
              setDeleteError(null);
              setDeleteModalVisible(true);
            }}
          />
        </Card>
      ) : null}

      <View style={styles.chipRow}>
        {(["expense", "income"] as const).map((kind) => {
          const active = catType === kind;
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={kind === "expense" ? "Danh mục chi" : "Danh mục thu"}
              onPress={() => setCatType(kind)}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? t.accent : t.surface,
                  borderColor: active ? t.accent : t.border,
                },
              ]}
            >
              <Text style={{ color: active ? "#FFFFFF" : t.textPrimary, fontWeight: "600" }}>
                {kind === "expense" ? "Chi tiêu" : "Thu nhập"}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {rootCategories.map((root) => {
        const children = categoriesQuery.data.filter((c) => c.parent_id === root.id);
        return (
          <Card key={root.id}>
            <View style={styles.rowBetween}>
              <View style={styles.catLabel}>
                <View style={[styles.dot, { backgroundColor: root.color ?? t.accent }]} />
                <Text style={[styles.rootName, { color: t.textPrimary }]}>{root.name}</Text>
              </View>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Thêm mục con cho ${root.name}`}
                  onPress={() => openModal(null, root.id)}
                  style={styles.iconBtn}
                >
                  <Ionicons name="add-circle-outline" size={20} color={t.accent} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Sửa ${root.name}`}
                  onPress={() => openModal(root)}
                  style={styles.iconBtn}
                >
                  <Ionicons name="create-outline" size={20} color={t.textPrimary} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Xóa ${root.name}`}
                  onPress={() => confirmDelete(root)}
                  style={styles.iconBtn}
                >
                  <Ionicons name="trash-outline" size={20} color={t.expense} />
                </Pressable>
              </View>
            </View>

            {children.map((child) => (
              <View key={child.id} style={[styles.childRow, { borderTopColor: t.border }]}>
                <View style={styles.catLabel}>
                  <View style={[styles.dot, { backgroundColor: child.color ?? t.accent }]} />
                  <Text style={{ color: t.textSecondary }}>↳ {child.name}</Text>
                </View>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Sửa ${child.name}`}
                    onPress={() => openModal(child)}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="create-outline" size={18} color={t.textPrimary} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Xóa ${child.name}`}
                    onPress={() => confirmDelete(child)}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="trash-outline" size={18} color={t.expense} />
                  </Pressable>
                </View>
              </View>
            ))}
          </Card>
        );
      })}

      <Modal
        visible={modalVisible}
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: t.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.textPrimary }]}>
              {editing ? "Sửa danh mục" : "Thêm danh mục"}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đóng"
              onPress={() => setModalVisible(false)}
              style={styles.iconBtn}
            >
              <Ionicons name="close" size={24} color={t.textPrimary} />
            </Pressable>
          </View>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={styles.modalSafe}
          >
            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
              <FormField
                testID="input-category-name"
                label="Tên danh mục"
                value={name}
                onChangeText={setName}
                placeholder="Ăn trưa"
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
              />
              <Text style={[styles.label, { color: t.textSecondary }]}>
                Danh mục cha (tối đa 2 cấp)
              </Text>
              <View style={styles.chipRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Cấp 1 (không có cha)"
                  onPress={() => setParentId(null)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: parentId === null ? t.accent : t.surfaceMuted,
                      borderColor: parentId === null ? t.accent : t.border,
                    },
                  ]}
                >
                  <Text style={{ color: parentId === null ? "#FFFFFF" : t.textPrimary }}>
                    Cấp 1 (Gốc)
                  </Text>
                </Pressable>
                {rootCategories
                  .filter((r) => r.id !== editing?.id)
                  .map((r) => {
                    const active = parentId === r.id;
                    return (
                      <Pressable
                        key={r.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Con của ${r.name}`}
                        onPress={() => setParentId(r.id)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active ? t.accent : t.surfaceMuted,
                            borderColor: active ? t.accent : t.border,
                          },
                        ]}
                      >
                        <Text style={{ color: active ? "#FFFFFF" : t.textPrimary }}>{r.name}</Text>
                      </Pressable>
                    );
                  })}
              </View>
              <Text style={[styles.label, { color: t.textSecondary }]}>Màu nhận diện</Text>
              <View style={styles.chipRow}>
                {CATEGORY_COLORS.map((hex) => (
                  <Pressable
                    key={hex}
                    accessibilityRole="button"
                    accessibilityLabel={`Chọn màu ${hex}`}
                    onPress={() => setColor(hex)}
                    style={[
                      styles.colorSwatch,
                      {
                        backgroundColor: hex,
                        borderWidth: color === hex ? 3 : 0,
                        borderColor: t.textPrimary,
                      },
                    ]}
                  />
                ))}
              </View>
              {error ? <Text style={{ color: t.expense, fontWeight: "600" }}>{error}</Text> : null}
              <PrimaryButton
                testID="btn-save-category"
                label="Lưu danh mục"
                icon="checkmark-outline"
                onPress={() => void handleSave()}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

      <Modal
        visible={csvModalVisible}
        animationType="slide"
        onRequestClose={() => setCsvModalVisible(false)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: t.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.textPrimary }]}>Xem trước CSV</Text>
            <Pressable
              testID="btn-close-csv-modal"
              accessibilityRole="button"
              accessibilityLabel="Đóng CSV"
              onPress={() => setCsvModalVisible(false)}
              style={styles.iconBtn}
            >
              <Ionicons name="close" size={24} color={t.textPrimary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={[styles.meta, { color: t.textSecondary }]}>
              Tệp: {csvResult?.filename} · Số dòng: {csvResult?.rowCount ?? 0}
            </Text>
            <View
              style={[styles.csvPreviewBox, { backgroundColor: t.surface, borderColor: t.border }]}
            >
              {(csvResult?.csv.split("\r\n") ?? []).map((line, idx) => (
                <Text
                  key={`${idx}-${line.slice(0, 12)}`}
                  testID={idx === 0 ? "text-csv-preview" : undefined}
                  style={[styles.csvPreviewText, { color: t.textPrimary }]}
                >
                  {line}
                </Text>
              ))}
            </View>
            {csvResult ? (
              <PrimaryButton
                testID="btn-share-csv"
                label="Chia sẻ CSV"
                icon="share-outline"
                onPress={() => void shareTransactionsCsv(csvResult)}
              />
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal
        visible={lockModalVisible}
        animationType="slide"
        onRequestClose={() => setLockModalVisible(false)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: t.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.textPrimary }]}>Thiết lập mã PIN</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đóng thiết lập PIN"
              onPress={() => setLockModalVisible(false)}
              style={styles.iconBtn}
            >
              <Ionicons name="close" size={24} color={t.textPrimary} />
            </Pressable>
          </View>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={styles.modalSafe}
          >
            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
              <FormField
                testID="input-setup-lock-pin"
                label="Mã PIN (4-12 chữ số, khuyến nghị 6 số)"
                value={lockPinInput}
                onChangeText={setLockPinInput}
                placeholder="123456"
                secureTextEntry
                keyboardType="number-pad"
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
                error={lockError}
              />
              <Text style={[styles.label, { color: t.textSecondary }]}>Tự khóa khi ra nền</Text>
              <View style={styles.chipRow}>
                {LOCK_TIMEOUT_OPTIONS.map((opt) => {
                  const active = lockTimeoutInput === opt.ms;
                  return (
                    <Pressable
                      key={opt.ms}
                      accessibilityRole="button"
                      onPress={() => setLockTimeoutInput(opt.ms)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? t.accent : t.surfaceMuted,
                          borderColor: active ? t.accent : t.border,
                        },
                      ]}
                    >
                      <Text style={{ color: active ? "#FFFFFF" : t.textPrimary }}>{opt.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <PrimaryButton
                testID="btn-confirm-enable-lock"
                label="Bật khóa ứng dụng"
                icon="lock-closed-outline"
                onPress={() => void handleEnableLock()}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

      <Modal
        visible={deleteModalVisible}
        animationType="slide"
        onRequestClose={() => {
          setDeletePassword("");
          setDeleteModalVisible(false);
        }}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: t.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.expense }]}>Xác nhận xóa tài khoản</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đóng xác nhận xóa"
              onPress={() => {
                setDeletePassword("");
                setDeleteModalVisible(false);
              }}
              style={styles.iconBtn}
            >
              <Ionicons name="close" size={24} color={t.textPrimary} />
            </Pressable>
          </View>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={styles.modalSafe}
          >
            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={{ color: t.textPrimary, fontSize: 15 }}>
                Tài khoản {syncUserEmail} và toàn bộ ví, danh mục, giao dịch, ngân sách trên máy chủ
                cùng thiết bị này sẽ bị xóa vĩnh viễn.
              </Text>
              <FormField
                testID="input-delete-account-password"
                label="Mật khẩu hiện tại"
                value={deletePassword}
                onChangeText={setDeletePassword}
                placeholder="Nhập mật khẩu để xác nhận"
                secureTextEntry
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
                error={deleteError}
              />
              <PrimaryButton
                testID="btn-confirm-delete-account"
                label={deleteBusy ? "Đang xóa..." : "Xác nhận xóa vĩnh viễn"}
                variant="danger"
                disabled={deleteBusy}
                onPress={() => void handleConfirmDeleteAccount()}
              />
              <PrimaryButton
                label="Hủy"
                variant="secondary"
                disabled={deleteBusy}
                onPress={() => {
                  setDeletePassword("");
                  setDeleteModalVisible(false);
                }}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 16, fontWeight: "700" },
  meta: { fontSize: 12, fontVariant: ["tabular-nums"] },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: "center",
  },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  catLabel: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 12, height: 12, borderRadius: 6 },
  rootName: { fontSize: 15, fontWeight: "700" },
  actions: { flexDirection: "row", alignItems: "center" },
  iconBtn: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  childRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingTop: spacing.xs,
    marginTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  modalSafe: { flex: 1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: { fontSize: 18, fontWeight: "700" },
  modalBody: { padding: spacing.lg, gap: spacing.md },
  label: { fontSize: 13, fontWeight: "600" },
  colorSwatch: { width: 44, height: 44, borderRadius: 22 },
  authBox: { gap: spacing.sm, marginTop: spacing.xs },
  failedRow: {
    gap: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  failedInfo: { gap: 2 },
  csvPreviewBox: {
    borderWidth: 1,
    borderRadius: radius.sm,
    padding: spacing.md,
  },
  csvPreviewText: { fontSize: 12, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
});
