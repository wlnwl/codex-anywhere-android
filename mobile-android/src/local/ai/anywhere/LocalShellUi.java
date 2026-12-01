package local.ai.anywhere;

import android.app.Activity;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputFilter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.LinkedHashSet;
import java.util.Locale;

/** Local execution and explicit confirmation of commands requested by the selected computer. */
final class LocalShellUi {
    interface Sender { String send(String action, JSONObject payload); }

    static final String ENABLE = "phone.shell.enable";
    static final String REQUEST = "phone.shell.request";
    static final String CANCEL = "phone.shell.cancel";
    private static final String DISABLE = "phone.shell.disable";
    private static final String RESULT = "phone.shell.result";
    private static final int MAX_APPROVAL_MS = 45_000;
    private static final int MAX_REMEMBERED_REQUESTS = 64;

    private final Activity activity;
    private final DialogUi ui;
    private final Sender sender;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final LinkedHashSet<String> seenRequests = new LinkedHashSet<>();
    private final Runnable expireApproval = () -> rejectPending("Approval expired on the phone.");
    private DialogUi.Sheet sheet;
    private DialogUi.Sheet approval;
    private EditText command;
    private LinearLayout rootControl;
    private LinearLayout remoteControl;
    private TextView status;
    private TextView output;
    private LocalShell.Execution active;
    private boolean rootEnabled;
    private boolean remoteEnabled;
    private boolean foreground = true;
    private String enableRequestId;
    private RemoteRequest pendingApproval;
    private RemoteRequest remoteExecution;

    LocalShellUi(Activity activity, DialogUi ui, Sender sender) {
        this.activity = activity;
        this.ui = ui;
        this.sender = sender;
    }

    void open() {
        if (sheet != null || activity.isFinishing() || activity.isDestroyed()) return;
        rootEnabled = false;
        DialogUi.Sheet current = ui.create("本机", "手机 Shell", "命令在这台 Android 手机上执行。");
        sheet = current;
        current.dialog.setOnDismissListener(dialog -> {
            if (sheet != current) return;
            clearSheet();
        });

        rootControl = new LinearLayout(activity);
        rootControl.setOrientation(LinearLayout.VERTICAL);
        current.content.addView(rootControl);
        renderRootControl();
        remoteControl = new LinearLayout(activity);
        remoteControl.setOrientation(LinearLayout.VERTICAL);
        current.content.addView(remoteControl);
        renderRemoteControl();

        current.content.addView(ui.label("命令"));
        command = ui.field("例如 id", "", true);
        command.setTypeface(Typeface.MONOSPACE);
        command.setFilters(new InputFilter[]{new InputFilter.LengthFilter(LocalShell.MAX_COMMAND_LENGTH)});
        current.content.addView(command);

        status = ui.label(active == null ? "" : "正在结束上一条命令…");
        status.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
        current.content.addView(status);
        output = ui.label("");
        output.setTypeface(Typeface.MONOSPACE);
        output.setTextIsSelectable(true);
        current.content.addView(output);

        current.setPrimary("执行", this::runCommand);
        renderButtons();
        current.show();
    }

    void close() {
        DialogUi.Sheet current = sheet;
        clearSheet();
        if (current != null) current.dismiss();
    }

    void setForeground(boolean value) {
        foreground = value;
        if (!value) rejectPending("Phone Shell moved to the background.");
    }

    void disconnect(boolean canSendDisable) {
        revokeRemote(canSendDisable);
    }

    void handleResponse(String requestId, boolean ok) {
        if (enableRequestId == null || !enableRequestId.equals(requestId)) return;
        enableRequestId = null;
        remoteEnabled = ok && sheet != null && sheet.dialog.isShowing();
        renderRemoteControl();
        if (sheet != null && !ok) sheet.setError("无法允许 Codex 请求，请确认已连接电脑且连接器已更新。");
    }

