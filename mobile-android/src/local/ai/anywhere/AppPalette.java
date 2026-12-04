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
    final int userBubble, assistantBubble;
    final int border, softBorder, statusSurface, buttonSurface;
    final int headerButtonSurface, headerButtonBorder;
    final int inputSurface, focusedSurface, cardSurface, selectedSurface, selectedMuted;
    final int dialogStart, dialogEnd, sidebarSurface, indicatorOutline;
    final int ripple, highlight, error, errorSurface, errorBorder;
    final int online, connecting;

    private AppPalette(boolean day) {
        this.day = day;
        canvasStart = day ? 0xfff2f2f7 : 0xff000000;
        canvasEnd = day ? 0xfff2f2f7 : 0xff0b0b0d;
        text = day ? 0xff1d1d1f : 0xfff5f5f7;
        muted = day ? 0xff6e6e73 : 0xff98989d;
        hint = day ? 0xff8e8e93 : 0xff636366;
        accent = day ? 0xff007aff : 0xff0a84ff;
        onAccent = 0xffffffff;
        userBubble = day ? 0xff007aff : 0xff0a84ff;
        assistantBubble = day ? 0xffffffff : 0xff1c1c1e;
        border = day ? 0x243c3c43 : 0x26ffffff;
        softBorder = day ? 0x143c3c43 : 0x16ffffff;
        statusSurface = day ? 0xffe5e5ea : 0xff1c1c1e;
        buttonSurface = day ? 0xffe5e5ea : 0xff2c2c2e;
        headerButtonSurface = day ? 0xffffffff : 0xff1c1c1e;
        headerButtonBorder = day ? 0x1a3c3c43 : 0x1fffffff;
        inputSurface = day ? 0xffffffff : 0xff1c1c1e;
        focusedSurface = day ? 0xffffffff : 0xff242426;
        cardSurface = day ? 0xffffffff : 0xff1c1c1e;
        selectedSurface = day ? 0x1a007aff : 0x290a84ff;
        selectedMuted = day ? 0xff0062cc : 0xff64d2ff;
        dialogStart = day ? 0xfff9f9fb : 0xff1c1c1e;
        dialogEnd = day ? 0xfff2f2f7 : 0xff161618;
        sidebarSurface = day ? 0xfff2f2f7 : 0xff141416;
        indicatorOutline = day ? 0xffaeaeb2 : 0xff48484a;
        ripple = day ? 0x1f007aff : 0x290a84ff;
        highlight = day ? 0x33007aff : 0x400a84ff;
        error = day ? 0xffd70015 : 0xffff453a;
        errorSurface = day ? 0xfffff2f1 : 0x2eff453a;
        errorBorder = day ? 0x40ff3b30 : 0x52ff453a;
        online = day ? 0xff248a3d : 0xff30d158;
        connecting = day ? 0xffc93400 : 0xffff9f0a;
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
