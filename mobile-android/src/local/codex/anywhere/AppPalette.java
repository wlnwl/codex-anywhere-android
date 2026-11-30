package local.codex.anywhere;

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
        canvasStart = day ? 0xfff9f8fc : 0xff15151c;
        canvasEnd = day ? 0xfff6f5fa : 0xff13131a;
        text = day ? 0xff242332 : 0xfff0eef7;
        muted = day ? 0xff58566b : 0xffb2aec3;
        hint = day ? 0xff656176 : 0xffa09bb1;
        accent = day ? 0xff623c9e : 0xffd1baff;
        onAccent = day ? 0xffffffff : 0xff242030;
        border = day ? 0xffd9d4e5 : 0xff393546;
        softBorder = day ? 0x252e214b : 0x32b4a6d5;
        statusSurface = day ? 0xffefedf5 : 0xff201e2a;
        buttonSurface = day ? 0xfff0edf7 : 0xff262331;
        headerButtonSurface = day ? 0xffece4f8 : 0xff352a47;
        headerButtonBorder = day ? 0xff88749f : 0xff82739b;
        inputSurface = day ? 0xffffffff : 0xff1c1a24;
        focusedSurface = day ? 0xfff8f5fd : 0xff242030;
        cardSurface = day ? 0xffffffff : 0xff211f2a;
        selectedSurface = day ? 0xffeae2f8 : 0xff322742;
        selectedMuted = day ? 0xff5b4875 : 0xffd2c3e9;
        dialogStart = day ? 0xffffffff : 0xff282533;
        dialogEnd = day ? 0xfffaf9fd : 0xff211e2b;
        sidebarSurface = day ? 0xfffdfcff : 0xff1d1b26;
        indicatorOutline = day ? 0xff7a7489 : 0xff817992;
        ripple = day ? 0x2b623c9e : 0x2bd1baff;
        highlight = day ? 0x3d623c9e : 0x55d1baff;
        error = day ? 0xff90293d : 0xffedb5bd;
        errorSurface = day ? 0xfff9e5eb : 0x303d263b;
        errorBorder = day ? 0xffe9b9c6 : 0x604f3c54;
        online = day ? 0xff237657 : 0xff8bd7b3;
        connecting = day ? 0xff956319 : 0xffedc577;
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