    void handleRemoteEvent(String event, JSONObject payload) {
        if (payload == null) return;
        String id = payload.optString("requestId", "");
        if (!id.matches("[A-Za-z0-9_-]{1,128}")) return;
        if (CANCEL.equals(event)) {
            remember(id);
            if (pendingApproval != null && id.equals(pendingApproval.id)) detachApproval();
            if (remoteExecution != null && id.equals(remoteExecution.id)) cancelRemoteExecution();
            return;
        }
        if (!REQUEST.equals(event) || !remember(id)) return;
        if (!canAcceptRemote()) {
            reportResult(id, "rejected", -1, "Phone Shell is not accepting requests.", false);
            return;
        }
        if (active != null || pendingApproval != null) {
            reportResult(id, "rejected", -1, "Phone Shell is busy.", false);
            return;
        }
        Object commandValue = payload.opt("command");
        Object rootValue = payload.opt("root");
        long timeout = payload.optLong("timeoutMs", -1);
        long approvalMs = payload.optLong("approvalMs", -1);
        if (!(commandValue instanceof String) || !(rootValue instanceof Boolean)
                || approvalMs <= 0 || approvalMs > MAX_APPROVAL_MS) {
            reportResult(id, "rejected", -1, "Invalid phone shell request.", false);
            return;
        }
        String requested = (String) commandValue;
        boolean root = (Boolean) rootValue;
        LocalShell.Execution execution;
        try { execution = LocalShell.command(requested, root, timeout); }
        catch (IllegalArgumentException error) {
            reportResult(id, "rejected", -1, "Invalid phone shell request.", false);
            return;
        }
        RemoteRequest remote = new RemoteRequest(id, execution, SystemClock.elapsedRealtime() + approvalMs);
        pendingApproval = remote;
        DialogUi.Sheet prompt = ui.create("Codex 请求", root ? "以 Root 执行命令？" : "执行手机命令？",
                root ? "命令将以手机 Root 权限运行。" : "命令以本 App 的权限启动，也可调用手机已授予 App 的 su。");
        approval = prompt;
        TextView code = ui.label(visibleCommand(requested));
        code.setTypeface(Typeface.MONOSPACE);
        code.setTextIsSelectable(true);
        prompt.content.addView(code);
        prompt.setSecondary("拒绝", () -> rejectPending("Rejected on the phone."));
        prompt.setPrimary(root ? "以 Root 执行" : "执行", () -> approve(remote));
        prompt.dialog.setOnDismissListener(dialog -> {
            if (approval == prompt) rejectPending("Approval closed on the phone.");
        });
        prompt.show();
        handler.postDelayed(expireApproval, approvalMs);
    }

    private void clearSheet() {
        revokeRemote(true);
        sheet = null;
        command = null;
        rootControl = null;
        remoteControl = null;
        status = null;
        output = null;
        rootEnabled = false;
        if (active != null) active.cancel();
    }

    private void renderRemoteControl() {
        if (remoteControl == null) return;
        remoteControl.removeAllViews();
        if (enableRequestId != null) {
            remoteControl.addView(ui.label("正在连接 Codex 请求…"));
            return;
        }
        remoteControl.addView(remoteEnabled
                ? ui.actionLink("停止接收 Codex 请求", "每条命令仍需在手机上确认。", () -> revokeRemote(true))
                : ui.actionLink("允许 Codex 请求", "在面板打开时接收所选电脑的请求。", this::enableRemote));
    }

    private void enableRemote() {
        if (sheet == null || !foreground || enableRequestId != null || remoteEnabled) return;
        sheet.setError("");
        String label = Build.MODEL == null ? "" : Build.MODEL.trim();
        try {
            enableRequestId = sender.send(ENABLE, new JSONObject().put("label",
                    label.isEmpty() ? "Android 手机" : label.substring(0, Math.min(64, label.length()))));
        } catch (JSONException | RuntimeException ignored) {
            enableRequestId = null;
        }
        if (enableRequestId == null) sheet.setError("请先连接运行 Codex 的电脑。");
        renderRemoteControl();
    }

    private void revokeRemote(boolean notify) {
        boolean registered = remoteEnabled || enableRequestId != null;
        remoteEnabled = false;
        enableRequestId = null;
        if (notify) rejectPending("Phone Shell stopped accepting requests.");
        else detachApproval();
        cancelRemoteExecution();
        if (notify && registered) sendQuietly(DISABLE, new JSONObject());
        renderRemoteControl();
    }

    private boolean canAcceptRemote() {
        return remoteEnabled && foreground && sheet != null && sheet.dialog.isShowing()
                && !activity.isFinishing() && !activity.isDestroyed();
    }

    private boolean remember(String id) {
        if (!seenRequests.add(id)) return false;
        if (seenRequests.size() > MAX_REMEMBERED_REQUESTS) seenRequests.remove(seenRequests.iterator().next());
        return true;
    }

    private RemoteRequest detachApproval() {
        handler.removeCallbacks(expireApproval);
        RemoteRequest request = pendingApproval;
        pendingApproval = null;
        DialogUi.Sheet prompt = approval;
        approval = null;
        if (prompt != null) prompt.dismiss();
        return request;
    }

    private void rejectPending(String message) {
        RemoteRequest request = detachApproval();
        if (request != null) reportResult(request.id, "rejected", -1, message, false);
    }

    private void approve(RemoteRequest request) {
        if (pendingApproval != request) return;
        if (!canAcceptRemote() || active != null || SystemClock.elapsedRealtime() >= request.expiresAt) {
            rejectPending("Phone Shell is unavailable or approval expired.");
            return;
        }
        detachApproval();
        remoteExecution = request;
        start(request.execution, false);
    }

    private void cancelRemoteExecution() {
        if (remoteExecution == null) return;
        remoteExecution.execution.cancel();
        remoteExecution = null;
    }

