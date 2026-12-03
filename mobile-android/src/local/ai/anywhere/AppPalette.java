package local.ai.anywhere;

import android.content.Context;
import android.view.View;
import android.view.Window;

/** Shared day and night colors for the native app. */
final class AppPalette {
    static final AppPalette DAY = new AppPalette(true);
    static final AppPalette NIGHT = new AppPalette(false);
    private static final String PREFERENCES = "appearance";
    private static final String DAY_MODE = "day_mode";

    final boolean day;
    final int canvasStart, canvasEnd, text, muted, hint, accent, onAccent;
    final int border, softBorder, statusSurface, buttonSurface;
    final int headerButtonSurface, headerButtonBorder;
    final int inputSurface, focusedSurface, cardSurface, selectedSurface, selectedMuted;
    final int dialogStart, dialogEnd, sidebarSurface, indicatorOutline;
    final int ripple, highlight, error, errorSurface, errorBorder;
    final int online, connecting;

    private AppPalette(boolean day) {
        this.day = day;
        canvasStart = day ? 0xfff6f8fc : 0xff090b10;
        canvasEnd = day ? 0xfff1f5fb : 0xff0c1018;
        text = day ? 0xff0f172a : 0xfff1f5f9;
        muted = day ? 0xff526077 : 0xff94a3b8;
        hint = day ? 0xff64748b : 0xff64748b;
        accent = day ? 0xff4f46e5 : 0xff818cf8;
        onAccent = day ? 0xffffffff : 0xff0b0e16;
        border = day ? 0xffd7dfec : 0xff232b3e;
        softBorder = day ? 0x1a0f172a : 0x1affffff;
        statusSurface = day ? 0xffeef2ff : 0xff131826;
        buttonSurface = day ? 0xffeef2ff : 0xff182032;
        headerButtonSurface = day ? 0xffe0e7ff : 0xff1c2438;
        headerButtonBorder = day ? 0xffa5b4fc : 0xff3b486b;
        inputSurface = day ? 0xffffffff : 0xff121723;
        focusedSurface = day ? 0xfff5f7ff : 0xff192136;
        cardSurface = day ? 0xffffffff : 0xff141926;
        selectedSurface = day ? 0xffe0e7ff : 0xff1e2545;
        selectedMuted = day ? 0xff4338ca : 0xffa5b4fc;
        dialogStart = day ? 0xffffffff : 0xff151b29;
        dialogEnd = day ? 0xfff6f8fc : 0xff0f1420;
        sidebarSurface = day ? 0xfff4f6fb : 0xff0b0e16;
        indicatorOutline = day ? 0xff94a3b8 : 0xff475569;
        ripple = day ? 0x264f46e5 : 0x2b6366f1;
        highlight = day ? 0x384f46e5 : 0x4d6366f1;
        error = day ? 0xffdc2626 : 0xfffb7185;
        errorSurface = day ? 0xfffef2f2 : 0x304c1d28;
        errorBorder = day ? 0xfffecaca : 0x609f1239;
        online = day ? 0xff059669 : 0xff10b981;
        connecting = day ? 0xffd97706 : 0xfff59e0b;
    }

    static AppPalette read(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                .getBoolean(DAY_MODE, false) ? DAY : NIGHT;
    }

    void save(Context context) {
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                .edit().putBoolean(DAY_MODE, day).apply();
    }

    @SuppressWarnings("deprecation")
    void applySystemBars(Window window) {
        window.setStatusBarColor(canvasStart);
        window.setNavigationBarColor(canvasEnd);
        View decor = window.getDecorView();
        int lightBars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        int flags = decor.getSystemUiVisibility() & ~lightBars;
        decor.setSystemUiVisibility(day ? flags | lightBars : flags);
    }
}
