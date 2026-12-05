package local.ai.anywhere;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.Dialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Build;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.ViewPropertyAnimator;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.animation.PathInterpolator;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Shared native popup surfaces; owns presentation only, never requests or credentials. */
final class DialogUi {
    private static final PathInterpolator MODAL_ENTER = new PathInterpolator(.23f, 1f, .32f, 1f);
    private static final PathInterpolator SHEET_ENTER = new PathInterpolator(.32f, .72f, 0f, 1f);
    private final Activity activity;
    private AppPalette palette;

    DialogUi(Activity activity, AppPalette palette) {
        this.activity = activity;
        this.palette = palette;
    }

    void setPalette(AppPalette palette) {
        this.palette = palette;
    }

    int accentColor() {
        return palette.accent;
    }

    Sheet create(String eyebrow, String title, String description) {
        return new Sheet(eyebrow, title, description);
    }

    int dp(float value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    TextView label(String value) {
        TextView label = text(value, 12, palette.muted);
        label.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.bottomMargin = dp(8);
        label.setLayoutParams(layout);
        return label;
    }

    EditText field(String hint, String value, boolean multi) {
        EditText input = new EditText(activity);
        input.setTextColor(palette.text);
        input.setHintTextColor(palette.hint);
        input.setTextSize(15);
        input.setHighlightColor(palette.highlight);
        input.setPadding(dp(14), dp(13), dp(14), dp(13));
        input.setMinHeight(dp(52));
        input.setSingleLine(!multi);
        input.setGravity(multi ? Gravity.TOP | Gravity.START : Gravity.CENTER_VERTICAL | Gravity.START);
        input.setInputType(InputType.TYPE_CLASS_TEXT | (multi
                ? InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                : InputType.TYPE_TEXT_VARIATION_URI));
        if (multi) {
            input.setMinLines(2);
            input.setMaxLines(4);
        }
        input.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        StateListDrawable background = new StateListDrawable();
        background.addState(new int[]{android.R.attr.state_focused}, rounded(palette.focusedSurface, palette.accent, 14));
        background.addState(new int[]{}, rounded(palette.inputSurface, palette.border, 14));
        input.setBackground(background);
        if (Build.VERSION.SDK_INT >= 29) {
            GradientDrawable cursor = rounded(palette.accent, Color.TRANSPARENT, 1);
            cursor.setSize(dp(2), dp(24));
            input.setTextCursorDrawable(cursor);
        }
        input.setHint(hint == null ? "" : hint);
        input.setText(value == null ? "" : value);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.bottomMargin = dp(16);
        input.setLayoutParams(layout);
        return input;
    }

    View actionCard(String title, String subtitle, boolean selected, Runnable action) {
        boolean hasDetail = subtitle != null && !subtitle.isEmpty();
        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setPadding(dp(14), dp(12), dp(14), dp(12));
        card.setMinimumHeight(dp(hasDetail ? 66 : 48));
        card.setSelected(selected);
        card.setBackground(ripple(rounded(selected ? palette.selectedSurface : palette.cardSurface,
                selected ? palette.accent : palette.softBorder, 14), 14));
        LinearLayout.LayoutParams cardLayout = new LinearLayout.LayoutParams(-1, -2);
        cardLayout.bottomMargin = dp(8);
        card.setLayoutParams(cardLayout);

        LinearLayout copy = new LinearLayout(activity);
        copy.setOrientation(LinearLayout.VERTICAL);
        TextView heading = text(title, 15, palette.text);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        heading.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        copy.addView(heading, new LinearLayout.LayoutParams(-1, -2));
        if (hasDetail) {
            TextView detail = text(subtitle, 13, selected ? palette.selectedMuted : palette.muted);
            detail.setLineSpacing(dp(3), 1f);
            detail.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            LinearLayout.LayoutParams detailLayout = new LinearLayout.LayoutParams(-1, -2);
            detailLayout.topMargin = dp(4);
            copy.addView(detail, detailLayout);
        }
        card.addView(copy, new LinearLayout.LayoutParams(0, -2, 1f));
        TextView check = text(selected ? "✓" : "", 14, palette.onAccent);
        check.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        check.setGravity(Gravity.CENTER);
        GradientDrawable circle = rounded(selected ? palette.accent : Color.TRANSPARENT,
                selected ? palette.accent : palette.indicatorOutline, 100);
        check.setBackground(circle);
        check.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams checkLayout = new LinearLayout.LayoutParams(dp(23), dp(23));
        checkLayout.setMarginStart(dp(12));
        card.addView(check, checkLayout);

        card.setContentDescription(title + (hasDetail ? "，" + subtitle : ""));
        card.setFocusable(true);
        card.setOnClickListener(view -> {
            if (action != null) action.run();
        });
        card.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName("android.widget.RadioButton");
                info.setCheckable(true);
                info.setChecked(selected);
            }
        });
        return card;
    }

    View actionLink(String title, String subtitle, Runnable action) {
        LinearLayout card = (LinearLayout) actionCard(title, subtitle, false, action);
        TextView trailing = (TextView) card.getChildAt(1);
        trailing.setText("›");
        trailing.setTextSize(21);
        trailing.setTextColor(palette.accent);
        trailing.setBackground(null);
        card.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName("android.widget.Button");
                info.setCheckable(false);
            }
        });
        return card;
    }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(activity);
        view.setText(value == null ? "" : value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setIncludeFontPadding(false);
        return view;
    }

    private GradientDrawable rounded(int fill, int stroke, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(fill);
        background.setCornerRadius(dp(radius));
        if (stroke != Color.TRANSPARENT) background.setStroke(dp(1), stroke);
        return background;
    }

    private Drawable ripple(Drawable content, int radius) {
        return new RippleDrawable(ColorStateList.valueOf(palette.ripple), content,
                rounded(Color.WHITE, Color.TRANSPARENT, radius));
    }

    private Button footerButton(boolean primary) {
        Button button = new Button(activity);
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setTextColor(primary ? palette.onAccent : palette.text);
        button.setMinHeight(dp(50));
        button.setMinimumHeight(dp(50));
        button.setMinimumWidth(0);
        button.setPadding(dp(16), dp(10), dp(16), dp(10));
        button.setStateListAnimator(null);
        button.setBackground(ripple(rounded(primary ? palette.accent : palette.buttonSurface,
                primary ? palette.accent : Color.TRANSPARENT, 25), 25));
        return button;
    }

    final class Sheet {
        final Dialog dialog;
        final LinearLayout content;
        private final LinearLayout panel;
        private final ScrollView scroller;
        private final View grabber;
        private final TextView error;
        private final LinearLayout footer;
        private final Button primary;
        private final Button secondary;
        private ViewTreeObserver.OnGlobalLayoutListener keyboardWatcher;
        private int lastVisibleHeight;
        private boolean primaryEnabled = true;
        private boolean busy;
        private String primaryTitle = "";

        Sheet(String eyebrow, String title, String description) {
            dialog = new Dialog(activity);
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            dialog.setCanceledOnTouchOutside(true);

            // A wrap-content panel grows with content and shrinks above the keyboard.
            panel = new LinearLayout(activity) {
                @Override protected void onMeasure(int widthSpec, int heightSpec) {
                    int screenHeight = activity.getResources().getDisplayMetrics().heightPixels;
                    int visibleHeight = visibleDialogHeight();
                    int cap = Math.min(screenHeight - dp(48), Math.max(dp(120), visibleHeight - dp(20)));
                    int supplied = View.MeasureSpec.getSize(heightSpec);
                    if (View.MeasureSpec.getMode(heightSpec) != View.MeasureSpec.UNSPECIFIED && supplied > 0) {
                        cap = Math.min(cap, supplied);
                    }
                    super.onMeasure(widthSpec, View.MeasureSpec.makeMeasureSpec(cap, View.MeasureSpec.AT_MOST));
                }
            };
            panel.setOrientation(LinearLayout.VERTICAL);
            panel.setPadding(dp(20), dp(12), dp(20), dp(20));
            panel.setFocusableInTouchMode(true);
            GradientDrawable panelSurface = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                    new int[]{palette.dialogStart, palette.dialogEnd});
            panelSurface.setCornerRadius(dp(28));
            panelSurface.setStroke(dp(1), palette.border);
            panel.setBackground(panelSurface);

            grabber = new View(activity);
            grabber.setBackground(rounded(palette.indicatorOutline, Color.TRANSPARENT, 99));
            grabber.setAlpha(.55f);
            grabber.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            LinearLayout.LayoutParams grabberLayout = new LinearLayout.LayoutParams(dp(36), dp(5));
            grabberLayout.gravity = Gravity.CENTER_HORIZONTAL;
            grabberLayout.bottomMargin = dp(10);
            panel.addView(grabber, grabberLayout);

            LinearLayout header = new LinearLayout(activity);
            header.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout titles = new LinearLayout(activity);
            titles.setOrientation(LinearLayout.VERTICAL);
            if (eyebrow != null && !eyebrow.isEmpty()) {
                TextView small = text(eyebrow, 11, palette.accent);
                small.setLetterSpacing(.04f);
                small.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
                LinearLayout.LayoutParams smallLayout = new LinearLayout.LayoutParams(-1, -2);
                smallLayout.bottomMargin = dp(4);
                titles.addView(small, smallLayout);
            }
            TextView heading = text(title, 21, palette.text);
            heading.setLetterSpacing(-.015f);
            heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            heading.setLineSpacing(dp(2), 1f);
            if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
            titles.addView(heading, new LinearLayout.LayoutParams(-1, -2));
            header.addView(titles, new LinearLayout.LayoutParams(0, -2, 1f));
            Button close = footerButton(false);
            close.setText("×");
            close.setTextSize(22);
            close.setTextColor(palette.muted);
            close.setTypeface(Typeface.DEFAULT, Typeface.NORMAL);
            close.setMinHeight(0);
            close.setMinimumHeight(0);
            close.setPadding(0, 0, 0, dp(1));
            close.setBackground(ripple(rounded(palette.buttonSurface, Color.TRANSPARENT, 22), 22));
            close.setContentDescription("关闭弹窗");
            close.setOnClickListener(view -> dismiss());
            LinearLayout.LayoutParams closeLayout = new LinearLayout.LayoutParams(dp(44), dp(44));
            closeLayout.setMarginStart(dp(12));
            header.addView(close, closeLayout);
            panel.addView(header, new LinearLayout.LayoutParams(-1, -2));

            if (description != null && !description.isEmpty()) {
                TextView descriptionView = text(description, 13, palette.muted);
                descriptionView.setLineSpacing(dp(4), 1f);
                LinearLayout.LayoutParams descriptionLayout = new LinearLayout.LayoutParams(-1, -2);
                descriptionLayout.topMargin = dp(8);
                panel.addView(descriptionView, descriptionLayout);
            }

            scroller = new ScrollView(activity);
            scroller.setFillViewport(false);
            scroller.setClipToPadding(false);
            scroller.setVerticalScrollBarEnabled(false);
            scroller.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
            content = new LinearLayout(activity);
            content.setOrientation(LinearLayout.VERTICAL);
            scroller.addView(content, new ScrollView.LayoutParams(-1, -2));
            LinearLayout.LayoutParams scrollLayout = new LinearLayout.LayoutParams(-1, -2, 1f);
            scrollLayout.topMargin = dp(16);
            panel.addView(scroller, scrollLayout);

            error = text("", 12, palette.error);
            error.setLineSpacing(dp(3), 1f);
            error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            error.setPadding(dp(12), dp(10), dp(12), dp(10));
            error.setBackground(rounded(palette.errorSurface, palette.errorBorder, 12));
            error.setVisibility(View.GONE);
            LinearLayout.LayoutParams errorLayout = new LinearLayout.LayoutParams(-1, -2);
            errorLayout.topMargin = dp(10);
            panel.addView(error, errorLayout);

            footer = new LinearLayout(activity);
            footer.setGravity(Gravity.CENTER_VERTICAL);
            primary = footerButton(true);
            secondary = footerButton(false);
            secondary.setVisibility(View.GONE);
            primary.setVisibility(View.GONE);
            footer.addView(secondary, new LinearLayout.LayoutParams(0, -2, 1f));
            LinearLayout.LayoutParams primaryLayout = new LinearLayout.LayoutParams(0, -2, 1.25f);
            primaryLayout.setMarginStart(dp(10));
            footer.addView(primary, primaryLayout);
            footer.setVisibility(View.GONE);
            LinearLayout.LayoutParams footerLayout = new LinearLayout.LayoutParams(-1, -2);
            footerLayout.topMargin = dp(14);
            panel.addView(footer, footerLayout);
            dialog.setContentView(panel);

            Window window = dialog.getWindow();
            if (window != null) {
                window.setBackgroundDrawableResource(android.R.color.transparent);
                window.setWindowAnimations(0);
                window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                        | WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
                window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
                WindowManager.LayoutParams attributes = window.getAttributes();
                attributes.dimAmount = .58f;
                window.setAttributes(attributes);
            }
        }

        void show() {
            if (activity.isFinishing() || activity.isDestroyed() || dialog.isShowing()) return;
            int screenWidth = activity.getResources().getDisplayMetrics().widthPixels;
            boolean compact = screenWidth < dp(600);
            grabber.setVisibility(compact ? View.VISIBLE : View.GONE);
            panel.setPadding(dp(20), dp(compact ? 10 : 18), dp(20), dp(20));
            Window window = dialog.getWindow();
            if (window != null) {
                window.setLayout(Math.min(screenWidth - dp(24), dp(520)), ViewGroup.LayoutParams.WRAP_CONTENT);
                window.setGravity(compact ? Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL : Gravity.CENTER);
                WindowManager.LayoutParams attributes = window.getAttributes();
                attributes.y = compact ? dp(12) : 0;
                window.setAttributes(attributes);
            }
            // Keep the dialog anchored while it measures and responds to the keyboard.
            boolean animate = ValueAnimator.areAnimatorsEnabled();
            panel.animate().cancel();
            panel.setAlpha(animate ? 0f : 1f);
            panel.setTranslationY(animate && compact ? dp(24) : 0f);
            float initialScale = animate && !compact ? .97f : 1f;
            panel.setScaleX(initialScale);
            panel.setScaleY(initialScale);
            dialog.show();
            attachKeyboardWatcher();
            if (!animate) return;
            ViewPropertyAnimator entrance = panel.animate().alpha(1f)
                    .setDuration(compact ? 240 : 210)
                    .setInterpolator(compact ? SHEET_ENTER : MODAL_ENTER);
            if (compact) entrance.translationY(0f);
            else entrance.scaleX(1f).scaleY(1f);
            entrance.start();
        }

        private int visibleDialogHeight() {
            Window window = dialog.getWindow();
            View decor = window != null ? window.getDecorView() : null;
            View source = decor != null && decor.isAttachedToWindow() ? decor : activity.getWindow().getDecorView();
            Rect visible = new Rect();
            source.getWindowVisibleDisplayFrame(visible);
            int height = visible.height() > 0 ? visible.height() : activity.getResources().getDisplayMetrics().heightPixels;
            if (Build.VERSION.SDK_INT >= 30 && source.isAttachedToWindow()) {
                WindowInsets wi = source.getRootWindowInsets();
                if (wi != null && source.getHeight() > 0) {
                    Insets bars = wi.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                    int insetHeight = source.getHeight() - bars.top - bars.bottom;
                    if (insetHeight > 0) height = Math.min(height, insetHeight);
                }
            }
            return height;
        }

        private void revealFocusedField() {
            View focused = dialog.getCurrentFocus();
            if (focused == null) return;
            ViewParent parent = focused.getParent();
            boolean inScroller = false;
            while (parent != null) {
                if (parent == scroller) { inScroller = true; break; }
                parent = parent.getParent();
            }
            if (!inScroller) return;
            scroller.post(() -> {
                Rect rect = new Rect(0, 0, focused.getWidth(), focused.getHeight());
                focused.requestRectangleOnScreen(rect, false);
            });
        }

        private void attachKeyboardWatcher() {
            Window window = dialog.getWindow();
            if (window == null) return;
            View decor = window.getDecorView();
            lastVisibleHeight = visibleDialogHeight();
            if (keyboardWatcher != null) {
                decor.getViewTreeObserver().removeOnGlobalLayoutListener(keyboardWatcher);
            }
            keyboardWatcher = () -> {
                if (!dialog.isShowing()) {
                    decor.getViewTreeObserver().removeOnGlobalLayoutListener(keyboardWatcher);
                    keyboardWatcher = null;
                    return;
                }
                int next = visibleDialogHeight();
                if (next != lastVisibleHeight) {
                    lastVisibleHeight = next;
                    panel.requestLayout();
                    revealFocusedField();
                }
            };
            decor.getViewTreeObserver().addOnGlobalLayoutListener(keyboardWatcher);
            if (Build.VERSION.SDK_INT >= 30) {
                decor.setOnApplyWindowInsetsListener((view, insets) -> {
                    WindowInsets applied = view.onApplyWindowInsets(insets);
                    panel.requestLayout();
                    revealFocusedField();
                    return applied;
                });
            }
        }

        void dismiss() {
            panel.animate().cancel();
            Window window = dialog.getWindow();
            if (window != null && keyboardWatcher != null) {
                window.getDecorView().getViewTreeObserver().removeOnGlobalLayoutListener(keyboardWatcher);
                keyboardWatcher = null;
            }
            dialog.dismiss();
        }

        void setPrimary(String title, Runnable action) {
            primaryTitle = title;
            if (!busy) primary.setText(title);
            primary.setVisibility(View.VISIBLE);
            primary.setOnClickListener(view -> {
                if (primaryEnabled && !busy && action != null) action.run();
            });
            footer.setVisibility(View.VISIBLE);
            updateFooter();
            setPrimaryEnabled(primaryEnabled);
        }

        void setSecondary(String title, Runnable action) {
            secondary.setText(title);
            secondary.setVisibility(View.VISIBLE);
            secondary.setOnClickListener(view -> {
                if (action != null) action.run();
                else dismiss();
            });
            footer.setVisibility(View.VISIBLE);
            updateFooter();
        }

        void setError(String message) {
            error.setText(message == null ? "" : message);
            error.setVisibility(message == null || message.isEmpty() ? View.GONE : View.VISIBLE);
        }

        void setPrimaryEnabled(boolean enabled) {
            primaryEnabled = enabled;
            primary.setEnabled(enabled && !busy);
            primary.setAlpha(enabled && !busy ? 1f : .55f);
        }

        void setBusy(boolean value, String label) {
            busy = value;
            primary.setText(value && label != null && !label.isEmpty() ? label : primaryTitle);
            setPrimaryEnabled(primaryEnabled);
        }

        private void updateFooter() {
            LinearLayout.LayoutParams primaryLayout = (LinearLayout.LayoutParams) primary.getLayoutParams();
            primaryLayout.setMarginStart(secondary.getVisibility() == View.VISIBLE ? dp(10) : 0);
            primary.setLayoutParams(primaryLayout);
        }
    }
}