    private void reportResult(String id, String state, int code, String text, boolean truncated) {
        try {
            JSONObject payload = new JSONObject().put("requestId", id).put("status", state)
                    .put("exitCode", code < 0 ? JSONObject.NULL : code).put("output", text).put("truncated", truncated);
            sendQuietly(RESULT, payload);
        } catch (JSONException ignored) { /* All fields are bounded fixed JSON types. */ }
    }

    private void sendQuietly(String action, JSONObject payload) {
        try { sender.send(action, payload); }
        catch (RuntimeException ignored) { /* The selected connection is no longer available. */ }
    }

    private static String visibleCommand(String command) {
        StringBuilder visible = new StringBuilder(command.length());
        for (int i = 0; i < command.length(); i++) {
            char c = command.charAt(i);
            if (c != '\n' && (Character.isISOControl(c) || Character.getType(c) == Character.FORMAT)) {
                visible.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
            } else visible.append(c);
        }
        return visible.toString();
    }

    private void renderRootControl() {
        rootControl.removeAllViews();
        rootControl.addView(rootEnabled
                ? ui.actionLink("关闭 Root", "当前面板已启用 Root。", this::toggleRoot)
                : ui.actionLink("请求 Root 权限", "由手机上已有的 su 管理器授权。", this::toggleRoot));
    }

    private void toggleRoot() {
        if (sheet == null || active != null || pendingApproval != null) return;
        if (rootEnabled) {
            rootEnabled = false;
            sheet.setError("");
            status.setText("已恢复普通权限。");
            renderRootControl();
            return;
        }
        start(LocalShell.probeRoot(), true);
    }

    private void runCommand() {
        if (sheet == null || active != null) return;
        try {
            if (pendingApproval != null) return;
            start(LocalShell.command(command.getText().toString(), rootEnabled, LocalShell.COMMAND_TIMEOUT_MS), false);
        } catch (IllegalArgumentException error) {
            sheet.setError("请输入有效的 Shell 命令。");
        }
    }

    private void start(LocalShell.Execution execution, boolean probing) {
        DialogUi.Sheet current = sheet;
        active = execution;
        current.setError("");
        status.setText(probing ? "等待手机上的 Root 授权…" : "正在执行…");
        if (!probing) output.setText("");
        renderButtons();
        Thread worker = new Thread(() -> {
            LocalShell.Result result = execution.run();
            activity.runOnUiThread(() -> complete(current, execution, probing, result));
        }, "aianywhere-phone-shell");
        worker.setDaemon(true);
        worker.start();
    }

    private void renderButtons() {
        if (active == null) {
            sheet.setSecondary("关闭", sheet::dismiss);
            sheet.setBusy(false, "");
        } else {
            sheet.setSecondary("取消执行", () -> {
                if (active != null) active.cancel();
                status.setText("正在结束本次执行…");
            });
            sheet.setBusy(true, "运行中…");
        }
    }

    private void complete(DialogUi.Sheet origin, LocalShell.Execution execution, boolean probing, LocalShell.Result result) {
        if (active != execution) return;
        active = null;
        if (remoteExecution != null && remoteExecution.execution == execution) {
            RemoteRequest request = remoteExecution;
            remoteExecution = null;
            String output = result.output.isEmpty() && result.status != LocalShell.Status.EXITED
                    ? commandStatus(result) : result.output;
            reportResult(request.id, result.status == LocalShell.Status.EXITED ? "completed" : "failed",
                    result.exitCode, output, result.truncated);
        }
        if (sheet == null) return;
        renderButtons();
        if (sheet != origin) {
            status.setText("");
            return;
        }
        if (probing) {
            rootEnabled = result.hasRoot();
            renderRootControl();
            status.setText(rootEnabled ? "Root 授权已确认。" : "仍使用普通权限。");
            if (!rootEnabled) sheet.setError(probeFailure(result.status));
            return;
        }
        status.setText(commandStatus(result));
        String text = result.output.isEmpty() ? "没有命令输出。" : result.output;
        output.setText(result.truncated ? text + "\n[输出已截断]" : text);
    }

    private static String probeFailure(LocalShell.Status status) {
        switch (status) {
            case START_FAILED: return "无法启动 su，请确认手机上的 Root 管理器可用。";
            case TIMED_OUT: return "等待 Root 授权超时。";
            case CANCELLED: return "已取消 Root 授权检查。";
            default: return "未取得 Root 权限，请在手机上的 Root 管理器中确认授权。";
        }
    }

    private static String commandStatus(LocalShell.Result result) {
        switch (result.status) {
            case START_FAILED: return "无法启动 Shell。";
            case TIMED_OUT: return "命令超时，已结束等待。";
            case CANCELLED: return "已取消等待。";
            default: return "退出码 " + result.exitCode;
        }
    }

    private static final class RemoteRequest {
        final String id;
        final LocalShell.Execution execution;
        final long expiresAt;

        RemoteRequest(String id, LocalShell.Execution execution, long expiresAt) {
            this.id = id;
            this.execution = execution;
            this.expiresAt = expiresAt;
        }
    }
}
