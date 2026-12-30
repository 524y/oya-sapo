package app.oyasapo.uidump;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

/**
 * 表示中のすべてのウィンドウの要素を、uiautomator dump と同じ形式の XML で標準出力に書き込む。
 *
 * <p>uiautomator dump は、画面の変化が1秒間止まるまで待つ。通話の経過時間のように毎秒更新される表示がある間は、
 * 待機が終わらずに失敗する。このプログラムは、画面の変化が止まるのを待たない。
 */
public final class Main {
    private static final long TIMEOUT_MS = 5_000;

    private Main() {}

    public static void main(String[] args) {
        int status = 0;
        try {
            System.out.write(dump().getBytes(StandardCharsets.UTF_8));
        } catch (Throwable error) {
            error.printStackTrace(new PrintStream(System.out, true));
            status = 1;
        }
        System.out.flush();
        System.exit(status);
    }

    private static String dump() throws Exception {
        // 端末の uiautomator コマンドが使用するクラス。公開されている SDK には含まれない。
        Class<?> type = Class.forName("com.android.uiautomator.core.UiAutomationShellWrapper");
        Object wrapper = type.getConstructor().newInstance();
        type.getMethod("connect").invoke(wrapper);
        try {
            UiAutomation automation = (UiAutomation) type.getMethod("getUiAutomation").invoke(wrapper);
            AccessibilityServiceInfo info = automation.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                    | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
                    | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            automation.setServiceInfo(info);
            // 接続の直後は、ウィンドウの一覧が空の場合がある。
            long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
            do {
                StringBuilder nodes = new StringBuilder();
                for (AccessibilityWindowInfo window : automation.getWindows()) {
                    AccessibilityNodeInfo root = window.getRoot();
                    if (root == null) continue;
                    Rect area = new Rect();
                    window.getBoundsInScreen(area);
                    append(nodes, root, area);
                }
                if (nodes.length() > 0) return "<hierarchy>" + nodes + "</hierarchy>\n";
                SystemClock.sleep(100);
            } while (SystemClock.uptimeMillis() < deadline);
            throw new IllegalStateException("no windows");
        } finally {
            type.getMethod("disconnect").invoke(wrapper);
        }
    }

    private static void append(StringBuilder out, AccessibilityNodeInfo node, Rect area) {
        if (!node.isVisibleToUser()) return;
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        // ウィンドウの外にある要素は、試験スクリプトが除外できるように、大きさを 0 にする。
        if (!bounds.intersect(area)) bounds.setEmpty();
        out.append("<node");
        attribute(out, "text", node.getText());
        attribute(out, "resource-id", node.getViewIdResourceName());
        attribute(out, "class", node.getClassName());
        attribute(out, "package", node.getPackageName());
        attribute(out, "content-desc", node.getContentDescription());
        attribute(out, "enabled", String.valueOf(node.isEnabled()));
        attribute(out, "bounds", bounds.toShortString());
        out.append('>');
        for (int i = 0; i < node.getChildCount(); i++) {
            // 取得している間に消えた要素は null になる。
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) append(out, child, area);
        }
        out.append("</node>");
    }

    private static void attribute(StringBuilder out, String name, CharSequence value) {
        out.append(' ').append(name).append("=\"");
        for (int i = 0; value != null && i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == '&' || c == '<' || c == '>' || c == '"' || c < ' ') out.append("&#").append((int) c).append(';');
            else out.append(c);
        }
        out.append('"');
    }
}
