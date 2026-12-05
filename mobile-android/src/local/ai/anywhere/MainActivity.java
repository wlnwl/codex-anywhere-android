package local.ai.anywhere;
import android.app.*;import android.os.*;import android.content.*;import android.webkit.*;import android.widget.*;import android.view.*;import org.json.*;import java.util.*;import java.io.*;
public class MainActivity extends Activity {

 final Handler syncHandler=new Handler(android.os.Looper.getMainLooper());
 final SendLedger sends=new SendLedger();
 final Map<String,Integer> requestGenerations=new HashMap<>();
 final Map<String,String> requestDevices=new HashMap<>();
 List<ConversationHistory.Message> historyMessages=new ArrayList<>();
 ScrollView historyScroll;Button sendButton,modelButton,shellButton;
 String historyRequestId="",historySignature="",conversationTitle="",streamText="",streamTurnId="";
 boolean foreground=true,historyLoaded=false,historyDirty=false,selectingDevice=false,forceHistoryBottom=false;
 boolean relayAuthenticated=false;
 String teamUsername="";
 DialogUi.Sheet teamDialog;
 Dialog deviceSheet;
 AccountUi accounts;
 ModelUi models;
 LocalShellUi phoneShell;
 TaskNotifications notifications;
 TaskNotifications.Target notificationTarget;
 TextView approvalStatus;
 String lastPresenceDevice="", lastPresenceRelay="", approvalStatusRequest="";
 boolean lastPresenceOnline=false;
 private static final long HISTORY_SYNC_INTERVAL_MS=1_000;
 private static final long HISTORY_RETRY_INTERVAL_MS=15_000;
 private static final String DESKTOP_INPUT_PIPE_MISSING="desktop_input_pipe_missing";
 long historyReadStartedAt=0,historyPollAt=0;
 final Runnable historyPoll=()->{historyPollAt=0;readHistory(false);};
 JSONObject permissionConfig;Map<String,String> requestThreads=new HashMap<>();JSONArray sessionCatalog=new JSONArray();Dialog sessionDrawer;LinearLayout sessionRows;Button deviceButton;String scannedPair="";DialogUi popupUi;DialogUi.Sheet connectionDialog;String selectedDeviceId="", connectionServerDraft="", connectionPairDraft="";String pendingPairCredential=null;boolean connectionBusy=false, engineLoaded=false, connectAfterLoad=true;Runnable completeConnection;int connectionAttempt=0;WebView engine; LinearLayout root,body;TextView status;EditText draft;String server,thread="";boolean ready=false;int generation=0;long lastRefresh=0;Map<String,String> pending=new HashMap<>();android.content.SharedPreferences prefs;
 private AppPalette palette;
 private EditText sessionSearch;
 private ScrollView sessionList;
 private Button sessionRefresh;
 private TextView appTitle;
 private Button sessionsButton, moreButton;
 private LinearLayout composer;
 private FrameLayout canvas;
 private Button welcomeAction;
 private DialogUi.Sheet actionsSheet;
 private String displayedDeviceState = "";
 String agentId = "codex", agentLabel = "Codex", agentTierName = "";
 boolean accountControlAvailable = true, connectorAllowFullAccess = false;
 String connectorDefaultPermission = "ask";
 final List<String> allowedRoots = new ArrayList<>();
 JSONObject activeApproval;
 DialogUi.Sheet approvalDialog;
 String promptedApprovalId = "";
 String newSessionRequestId = "", newSessionPendingText = "", newSessionPendingCwd = "";
 private Button secondaryWelcomeAction;

 @Override public void onCreate(Bundle b) {
   super.onCreate(b);
   notifications=new TaskNotifications(this);
   notificationTarget=notifications.readTarget(getIntent());
   palette = AppPalette.read(this);
   popupUi = new DialogUi(this, palette);
   accounts = new AccountUi(this, popupUi, (action, payload) -> {
     if (!ready) throw new IllegalStateException("computer_not_connected");
     return call(action, payload);
   });
   prefs = getPreferences(0);
   selectedDeviceId = prefs.getString("selectedDevice", "");
   thread = prefs.getString("thread:" + selectedDeviceId, "");
   conversationTitle = prefs.getString("title:" + selectedDeviceId, "");
   server=prefs.getString("server","https://youzi6336395.xyz:8443/");

   canvas = new FrameLayout(this);
   root = new LinearLayout(this) {
     @Override protected void onMeasure(int widthSpec, int heightSpec) {
       int width = Math.min(MeasureSpec.getSize(widthSpec), dp(640));
       super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), heightSpec);
     }
   };
   root.setOrientation(LinearLayout.VERTICAL);
   root.setPadding(dp(14), dp(6), dp(14), dp(10));
   root.setClipChildren(false);
   root.setFocusableInTouchMode(true);
   canvas.addView(root, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER_HORIZONTAL));
   if (Build.VERSION.SDK_INT >= 30) {
     canvas.setOnApplyWindowInsetsListener((view, insets) -> {
       android.graphics.Insets pad = insets.getInsets(
           android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.ime() | android.view.WindowInsets.Type.displayCutout());
       view.setPadding(pad.left, pad.top, pad.right, pad.bottom);
       return android.view.WindowInsets.CONSUMED;
     });
   }
   setContentView(canvas);

   appTitle = text("", 19);
   appTitle.setTextIsSelectable(false);
   appTitle.setLetterSpacing(-.015f);
   appTitle.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
   appTitle.setPadding(dp(4), dp(4), dp(4), 0);
   appTitle.setSingleLine();
   appTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
   if (Build.VERSION.SDK_INT >= 28) appTitle.setAccessibilityHeading(true);
   root.addView(appTitle, new LinearLayout.LayoutParams(-1, -2));
   updateConversationHeader();

   LinearLayout bar = new LinearLayout(this);
   bar.setGravity(Gravity.CENTER_VERTICAL);
   sessionsButton = iconButton("会话", this::openSessions);
   bar.addView(sessionsButton, new LinearLayout.LayoutParams(dp(44), dp(44)));

   deviceButton = button(selectedDeviceId.isEmpty() ? "选择电脑"
       : prefs.getString("deviceName:" + selectedDeviceId, "选择电脑"), this::devices);
   deviceButton.setTextSize(14);
   deviceButton.setMinHeight(dp(44));
   deviceButton.setPadding(dp(14), dp(6), dp(14), dp(6));
   deviceButton.setCompoundDrawablePadding(dp(8));
   deviceButton.setSingleLine();
   deviceButton.setEllipsize(android.text.TextUtils.TruncateAt.END);
   deviceButton.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
   LinearLayout.LayoutParams deviceLayout = new LinearLayout.LayoutParams(0, -2, 1f);
   deviceLayout.setMarginStart(dp(8));
   deviceLayout.setMarginEnd(dp(8));
   bar.addView(deviceButton, deviceLayout);

   moreButton = iconButton("更多操作", this::openActions);
   bar.addView(moreButton, new LinearLayout.LayoutParams(dp(44), dp(44)));
   LinearLayout.LayoutParams barLayout = new LinearLayout.LayoutParams(-1, -2);
   barLayout.topMargin = dp(8);
   root.addView(bar, barLayout);

   status = text("请连接服务器并选择电脑", 13);
   status.setTextIsSelectable(false);
   status.setPadding(dp(10), dp(7), dp(10), dp(7));
   status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
   LinearLayout.LayoutParams statusLayout = new LinearLayout.LayoutParams(-1, -2);
   statusLayout.topMargin = dp(8);
   statusLayout.bottomMargin = dp(4);
   root.addView(status, statusLayout);

   approvalStatus=text("",13);
   approvalStatus.setPadding(dp(10),dp(6),dp(10),dp(8));
   approvalStatus.setVisibility(View.GONE);
   approvalStatus.setOnClickListener(ignored -> {
     if (activeApproval != null) openApprovalDialog(activeApproval);
   });
   root.addView(approvalStatus);

   historyScroll = new ScrollView(this);
   historyScroll.setClipToPadding(false);
   historyScroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
   body = new LinearLayout(this);
   body.setOrientation(LinearLayout.VERTICAL);
   historyScroll.addView(body);
   historyScroll.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
     int oldHeight = oldBottom - oldTop;
     if (oldHeight > bottom - top && body.getHeight() - historyScroll.getScrollY() - oldHeight < dp(100)) {
       historyScroll.scrollTo(0, Math.max(0, body.getHeight() - historyScroll.getHeight()));
     }
   });
   root.addView(historyScroll, new LinearLayout.LayoutParams(-1, 0, 1));

   composer = new LinearLayout(this);
   composer.setOrientation(LinearLayout.VERTICAL);
   composer.setPadding(dp(10), dp(6), dp(8), dp(8));
   composer.setElevation(dp(1));
   LinearLayout composerTools = new LinearLayout(this);
   composerTools.setGravity(Gravity.CENTER_VERTICAL);
   modelButton = button("模型与思考强度 ▾", () -> models.open());
   modelButton.setSingleLine();
   modelButton.setEllipsize(android.text.TextUtils.TruncateAt.END);
   modelButton.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
   modelButton.setMinHeight(dp(38));
   modelButton.setPadding(dp(12), dp(4), dp(12), dp(4));
   composerTools.addView(modelButton, new LinearLayout.LayoutParams(0, -2, 1f));
   models = new ModelUi(popupUi, this::call, modelButton);
   phoneShell = new LocalShellUi(this, popupUi, (action, payload) -> ready ? call(action, payload) : null);
   shellButton = iconButton("手机 Shell", phoneShell::open);
   LinearLayout.LayoutParams shellLayout = new LinearLayout.LayoutParams(dp(44), dp(44));
   shellLayout.setMarginStart(dp(6));
   composerTools.addView(shellButton, shellLayout);

   draft = new EditText(this);
   draft.setHint("输入消息…");
   draft.setInputType(android.text.InputType.TYPE_CLASS_TEXT
       | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
       | android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
   draft.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI);
   draft.setMinLines(1);
   draft.setMaxLines(5);
   draft.setMinHeight(dp(44));
   draft.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
   draft.setTextSize(16);
   draft.setPadding(dp(6), dp(6), dp(6), dp(6));
   draft.setBackground(null);
   draft.setText(prefs.getString(draftKey(), ""));
   composer.addView(draft, new LinearLayout.LayoutParams(-1, -2));
   sendButton = iconButton("发送消息", this::submit);
   sendButton.setEnabled(android.text.TextUtils.getTrimmedLength(draft.getText()) != 0);
   setSendPressFeedback();
   draft.setOnFocusChangeListener((view, focused) -> {
     styleComposer();
     if (focused && historyScroll != null && body.getHeight() - historyScroll.getScrollY() - historyScroll.getHeight() < dp(140)) {
       historyScroll.post(() -> historyScroll.scrollTo(0, Math.max(0, body.getHeight() - historyScroll.getHeight())));
     }
   });
   draft.addTextChangedListener(new android.text.TextWatcher() {
     @Override public void beforeTextChanged(CharSequence text, int start, int count, int after) {}
     @Override public void onTextChanged(CharSequence text, int start, int before, int count) {
       boolean enabled = android.text.TextUtils.getTrimmedLength(text) != 0;
       if (enabled == sendButton.isEnabled()) return;
       sendButton.setEnabled(enabled);
       styleSendButton();
     }
     @Override public void afterTextChanged(android.text.Editable text) {}
   });
   LinearLayout.LayoutParams sendLayout = new LinearLayout.LayoutParams(dp(44), dp(44));
   sendLayout.setMarginStart(dp(6));
   composerTools.addView(sendButton, sendLayout);
   composer.addView(composerTools, new LinearLayout.LayoutParams(-1, -2));
   LinearLayout.LayoutParams composerLayout = new LinearLayout.LayoutParams(-1, -2);
   composerLayout.topMargin = dp(4);
   root.addView(composer, composerLayout);
   applyPalette(palette);
   if (thread.isEmpty()) showNoConversation();
   else showHistoryPlaceholder("等待连接电脑", "连接后将读取最近打开的会话。");
   root.requestFocus();

 engine=new WebView(this);engine.getSettings().setJavaScriptEnabled(true);engine.getSettings().setAllowFileAccess(false);engine.getSettings().setAllowContentAccess(false);engine.addJavascriptInterface(new Bridge(),"Native");engine.setWebViewClient(new WebViewClient(){public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest r){String path=r.getUrl().getPath();if(path==null||!path.startsWith("/__native/"))return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",null,new ByteArrayInputStream(new byte[0]));try{return new WebResourceResponse(path.endsWith(".js")?"application/javascript":"text/html","UTF-8",getAssets().open(path.endsWith(".js")?"protocol.js":"engine.html"));}catch(Exception e){return null;}}public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){return true;}public void onPageFinished(WebView w,String u){engineLoaded=true;js("setForeground("+foreground+")");if(!connectAfterLoad)return;connectAfterLoad=false;String pair=pendingPairCredential;pendingPairCredential=null;if(pair==null)pair=getIntent().getStringExtra("pairing");getIntent().removeExtra("pairing");js("connect("+JSONObject.quote(server)+","+JSONObject.quote(pair==null?"":pair)+")");}});engine.loadUrl(server.replaceAll("/+$","")+"/__native/engine.html");}
 int dp(int value) {
   return Math.round(value * getResources().getDisplayMetrics().density);
 }

 private android.graphics.drawable.GradientDrawable surface(int color, int radius) {
   android.graphics.drawable.GradientDrawable shape = new android.graphics.drawable.GradientDrawable();
   shape.setColor(color);
   shape.setCornerRadius(dp(radius));
   shape.setStroke(dp(1), palette.softBorder);
   return shape;
 }

 private TextView text(String value, int size) {
   TextView view = new TextView(this);
   view.setText(value);
   view.setTextSize(size);
   view.setPadding(dp(12), dp(12), dp(12), dp(12));
   view.setLineSpacing(dp(4), 1f);
   view.setTextIsSelectable(true);
   colorHistory(view);
   return view;
 }

 private Button button(String label, Runnable action) {
   Button view = new Button(this);
   view.setText(label);
   view.setTextSize(13);
   view.setAllCaps(false);
   view.setMinHeight(dp(48));
   view.setMinimumWidth(0);
   view.setPadding(dp(12), dp(10), dp(12), dp(10));
   view.setStateListAnimator(null);
   LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-2, -2);
   layout.setMargins(dp(3), dp(5), dp(3), dp(5));
   view.setLayoutParams(layout);
   view.setOnClickListener(ignored -> action.run());
   styleButton(view);
   return view;
 }

 private void styleButton(Button view) {
   view.setTextColor(palette.text);
   view.setBackground(buttonSurface(palette.buttonSurface, 20));
 }

 private Button iconButton(String label, Runnable action) {
   Button view = button("", action);
   view.setContentDescription(label);
   view.setTooltipText(label);
   view.setMinHeight(dp(44));
   view.setPadding(dp(11), 0, dp(11), 0);
   return view;
 }

 private void setIcon(Button view, UiIcon.Shape shape, int color, int size) {
   view.setCompoundDrawablesRelative(icon(shape, color, size), null, null, null);
 }

 private UiIcon icon(UiIcon.Shape shape, int color, int size) {
   UiIcon icon = new UiIcon(shape, color);
   icon.setBounds(0, 0, dp(size), dp(size));
   return icon;
 }

 private void setSendPressFeedback() {
   if (!android.animation.ValueAnimator.areAnimatorsEnabled()) return;
   android.animation.StateListAnimator feedback = new android.animation.StateListAnimator();
   feedback.addState(new int[]{android.R.attr.state_pressed, android.R.attr.state_enabled}, sendScale(.97f));
   feedback.addState(new int[]{}, sendScale(1f));
   sendButton.setStateListAnimator(feedback);
 }

 private android.animation.ObjectAnimator sendScale(float scale) {
   android.animation.ObjectAnimator motion = android.animation.ObjectAnimator.ofPropertyValuesHolder(sendButton,
       android.animation.PropertyValuesHolder.ofFloat(View.SCALE_X, scale),
       android.animation.PropertyValuesHolder.ofFloat(View.SCALE_Y, scale));
   motion.setDuration(120);
   motion.setInterpolator(new android.view.animation.PathInterpolator(.23f, 1f, .32f, 1f));
   return motion;
 }

 private void styleSendButton() {
   boolean enabled = sendButton.isEnabled();
   sendButton.setBackground(buttonSurface(enabled ? palette.accent : palette.buttonSurface, 22));
   setIcon(sendButton, UiIcon.Shape.SEND, enabled ? palette.onAccent : palette.hint, 22);
 }

 private void styleComposer() {
   boolean focused = draft.hasFocus();
   android.graphics.drawable.GradientDrawable shape = surface(palette.cardSurface, 24);
   shape.setStroke(dp(1), focused ? palette.accent : palette.border);
   composer.setBackground(shape);
 }

 private void updateDeviceIndicator() {
   String state = ready ? "电脑已连接" : selectingDevice || connectionBusy ? "正在连接"
       : relayAuthenticated ? "中继已连接" : "未连接";
   String label = deviceButton.getText().toString();
   String description = label + "，" + state;
   if (description.equals(displayedDeviceState)) return;
   displayedDeviceState = description;
   int dotColor = ready ? palette.online
       : selectingDevice || connectionBusy || relayAuthenticated ? palette.connecting : palette.hint;
   deviceButton.setCompoundDrawablesRelative(icon(UiIcon.Shape.DOT, dotColor, 9), null,
       icon(UiIcon.Shape.CHEVRON_DOWN, palette.muted, 18), null);
   deviceButton.setContentDescription(description);
 }

 private android.graphics.drawable.RippleDrawable buttonSurface(int color, int radius) {
   return new android.graphics.drawable.RippleDrawable(
       android.content.res.ColorStateList.valueOf(palette.ripple), surface(color, radius), null);
 }

 private void styleHeaderButton(Button view, boolean primary) {
   android.graphics.drawable.GradientDrawable fill = surface(
       primary ? palette.accent : palette.headerButtonSurface, 22);
   fill.setStroke(dp(1), primary ? palette.accent : palette.headerButtonBorder);
   int rippleColor = primary ? (palette.onAccent & 0x00ffffff) | 0x26000000 : palette.ripple;
   view.setBackgroundTintList(null);
   view.setBackground(new android.graphics.drawable.RippleDrawable(
       android.content.res.ColorStateList.valueOf(rippleColor), fill, null));
 }

 private void applyPalette(AppPalette choice) {
   palette = choice;
   popupUi.setPalette(choice);
   canvas.setBackground(new android.graphics.drawable.GradientDrawable(
       android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
       new int[]{choice.canvasStart, choice.canvasEnd}));
   choice.applySystemBars(getWindow());
   colorHistory(appTitle);
   status.setTextColor(choice.muted);
   android.graphics.drawable.GradientDrawable statusBackground = surface(choice.statusSurface, 12);
   statusBackground.setStroke(0, android.graphics.Color.TRANSPARENT);
   status.setBackground(statusBackground);
   approvalStatus.setTextColor(choice.accent);
   styleHeaderButton(sessionsButton, false);
   setIcon(sessionsButton, UiIcon.Shape.SESSIONS, choice.text, 22);
   styleHeaderButton(deviceButton, false);
   deviceButton.setTextColor(choice.text);
   displayedDeviceState = "";
   updateDeviceIndicator();
   styleHeaderButton(moreButton, false);
   setIcon(moreButton, UiIcon.Shape.MORE, choice.text, 22);
   styleComposer();
   draft.setTextColor(choice.text);
   draft.setHintTextColor(choice.hint);
   draft.setHighlightColor(choice.highlight);
   if (Build.VERSION.SDK_INT >= 29) {
     android.graphics.drawable.GradientDrawable cursor = new android.graphics.drawable.GradientDrawable();
     cursor.setColor(choice.accent);
     cursor.setSize(dp(2), dp(24));
     draft.setTextCursorDrawable(cursor);
   }
   styleSendButton();
   styleButton(modelButton);
   styleButton(shellButton);
   shellButton.setBackground(buttonSurface(choice.buttonSurface, 22));
   setIcon(shellButton, UiIcon.Shape.TERMINAL, choice.muted, 22);
   colorHistory(body);
   if (welcomeAction != null) styleWelcomeAction();
 }

 private void openActions() {
   DialogUi.Sheet sheet = popupUi.create("", "更多操作", "");
   actionsSheet = sheet;
   sheet.dialog.setOnDismissListener(dialog -> { if (actionsSheet == sheet) actionsSheet = null; });
   addActionRow(sheet, "连接", this::connection, "刷新", this::refresh);
   addActionRow(sheet, "权限", this::readPermissions, accountControlAvailable ? "账号" : "状态", () -> {
     if (!ready) { notice("请先连接电脑"); return; }
     if (accountControlAvailable) accounts.open();
     else openAgentInfo();
   });
   addActionRow(sheet, "通知", this::notificationSettings, "停止任务", this::stopTurn);
   if(!teamUsername.isEmpty()) addActionRow(sheet, "团队工作台",
       () -> startActivity(new Intent(Intent.ACTION_VIEW,android.net.Uri.parse(server))),
       "退出团队账号", this::confirmTeamLogout);

   LinearLayout appearance = new LinearLayout(this);
   appearance.setGravity(Gravity.CENTER_VERTICAL);
   appearance.addView(popupUi.label("外观"), new LinearLayout.LayoutParams(0, -2, 1f));
   ThemeSwitch themeSwitch = new ThemeSwitch(this, palette.day, day -> {
     AppPalette choice = day ? AppPalette.DAY : AppPalette.NIGHT;
     choice.save(this);
     applyPalette(choice);
     sheet.dismiss();
   });
   appearance.addView(themeSwitch, new LinearLayout.LayoutParams(dp(76), dp(48)));
   appearance.setPadding(dp(12), dp(4), dp(6), 0);
   sheet.content.addView(appearance, new LinearLayout.LayoutParams(-1, -2));
   sheet.show();
 }

 private void addActionRow(DialogUi.Sheet sheet, String first, Runnable firstAction,
     String second, Runnable secondAction) {
   LinearLayout row = new LinearLayout(this);
   addTool(row, first, () -> { sheet.dismiss(); firstAction.run(); });
   addTool(row, second, () -> { sheet.dismiss(); secondAction.run(); });
   sheet.content.addView(row, new LinearLayout.LayoutParams(-1, -2));
 }

 private void stopTurn() {
   if (thread.isEmpty()) {
     notice("请先选择会话");
     return;
   }
   try { call("turn.stop", new JSONObject().put("threadId", thread)); }
   catch (JSONException ignored) {}
 }

 private enum HistoryTone { USER_CARD, ASSISTANT_CARD, USER_TEXT, USER_META, MUTED, ACCENT, ERROR }

 private void colorHistory(View view) {
   Object tone = view.getTag();
   if (view instanceof TextView) {
     TextView label = (TextView) view;
     int color = tone == HistoryTone.USER_TEXT ? palette.onAccent
         : tone == HistoryTone.USER_META ? 0xd9ffffff
         : tone == HistoryTone.MUTED ? palette.muted
         : tone == HistoryTone.ACCENT ? palette.accent
         : tone == HistoryTone.ERROR ? palette.error : palette.text;
     label.setTextColor(color);
     label.setHighlightColor(palette.highlight);
     label.setLinkTextColor(tone == HistoryTone.USER_TEXT ? palette.onAccent : palette.accent);
   }
   if (tone == HistoryTone.USER_CARD || tone == HistoryTone.ASSISTANT_CARD) {
     boolean user = tone == HistoryTone.USER_CARD;
     boolean rtl = getResources().getConfiguration().getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
     float r = dp(19);
     float tail = dp(6);
     android.graphics.drawable.GradientDrawable bubble = new android.graphics.drawable.GradientDrawable();
     bubble.setColor(user ? palette.userBubble : palette.assistantBubble);
     boolean tailEnd = user != rtl;
     bubble.setCornerRadii(tailEnd
         ? new float[]{r, r, r, r, tail, tail, r, r}
         : new float[]{r, r, r, r, r, r, tail, tail});
     if (!user) bubble.setStroke(dp(1), palette.softBorder);
     view.setBackground(bubble);
   }
   if (view instanceof ViewGroup) {
     ViewGroup container = (ViewGroup) view;
     for (int i = 0; i < container.getChildCount(); i++) colorHistory(container.getChildAt(i));
   }
 }

 void js(String code){engine.evaluateJavascript(code,null);}
 void notice(String s){
   if(!s.contentEquals(status.getText()))status.setText(s);
   updateDeviceIndicator();
   updateWelcomeAction();
 }
 JSONArray inventory=new JSONArray();

 class Bridge {@JavascriptInterface public String identity(){return prefs.getString("identity","");}@JavascriptInterface public void saveIdentity(String s){prefs.edit().putString("identity",s).apply();}@JavascriptInterface public void emit(String s){runOnUiThread(()->event(s));}}

 void event(String raw) {
   try {
     JSONObject e=new JSONObject(raw);String type=e.optString("type");
     if(type.equals("status")){notice(e.optString("message"));return;}
     if(type.equals("teamRequired")&&isCurrentRelay(e)) {
       if(connectionBusy&&completeConnection!=null)completeConnection.run();
       invalidateRelay(); teamUsername="";
       if(sessionDrawer!=null)sessionDrawer.dismiss();
       if(actionsSheet!=null)actionsSheet.dismiss();
       notifications.clear();notificationTarget=null;
       historyMessages=new ArrayList<>();historySignature="";historyLoaded=false;
       sessionCatalog=new JSONArray();thread="";conversationTitle="";streamText="";streamTurnId="";
       draft.setText("");showNoConversation();
       showTeamLogin(e.optBoolean("setup"),e.optBoolean("setupPending"),e.getInt("connection"));return;
     }
     if(type.equals("teamError")&&isCurrentRelay(e)) {
       String error=e.optString("message");
       String detail="请检查连接后重试。";
       if(error.equals("invalid_credentials")||error.equals("authentication_failed"))detail="用户名或密码有误，或账号已停用。";
       if(error.equals("invalid_username"))detail="用户名应有 3–48 个字，只能包含字母、数字、点、下划线或横线。";
       if(error.equals("invalid_password"))detail="密码长度应为 12–256 个字符。";
       if(error.contains("limit"))detail="尝试次数过多，请稍后重试。";
       if(error.equals("team_already_configured"))detail="团队已完成设置，请重新连接并登录。";
       if(teamDialog!=null){teamDialog.setBusy(false,"");teamDialog.setError(detail);}else notice(detail);
       return;
     }
     if(type.equals("authenticated")) {
       teamUsername=e.optString("teamAccount");dismissTeamDialog();
       relayAuthenticated=true;
       android.util.Log.i("AIAnywhere","relay authenticated");
       if(connectionBusy&&completeConnection!=null)completeConnection.run();
       if(!ready&&!selectingDevice)notice("认证成功，请选择电脑");return;
     }
     if(type.equals("devices")) {
       inventory=e.optJSONArray("devices");
       relayAuthenticated=e.optBoolean("relayAuthenticated",relayAuthenticated);
       if(!relayAuthenticated){dismissDeviceSheet();return;}
       if(e.optBoolean("inventoryComplete")&&inventory!=null&&isCurrentRelay(e)) {
         java.util.Set<String> authorized=new java.util.HashSet<>();
         for(int i=0;i<inventory.length();i++){
           JSONObject item=inventory.optJSONObject(i);
           if(item!=null&&!item.optString("id").isEmpty())authorized.add(item.optString("id"));
         }
         notifications.retainAuthorizedDevices(e.optString("relayOrigin"),authorized);
         if(notificationTarget!=null&&!authorized.contains(notificationTarget.device))notificationTarget=null;
         String origin=e.optString("relayOrigin");
         if(!selectedDeviceId.isEmpty()&&authorized.contains(selectedDeviceId)){
           boolean online=deviceIsOnline(selectedDeviceId);
           if(origin.equals(lastPresenceRelay)&&selectedDeviceId.equals(lastPresenceDevice)&&lastPresenceOnline&&!online)
             notifications.publish(origin,selectedDeviceId,"",UUID.randomUUID().toString(),"offline");
           lastPresenceRelay=origin;lastPresenceDevice=selectedDeviceId;lastPresenceOnline=online;
         }else lastPresenceOnline=false;
       }
       if(tryNotificationTarget())return;
       if(!ready&&!selectingDevice&&e.optString("selectedDeviceId").isEmpty())restoreDevice();
       return;
     }
     if(type.equals("ready")) {
       if(!relayAuthenticated||!selectedDeviceId.equals(e.optString("deviceId")))return;
       ready=true;selectingDevice=false;historyRequestId="";
       notice("已连接，正在同步会话…");
       call("connector.status",new JSONObject());
       call("sessions.list",new JSONObject());
       if(tryNotificationTarget())return;
       models.ensureSelected(thread);
       updateNotificationWatch();
       if(!thread.isEmpty())readHistory(!historyLoaded);
       else showNoConversation();
       return;
     }
     if(type.equals("disconnected")||type.equals("error")) {
       if("relay".equals(e.optString("scope"))) {
         teamUsername="";dismissTeamDialog();
         if(e.optInt("code")==4403&&isCurrentRelay(e)){notifications.clear();notificationTarget=null;}
         invalidateRelay();
         android.util.Log.i("AIAnywhere","relay unavailable code="+e.optInt("code")+" retrying="+e.optBoolean("retrying"));
       } else invalidateDeviceConnection();
       renderConversation(false);String message=connectionError(e);notice(message);
       if(connectionBusy&&!e.optBoolean("retrying")&&connectionDialog!=null&&connectionDialog.dialog.isShowing())finishConnectionError(message);
       return;
     }
     if(type.equals("requestFailed")) {
       failRequest(e.optString("requestId"),e.optString("message","请求未发出"),false);return;
     }
     if(!type.equals("frame"))return;
     JSONObject frame=e.getJSONObject("frame");String frameType=frame.optString("type");
     String id=frame.optString("requestId");
     if(frameType.equals("ack")){if("turn.start".equals(pending.get(id))){sends.acknowledge(id);if(thread.equals(requestThreads.get(id))&&selectedDeviceId.equals(requestDevices.get(id)))renderConversation(false);}return;}
     if(frameType.equals("event")){
       if(isCurrentRelay(e)&&!selectedDeviceId.isEmpty()&&selectedDeviceId.equals(e.optString("deviceId"))){
         String event=frame.optString("event");
         if(LocalShellUi.REQUEST.equals(event)||LocalShellUi.CANCEL.equals(event)){
           if(ready)phoneShell.handleRemoteEvent(event,frame.optJSONObject("payload"));
           return;
         }
         handleNotificationEvent(e.optString("relayOrigin"),frame);
         handleLiveEvent(frame);
       }
       return;
     }
     if(!frameType.equals("response"))return;
     String action=pending.remove(id),target=requestThreads.remove(id),device=requestDevices.remove(id);
     Integer requestGeneration=requestGenerations.remove(id);
     if(action==null)return;
     android.util.Log.i("AIAnywhere","response "+action+" ok="+frame.optBoolean("ok"));
     if(action.startsWith("phone.shell.")) {
       if(selectedDeviceId.equals(device))phoneShell.handleResponse(id,frame.optBoolean("ok"));
       return;
     }
     if(action.equals(AccountUi.QUOTA_ACTION)) {
       if(selectedDeviceId.equals(device)) accounts.handleQuotaResponse(id,frame.optBoolean("ok"),frame.optJSONObject("data"));
       return;
     }
     if(action.startsWith("account.")) {
       if(selectedDeviceId.equals(device)) {
         accounts.handleResponse(action,frame.optBoolean("ok"),frame.optJSONObject("data"),frame.optString("error"));
         if(action.equals("account.sessions.switch")&&frame.optBoolean("ok")) {
           call("sessions.list",new JSONObject());
           models.select(thread,ready);
           if(!thread.isEmpty())scheduleHistory(0);
         }
       }
       return;
     }
     if(action.equals("connector.status")) {
       if(selectedDeviceId.equals(device)&&frame.optBoolean("ok")) {
         JSONObject statusData=frame.optJSONObject("data");
         if(statusData!=null)applyConnectorStatus(statusData);
       }
       return;
     }
     if(action.equals("approval.respond")) {
       if(selectedDeviceId.equals(device)) {
         if(frame.optBoolean("ok")) {
           activeApproval=null;promptedApprovalId="";dismissApprovalDialog();showApprovalStatus(false,null);
           notice("已处理审批，正在继续执行…");
           refreshApprovalStatus();scheduleHistory(200);
         } else {
           notice("审批提交失败："+frame.optString("error","请重试"));
         }
       }
       return;
     }
     if(action.equals("turn.start")) {
       String error=frame.optString("error","电脑未接受指令");
       boolean ok=frame.optBoolean("ok");
       if(id.equals(newSessionRequestId)) {
         newSessionRequestId="";
         String createdThreadId=ok&&frame.optJSONObject("data")!=null?frame.optJSONObject("data").optString("threadId",""):"";
         String pendingText=newSessionPendingText;newSessionPendingText="";
         if(ok&&!createdThreadId.isEmpty()) {
           adoptNewSession(createdThreadId,pendingText);
           if(!pendingText.isEmpty()){Set<String> emptyBaseline=new HashSet<>();sends.begin(id,device,createdThreadId,pendingText,emptyBaseline);sends.succeed(id);}
           renderConversation(true);notice("已创建会话，正在等待回复…");
           call("sessions.list",new JSONObject());scheduleHistory(250);
         } else {
           if(selectedDeviceId.equals(device)) {
             showNoConversation();notice(sendError(error));
           }
         }
         return;
       }
       if(ok)sends.succeed(id);
       else if(deliveryUncertain(error))sends.uncertain(id,error);
       else sends.fail(id,error);
       if(!ok) {
         restoreRejectedDraft(device,target,id);
       }
       if(selectedDeviceId.equals(device)&&thread.equals(target)) {
         renderConversation(false);
         notice(ok?"指令已送达，正在同步回复…":sendError(error));
         scheduleHistory(150);
       }
       return;
     }
     boolean historyRead=action.equals("session.read");
     if(historyRead&&id.equals(historyRequestId))historyRequestId="";
     if(!selectedDeviceId.equals(device)||requestGeneration==null||requestGeneration!=generation)return;
     if(action.equals(ModelUi.READ)||action.equals(ModelUi.UPDATE)) {
       if(thread.equals(target))models.handle(id,frame.optBoolean("ok"),frame.optJSONObject("data"),frame.optString("error"));
       return;
     }
     if((historyRead||action.startsWith("session.permissions.")||action.equals("approval.pending"))&&!thread.equals(target))return;
     if(action.equals("approval.pending")) {
       JSONObject state=frame.optJSONObject("data");
       if(id.equals(approvalStatusRequest)&&frame.optBoolean("ok")&&state!=null&&!state.optBoolean("desktopStatusUnavailable")){
         JSONArray approvals=state.optJSONArray("approvals");
         JSONObject first=approvals!=null&&approvals.length()>0?approvals.optJSONObject(0):null;
         boolean actionable=first!=null&&first.optBoolean("actionable",true)&&!first.optString("approvalId").isEmpty();
         boolean external=state.optJSONObject("externalApproval")!=null||(first!=null&&!actionable);
         if(actionable) {
           activeApproval=first;
           showApprovalStatus(true,first);
           if(!first.optString("approvalId").equals(promptedApprovalId))openApprovalDialog(first);
         } else if(external) {
           activeApproval=null;dismissApprovalDialog();showApprovalStatus(true,null);
         } else {
           activeApproval=null;promptedApprovalId="";dismissApprovalDialog();showApprovalStatus(false,null);
         }
       }
       return;
     }
     if(!frame.optBoolean("ok")) {
       String error=frame.optString("error","请求失败");
       if(historyRead){if(!historyLoaded)showHistoryPlaceholder("会话暂未加载",friendlyError(error));scheduleHistory(HISTORY_RETRY_INTERVAL_MS);}
       notice(friendlyError(error));return;
     }
     Object data=frame.has("data")?frame.opt("data"):frame.opt("result");
     if(action.equals("session.read")) {
       if(!(data instanceof JSONObject)){if(!historyLoaded)showHistoryPlaceholder("会话暂未加载","服务器返回的记录格式不完整，请重试。");scheduleHistory(HISTORY_RETRY_INTERVAL_MS);return;}
       JSONObject document=(JSONObject)data;
       if(document.has("id")&&!thread.equals(document.optString("id"))){notice("会话返回不匹配，已忽略旧记录");scheduleHistory(HISTORY_RETRY_INTERVAL_MS);return;}
       List<ConversationHistory.Message> rows=ConversationHistory.parse(document);
       String signature=historyFingerprint(rows);
       boolean changed=!signature.equals(historySignature);
       historyMessages=rows;historySignature=signature;historyLoaded=true;
       conversationTitle=document.optString("title",conversationTitle);
       updateConversationHeader();
       reconcileOutgoing();
       if(!streamText.isEmpty())for(ConversationHistory.Message row:rows)
         if("assistant".equals(row.kind)&&row.text.contains(streamText)){streamText="";streamTurnId="";break;}
       if(changed||forceHistoryBottom){renderConversation(forceHistoryBottom);forceHistoryBottom=false;}
       android.util.Log.i("AIAnywhere","history rows="+rows.size()+" changed="+changed);
       if(streamText.isEmpty())notice(rows.isEmpty()?"会话暂无文字记录":"已同步 "+rows.size()+" 条消息 · 自动更新中");
       boolean trailing=historyDirty;historyDirty=false;
       if(trailing)scheduleHistory(200);else scheduleNextHistory();
     } else if(action.equals("sessions.list")&&data instanceof JSONObject) {
       showSessions(((JSONObject)data).optJSONArray("sessions"));
       updateNotificationWatch(true);
     } else if(action.equals("session.permissions.read")&&data instanceof JSONObject) {
       permissionConfig=(JSONObject)data;showPermissions();
     } else if(action.equals("session.permissions.update")&&data instanceof JSONObject) {
       permissionConfig=(JSONObject)data;notice("权限已保存："+permissionName(permissionConfig.optString("mode")));
     }
   } catch(Exception error) {
     historyRequestId="";notice("会话同步失败，请点击刷新重试。");
     android.util.Log.w("AIAnywhere","Could not apply frame: "+error.getClass().getSimpleName());
     scheduleHistory(HISTORY_RETRY_INTERVAL_MS);
   }
 }

 String call(String action,JSONObject payload) {
   if(!ready){notice("请先连接并选择电脑");return null;}
   String id=UUID.randomUUID().toString();pending.put(id,action);requestThreads.put(id,thread);
   requestDevices.put(id,selectedDeviceId);requestGenerations.put(id,generation);
   android.util.Log.i("AIAnywhere","request "+action);
   js("request("+JSONObject.quote(id)+","+JSONObject.quote(action)+","+payload.toString()+")");
   syncHandler.postDelayed(()->{
     if(pending.containsKey(id))failRequest(id,"请求尚未确认，请查看同步状态；不会自动重复发送。",true);
   },action.equals("session.read")?25000:60000);
   return id;
 }

 void addTool(LinearLayout row,String label,Runnable action){Button b=button(label,action);b.setMinWidth(0);b.setPadding(dp(3),dp(8),dp(3),dp(8));LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(0,dp(50),1);lp.setMargins(dp(3),dp(5),dp(3),dp(5));row.addView(b,lp);}

 void failRequest(String id,String message,boolean uncertain) {
   String action=pending.remove(id),target=requestThreads.remove(id),device=requestDevices.remove(id);
   requestGenerations.remove(id);if(action==null)return;
   if(action.startsWith("phone.shell.")) {
     if(selectedDeviceId.equals(device))phoneShell.handleResponse(id,false);
     return;
   }
   if(action.equals(AccountUi.QUOTA_ACTION)) {
     if(selectedDeviceId.equals(device)) accounts.handleQuotaResponse(id,false,null);
     return;
   }
   if(action.startsWith("account.")) {
     if(selectedDeviceId.equals(device))accounts.handleResponse(action,false,null,"账号操作未确认，请刷新账号状态。");
     return;
   }
   if(action.equals(ModelUi.READ)||action.equals(ModelUi.UPDATE)) {
     if(selectedDeviceId.equals(device)&&thread.equals(target))models.handle(id,false,null,message);
     return;
   }
   if(action.equals("turn.start")) {
     if(id.equals(newSessionRequestId)) {
       newSessionRequestId="";newSessionPendingText="";
       if(selectedDeviceId.equals(device)){showNoConversation();notice(message);}
       return;
     }
     if(uncertain)sends.uncertain(id,message);else sends.fail(id,message);
     if(!uncertain)restoreRejectedDraft(device,target,id);
     if(thread.equals(target)&&selectedDeviceId.equals(device)){renderConversation(false);notice(message);}
   } else if(id.equals(historyRequestId)) {
     historyRequestId="";
     if(thread.equals(target)&&selectedDeviceId.equals(device)) {
       if(!historyLoaded)showHistoryPlaceholder("记录加载失败",message);
       notice(message);scheduleHistory(HISTORY_RETRY_INTERVAL_MS);
     }
   } else if(selectedDeviceId.equals(device)&&thread.equals(target))notice(message);
 }

 void restoreDevice() {
   if(selectedDeviceId.isEmpty()||inventory==null){if(!ready)notice("认证成功，请选择电脑");return;}
   for(int i=0;i<inventory.length();i++) {
     JSONObject item=inventory.optJSONObject(i);
     String id=item==null?inventory.optString(i):item.optString("id");
     if(id.equals(selectedDeviceId)&&(item==null||item.optBoolean("online",true))) {
       selectingDevice=true;notice("正在恢复电脑连接…");js("selectDevice("+JSONObject.quote(id)+")");return;
     }
   }
   notice("所选电脑暂时离线，已有记录已保留");
 }

 void invalidateDeviceConnection() {
   showApprovalStatus(false,null);activeApproval=null;promptedApprovalId="";dismissApprovalDialog();
   resetAgentStatus();
   ready=false;selectingDevice=false;generation++;
   if(sessionRefresh!=null)renderSessionRows(true);
   phoneShell.disconnect(false);
   if(accounts!=null)accounts.close();
   models.select("",false);
   cancelHistoryPoll();historyRequestId="";historyDirty=false;
   sends.disconnect(selectedDeviceId);pending.clear();requestThreads.clear();requestDevices.clear();requestGenerations.clear();
 }

 void invalidateRelay() {
   relayAuthenticated=false;inventory=new JSONArray();dismissDeviceSheet();invalidateDeviceConnection();
 }

 void dismissDeviceSheet() {
   if(deviceSheet!=null){Dialog previous=deviceSheet;deviceSheet=null;previous.dismiss();}
 }

 boolean deviceIsOnline(String id) {
   if(!relayAuthenticated||inventory==null)return false;
   for(int i=0;i<inventory.length();i++) {
     JSONObject item=inventory.optJSONObject(i);
     if(item==null){if(id.equals(inventory.optString(i)))return true;}
     else if(id.equals(item.optString("id")))return item.optBoolean("online",true);
   }
   return false;
 }

 String friendlyError(String error) {
   if(error.contains("workspace_outside_allowed_root"))return "当前项目目录尚未允许访问，请检查电脑连接器的工作目录配置。";
   if(error.contains("timeout"))return "读取超时，正在等待下一次同步。";
   if(error.contains("history_unavailable"))return "这段会话记录暂不可用，请确认电脑上的原始记录仍存在。";
   return "操作失败："+error;
 }

 void devices() {
   dismissDeviceSheet();
   DialogUi.Sheet sheet=popupUi.create("工作设备", "选择电脑", "选择一台在线电脑，继续你的工作。");
   deviceSheet=sheet.dialog;
   JSONArray devices=inventory==null?new JSONArray():inventory;
   if(devices.length()==0) {
     sheet.content.addView(popupUi.label(relayAuthenticated?"尚未发现在线设备\n请确认电脑连接器已启动。":"手机尚未连接中继\n请连接团队服务器。"));
     sheet.setSecondary("取消",sheet::dismiss);
     sheet.setPrimary("配置连接",()->{sheet.dismiss();connection();});
     sheet.show();return;
   }
   String[] ids=new String[devices.length()], labels=new String[devices.length()];
   boolean[] online=new boolean[devices.length()];
   int initial=-1;
   for(int i=0;i<devices.length();i++) {
     JSONObject item=devices.optJSONObject(i);
     ids[i]=item==null?devices.optString(i):item.optString("id");
     labels[i]=item==null?ids[i]:item.optString("label",ids[i]);
     online[i]=item==null||item.optBoolean("online",true);
     if(ids[i].equals(selectedDeviceId))initial=i;
   }
   final int[] selected={initial};
   LinearLayout cards=new LinearLayout(this);cards.setOrientation(1);sheet.content.addView(cards);
   final Runnable[] draw=new Runnable[1];
   draw[0]=()->{
     cards.removeAllViews();
     for(int i=0;i<ids.length;i++) {
       final int index=i;
       String detail=online[i]?"在线 · 可连接":"离线 · 请检查电脑连接器";
       if(ids[i].equals(selectedDeviceId)&&ready)detail="在线 · 当前连接";
       View card=popupUi.actionCard(labels[i],detail,selected[0]==i,()->{
         if(!online[index]){sheet.setError("这台电脑暂时离线，请稍后重试。");return;}
         selected[0]=index;sheet.setError("");draw[0].run();
       });
       card.setAlpha(online[i]?1f:.55f);cards.addView(card);
     }
     sheet.setPrimaryEnabled(selected[0]>=0&&online[selected[0]]);
   };
   sheet.setSecondary("取消",sheet::dismiss);
   sheet.setPrimary("连接设备",()->{
     int n=selected[0];if(n<0||!online[n])return;
     if(!deviceIsOnline(ids[n])){sheet.setError(relayAuthenticated?"这台电脑暂时离线，请稍后重试。":"手机尚未连接中继，请重新连接。");return;}
     notificationTarget=null;sheet.dismiss();
     if(!ready||!ids[n].equals(selectedDeviceId))selectComputer(ids[n],labels[n]);
   });
   draw[0].run();sheet.show();
 }

 void selectComputer(String id,String label) {
     showApprovalStatus(false,null);activeApproval=null;promptedApprovalId="";dismissApprovalDialog();
     resetAgentStatus();
     phoneShell.disconnect(ready);
     prefs.edit().putString(draftKey(),draft.getText().toString()).apply();
     accounts.close();models.select("",false);sends.disconnect(selectedDeviceId);generation++;cancelHistoryPoll();historyRequestId="";historyDirty=false;
     selectedDeviceId=id;selectingDevice=true;deviceButton.setText(label);
     prefs.edit().putString("selectedDevice",selectedDeviceId).putString("deviceName:"+selectedDeviceId,label).apply();
     historyMessages=new ArrayList<>();historySignature="";historyLoaded=false;streamText="";streamTurnId="";
     sessionCatalog=new JSONArray();permissionConfig=null;ready=false;thread=prefs.getString("thread:"+selectedDeviceId,"");conversationTitle=prefs.getString("title:"+selectedDeviceId,"");
     draft.setText(prefs.getString(draftKey(),""));pending.clear();requestThreads.clear();requestDevices.clear();requestGenerations.clear();
     if(thread.isEmpty())showNoConversation();
     else showHistoryPlaceholder("等待连接电脑", "连接后将读取这台电脑上最近打开的会话。");
     notice("正在连接 "+label+"…");
     js("selectDevice("+JSONObject.quote(id)+")");
 }

 void notificationSettings(){
   boolean enabled=notifications.isEnabled();
   DialogUi.Sheet sheet=popupUi.create("系统提醒","任务通知","任务完成、失败、需要你操作或电脑离线时提醒。");
   sheet.content.addView(text(notifications.statusText(),14));
   sheet.setSecondary("系统设置",()->{sheet.dismiss();notifications.openSystemSettings();});
   sheet.setPrimary(enabled?"关闭通知":"开启通知",()->{notifications.setEnabled(!enabled);updateNotificationWatch();sheet.dismiss();});
   sheet.show();
 }

 void updateNotificationWatch(){
   updateNotificationWatch(false);
 }

 void updateNotificationWatch(boolean refresh){
   if(!ready||!engineLoaded)return;
   js("if (typeof watchTaskNotifications === 'function') watchTaskNotifications("+JSONObject.quote(notifications.canNotify()?thread:"")+","+refresh+")");
 }

 void showApprovalStatus(boolean waiting,JSONObject approval){
   if(!waiting){approvalStatus.setText("");approvalStatus.setVisibility(View.GONE);return;}
   if(approval!=null&&!approval.optString("approvalId").isEmpty()){
     String summary=approval.optString("summary","").trim();
     approvalStatus.setText(summary.isEmpty()?"有待处理审批，点击处理":"待审批（点此处理）："+summary);
   } else {
     approvalStatus.setText("这段会话仍有待处理请求，请到电脑或 Web 查看。");
   }
   approvalStatus.setVisibility(View.VISIBLE);
 }

 void refreshApprovalStatus(){
   if(!ready||!foreground||thread.isEmpty())return;
   try{approvalStatusRequest=call("approval.pending",new JSONObject().put("threadId",thread));}
   catch(JSONException ignored){}
 }

 boolean isCurrentRelay(JSONObject event){
   String origin=relayOrigin(server);
   return !origin.isEmpty()&&origin.equals(relayOrigin(event.optString("relayOrigin")));
 }

 String relayOrigin(String address){
   try {
     java.net.URI uri=java.net.URI.create(address);
     if(!"https".equalsIgnoreCase(uri.getScheme())||uri.getHost()==null||uri.getUserInfo()!=null)return "";
     int port=uri.getPort();
     return "https://"+uri.getHost().toLowerCase(java.util.Locale.ROOT)+(port==-1||port==443?"":":"+port);
   }catch(IllegalArgumentException ignored){return "";}
 }

 boolean tryNotificationTarget(){
   TaskNotifications.Target target=notificationTarget;
   if(target==null)return false;
   String origin=relayOrigin(server);
   if(origin.isEmpty()||!origin.equals(relayOrigin(target.relay))){notificationTarget=null;return false;}
   if(!relayAuthenticated)return false;
   if(target.thread.isEmpty()&&inventory!=null&&inventory.length()>0){
     notificationTarget=null;devices();return false;
   }
   if(!deviceIsOnline(target.device))return false;
   if(!target.device.equals(selectedDeviceId)||(!ready&&!selectingDevice)) {
     dismissDeviceSheet();selectComputer(target.device,prefs.getString("deviceName:"+target.device,"电脑"));return true;
   }
   if(!ready)return true;
   notificationTarget=null;
   if(sessionDrawer!=null&&sessionDrawer.isShowing())sessionDrawer.dismiss();
   if(target.thread.equals(thread)){models.ensureSelected(thread);updateNotificationWatch();readHistory(true);refreshApprovalStatus();return true;}
   JSONObject selected=null;
   for(int i=0;i<sessionCatalog.length();i++){
     JSONObject item=sessionCatalog.optJSONObject(i);
     if(item!=null&&target.thread.equals(item.optString("id"))){selected=item;break;}
   }
   if(selected==null){selected=new JSONObject();try{selected.put("id",target.thread);selected.put("title","任务会话");}catch(JSONException ignored){return false;}}
   openConversation(selected);refreshApprovalStatus();return true;
 }

 void handleNotificationEvent(String relay,JSONObject frame){
   if(!ready||selectedDeviceId.isEmpty())return;
   JSONObject payload=frame.optJSONObject("payload");if(payload==null)return;
   String event=frame.optString("event"), target=payload.optString("threadId"), id="", kind="";
   if(event.equals("task.notification")){id=payload.optString("eventId");kind=payload.optString("kind");}
   else if(event.equals("turn.ended")) {String reason=payload.optString("reason"), turn=payload.optString("turnId");if(!turn.isEmpty()&&(reason.equals("completed")||reason.equals("failed"))){kind=reason;id="turn:"+turn;}}
   else if(event.equals("approval.requested")){String key=payload.optString("approvalId");if(!key.isEmpty()){kind="approval";id="approval:"+payload.optString("turnId")+":"+key;}}
   else if(event.equals("turn.questions")){String key=payload.optString("itemId");if(!key.isEmpty()){kind="input";id="input:"+key;}}
   if(!target.isEmpty()&&!id.isEmpty()&&!kind.isEmpty())notifications.publish(relay,selectedDeviceId,target,id,kind,agentLabel);
 }

 @Override protected void onNewIntent(Intent intent){
   super.onNewIntent(intent);setIntent(intent);
   TaskNotifications.Target target=notifications.readTarget(intent);
   if(target!=null){notificationTarget=target;tryNotificationTarget();}
 }

 @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] results){
   super.onRequestPermissionsResult(request,permissions,results);
   if(notifications.onPermissionResult(request,results))updateNotificationWatch();
 }

 void showSessions(JSONArray sessions) {
   sessionCatalog = sessions == null ? new JSONArray() : sessions;
   if (sessionDrawer != null && sessionDrawer.isShowing()) renderSessionRows(true);
 }

 void openSessions() {
   if (sessionDrawer != null && sessionDrawer.isShowing()) return;
   Dialog drawer = new Dialog(this);
   sessionDrawer = drawer;
   drawer.requestWindowFeature(Window.FEATURE_NO_TITLE);
   drawer.setCanceledOnTouchOutside(true);

   LinearLayout panel = new LinearLayout(this);
   panel.setOrientation(LinearLayout.VERTICAL);
   panel.setPaddingRelative(dp(16), dp(12), dp(16), dp(12));
   if (Build.VERSION.SDK_INT >= 30) {
     panel.setOnApplyWindowInsetsListener((view, insets) -> {
       android.graphics.Insets pad = insets.getInsets(
           android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.ime() | android.view.WindowInsets.Type.displayCutout());
       view.setPaddingRelative(dp(16) + pad.left, dp(12) + pad.top, dp(16) + pad.right, dp(12) + pad.bottom);
       return android.view.WindowInsets.CONSUMED;
     });
   }
   boolean rtl = getResources().getConfiguration().getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
   int corner = dp(24);
   android.graphics.drawable.GradientDrawable panelSurface = surface(palette.sidebarSurface, 0);
   panelSurface.setCornerRadii(rtl
       ? new float[]{corner, corner, 0, 0, 0, 0, corner, corner}
       : new float[]{0, 0, corner, corner, corner, corner, 0, 0});
   panel.setBackground(panelSurface);
   panel.setFocusableInTouchMode(true);

   LinearLayout heading = new LinearLayout(this);
   heading.setGravity(Gravity.CENTER_VERTICAL);
   TextView label = text("会话", 22);
   label.setPadding(0, 0, dp(8), 0);
   label.setTypeface(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD);
   label.setTextIsSelectable(false);
   if (Build.VERSION.SDK_INT >= 28) label.setAccessibilityHeading(true);
   heading.addView(label, new LinearLayout.LayoutParams(0, -2, 1));
   sessionRefresh = button("刷新", () -> {
     if (ready) call("sessions.list", new JSONObject());
     else renderSessionRows(true);
   });
   sessionRefresh.setContentDescription("刷新会话列表");
   LinearLayout.LayoutParams refreshLayout = new LinearLayout.LayoutParams(-2, -2);
   refreshLayout.setMarginEnd(dp(6));
   heading.addView(sessionRefresh, refreshLayout);
   Button newSessionBtn = button("新建", () -> {
     if (!ready) { notice("请先连接电脑"); return; }
     drawer.dismiss();
     openNewSessionDialog();
   });
   newSessionBtn.setContentDescription("新建会话");
   LinearLayout.LayoutParams newLayout = new LinearLayout.LayoutParams(-2, -2);
   newLayout.setMarginEnd(dp(6));
   heading.addView(newSessionBtn, newLayout);
   Button close = button("×", drawer::dismiss);
   close.setTextSize(23);
   close.setPadding(0, 0, 0, 0);
   close.setContentDescription("关闭会话列表");
   heading.addView(close, new LinearLayout.LayoutParams(dp(48), dp(48)));
   LinearLayout.LayoutParams headingLayout = new LinearLayout.LayoutParams(-1, -2);
   headingLayout.bottomMargin = dp(10);
   panel.addView(heading, headingLayout);

   FrameLayout searchRow = new FrameLayout(this);
   EditText search = popupUi.field("搜索会话", "", false);
   sessionSearch = search;
   search.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
   search.setSingleLine(true);
   search.setPaddingRelative(dp(14), dp(11), dp(48), dp(11));
   searchRow.addView(search, new FrameLayout.LayoutParams(-1, -2));
   Button clearSearch = button("×", () -> {
     search.requestFocus();
     search.setText("");
   });
   clearSearch.setContentDescription("清除会话搜索");
   clearSearch.setTextSize(20);
   clearSearch.setPadding(0, 0, 0, 0);
   clearSearch.setVisibility(View.GONE);
   clearSearch.setBackground(new android.graphics.drawable.RippleDrawable(
       android.content.res.ColorStateList.valueOf(palette.ripple), null,
       surface(android.graphics.Color.WHITE, 12)));
   FrameLayout.LayoutParams clearLayout = new FrameLayout.LayoutParams(dp(48), dp(48),
       Gravity.END | Gravity.CENTER_VERTICAL);
   searchRow.addView(clearSearch, clearLayout);
   LinearLayout.LayoutParams searchLayout = new LinearLayout.LayoutParams(-1, -2);
   searchLayout.bottomMargin = dp(8);
   panel.addView(searchRow, searchLayout);
   search.addTextChangedListener(new android.text.TextWatcher() {
     public void beforeTextChanged(CharSequence value, int start, int count, int after) {}
     public void onTextChanged(CharSequence value, int start, int before, int count) {
       clearSearch.setVisibility(value.length() == 0 ? View.GONE : View.VISIBLE);
       renderSessionRows(false);
     }
     public void afterTextChanged(android.text.Editable value) {}
   });

   sessionList = new ScrollView(this);
   sessionRows = new LinearLayout(this);
   sessionRows.setOrientation(LinearLayout.VERTICAL);
   sessionList.addView(sessionRows, new ScrollView.LayoutParams(-1, -2));
   panel.addView(sessionList, new LinearLayout.LayoutParams(-1, 0, 1));

   drawer.setContentView(panel);
   panel.requestFocus();
   drawer.setOnDismissListener(ignored -> {
     panel.animate().cancel();
     if (sessionDrawer != drawer) return;
     sessionDrawer = null;
     sessionSearch = null;
     sessionList = null;
     sessionRows = null;
     sessionRefresh = null;
   });
   Window window = drawer.getWindow();
   if (window != null) {
     window.setBackgroundDrawableResource(android.R.color.transparent);
     window.setGravity(Gravity.START | Gravity.TOP);
     window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
     window.setDimAmount(.46f);
     window.setWindowAnimations(0);
     window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
         | WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
   }
   drawer.show();
   if (window != null) {
     int width = getResources().getDisplayMetrics().widthPixels;
     window.setLayout(Math.min(dp(384), Math.max(1, width - dp(40))), -1);
     if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
       panel.setTranslationX(rtl ? dp(18) : -dp(18));
       panel.setAlpha(.92f);
       panel.animate().translationX(0).alpha(1).setDuration(260)
           .setInterpolator(new android.view.animation.PathInterpolator(.32f, .72f, 0f, 1f)).start();
     }
   }
   renderSessionRows(false);
   if (ready) call("sessions.list", new JSONObject());
 }

 private void renderSessionRows(boolean keepScroll) {
   Dialog drawer = sessionDrawer;
   ScrollView list = sessionList;
   if (drawer == null || list == null || sessionRows == null || sessionSearch == null) return;
   String query = sessionSearch.getText().toString().trim().toLowerCase(Locale.ROOT);
   int oldScroll = keepScroll ? list.getScrollY() : 0;
   sessionRefresh.setEnabled(ready);
   sessionRefresh.setAlpha(ready ? 1f : .45f);
   sessionRows.removeAllViews();
   for (int i = 0; i < sessionCatalog.length(); i++) {
     JSONObject item = sessionCatalog.optJSONObject(i);
     if (item == null) continue;
     String id = item.optString("id");
     if (id.isEmpty()) continue;
     String name = item.optString("name").trim();
     if (name.isEmpty()) name = item.optString("title").trim();
     if (name.isEmpty()) name = id;
     String directory = item.optString("cwd").trim();
     if (!query.isEmpty() && !name.toLowerCase(Locale.ROOT).contains(query)
         && !directory.toLowerCase(Locale.ROOT).contains(query)
         && !id.toLowerCase(Locale.ROOT).contains(query)) continue;
     sessionRows.addView(sessionRow(name, sessionWorkspaceName(directory), id.equals(thread), () -> {
       openConversation(item);
       drawer.dismiss();
     }));
   }
   if (sessionRows.getChildCount() == 0) {
     String message = !ready ? "连接电脑后显示会话" : query.isEmpty() ? "暂无会话" : "未找到匹配会话";
     TextView empty = text(message, 14);
     empty.setTextColor(palette.muted);
     empty.setTextIsSelectable(false);
     empty.setGravity(Gravity.CENTER_HORIZONTAL);
     empty.setPadding(dp(8), dp(24), dp(8), dp(12));
     sessionRows.addView(empty);
   }
   list.post(() -> {
     if (sessionList == list && sessionSearch.getText().toString().trim().toLowerCase(Locale.ROOT).equals(query)) {
       list.scrollTo(0, oldScroll);
     }
   });
 }

 private String sessionWorkspaceName(String directory) {
   String path = directory.replace('\\', '/');
   int end = path.length();
   while (end > 1 && path.charAt(end - 1) == '/') end--;
   int separator = path.lastIndexOf('/', end - 1);
   return separator + 1 < end ? path.substring(separator + 1, end) : path;
 }

 private View sessionRow(String title, String workspace, boolean selected, Runnable open) {
   LinearLayout row = new LinearLayout(this);
   row.setGravity(Gravity.CENTER_VERTICAL);
   row.setPaddingRelative(dp(14), dp(10), dp(14), dp(10));
   row.setMinimumHeight(dp(54));
   row.setFocusable(true);
   row.setSelected(selected);
   row.setBackground(buttonSurface(selected ? palette.selectedSurface : palette.cardSurface, 14));
   row.setOnClickListener(ignored -> open.run());
   row.setAccessibilityDelegate(new View.AccessibilityDelegate() {
     @Override public void onInitializeAccessibilityNodeInfo(View host,
         android.view.accessibility.AccessibilityNodeInfo info) {
       super.onInitializeAccessibilityNodeInfo(host, info);
       info.setClassName(Button.class.getName());
     }
   });

   LinearLayout labels = new LinearLayout(this);
   labels.setOrientation(LinearLayout.VERTICAL);
   labels.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
   TextView name = text(title, 15);
   name.setTextIsSelectable(false);
   name.setPadding(0, 0, 0, 0);
   name.setMaxLines(2);
   name.setEllipsize(android.text.TextUtils.TruncateAt.END);
   if (selected) name.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
   labels.addView(name, new LinearLayout.LayoutParams(-1, -2));
   boolean showWorkspace = !workspace.isEmpty() && !workspace.equalsIgnoreCase(title);
   if (showWorkspace) {
     TextView detail = text(workspace, 12);
     detail.setTextIsSelectable(false);
     detail.setTextColor(selected ? palette.selectedMuted : palette.muted);
     detail.setPadding(0, dp(3), 0, 0);
     detail.setSingleLine();
     detail.setEllipsize(android.text.TextUtils.TruncateAt.END);
     labels.addView(detail, new LinearLayout.LayoutParams(-1, -2));
   }
   row.addView(labels, new LinearLayout.LayoutParams(0, -2, 1));
   if (selected) {
     TextView mark = text("✓", 13);
     mark.setTextIsSelectable(false);
     mark.setTextColor(palette.onAccent);
     mark.setGravity(Gravity.CENTER);
     mark.setPadding(0, 0, 0, 0);
     mark.setBackground(surface(palette.accent, 12));
     mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
     LinearLayout.LayoutParams markLayout = new LinearLayout.LayoutParams(dp(22), dp(22));
     markLayout.setMarginStart(dp(10));
     row.addView(mark, markLayout);
   }
   row.setContentDescription(title + (showWorkspace ? "，工作目录 " + workspace : ""));
   LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
   layout.bottomMargin = dp(5);
   row.setLayoutParams(layout);
   return row;
 }

 String permissionName(String mode){return "full".equals(mode)?("antigravity".equals(agentId)?"Turbo":"完全访问"):"auto".equals(mode)?"自动审核":"ask".equals(mode)?"需要审批":"自定义权限";}
 void readPermissions(){if(thread.isEmpty()){notice("请先在侧边栏选择会话");return;}try{notice("正在读取当前会话权限…");call("session.permissions.read",new JSONObject().put("threadId",thread));}catch(Exception ex){notice("权限读取失败");}}

 void showPermissions() {
   final String target=thread;final JSONObject config=permissionConfig;
   if(config==null)return;
   DialogUi.Sheet sheet=popupUi.create("会话设置", "执行权限", "当前："+permissionName(config.optString("mode"))+" · 仅应用于这个会话");
   if(!config.optBoolean("editable")) {
     sheet.content.addView(popupUi.label("当前会话暂时无法修改权限。请在任务结束后重试，或在电脑端调整。"));
     sheet.setPrimary("知道了",sheet::dismiss);sheet.show();return;
   }
   String[] modes=(config.optBoolean("allowFullAccess")||connectorAllowFullAccess)?new String[]{"ask","auto","full"}:new String[]{"ask","auto"};
   String[] details={"需要授权时由你确认，再继续执行。", "由 " + agentLabel + " 自动审核权限请求。", "允许在电脑用户权限范围内执行命令和访问文件。"};
   int initial=-1;
   for(int i=0;i<modes.length;i++)if(modes[i].equals(config.optString("mode")))initial=i;
   final int[] selected={initial};
   LinearLayout cards=new LinearLayout(this);cards.setOrientation(1);sheet.content.addView(cards);
   final Runnable[] draw=new Runnable[1];
   draw[0]=()->{
     cards.removeAllViews();
     for(int i=0;i<modes.length;i++) {
       final int n=i;
       cards.addView(popupUi.actionCard(permissionName(modes[i]),details[i],selected[0]==i,()->{selected[0]=n;draw[0].run();}));
     }
     sheet.setPrimaryEnabled(selected[0]>=0);
   };
   if(!config.optBoolean("allowFullAccess"))sheet.content.addView(popupUi.label("此电脑尚未开放完全访问。"));
   sheet.setSecondary("取消",sheet::dismiss);
   sheet.setPrimary("保存权限",()->{
     if(!thread.equals(target)){sheet.setError("当前会话已切换，请重新打开权限设置。");return;}
     if(!ready){sheet.setError("电脑连接已断开，请重新连接后再保存。");return;}
     if(selected[0]<0)return;
     String mode=modes[selected[0]];
     if(mode.equals(config.optString("mode"))){sheet.dismiss();return;}
     Runnable save=()->{
       if(!thread.equals(target))return;
       if(!ready){sheet.setError("电脑连接已断开，请重新连接后再保存。");return;}
       try {
         JSONObject payload=new JSONObject().put("threadId",target).put("mode",mode);
         if(config.has("settingsToken"))payload.put("settingsToken",config.get("settingsToken"));
         sheet.dismiss();call("session.permissions.update",payload);notice("正在保存权限…");
       } catch(Exception ex){sheet.setError("无法保存权限，请重试。");}
     };
     if("full".equals(mode)) {
       DialogUi.Sheet confirm=popupUi.create("权限确认", "启用完全访问？", "此设置仅应用于当前会话。");
       confirm.content.addView(popupUi.label(agentLabel + " 将能在当前电脑用户的权限范围内执行命令和访问文件。"));
       confirm.setSecondary("返回",confirm::dismiss);
       confirm.setPrimary("确认启用",()->{confirm.dismiss();save.run();});confirm.show();
     } else save.run();
   });
   draw[0].run();sheet.show();
 }


 void openConversation(JSONObject item) {
   showApprovalStatus(false,null);activeApproval=null;promptedApprovalId="";dismissApprovalDialog();
   prefs.edit().putString(draftKey(),draft.getText().toString()).apply();
   generation++;thread=item.optString("id");conversationTitle=item.optString("title",item.optString("name","会话"));
   models.select(thread,ready);
   prefs.edit().putString("thread:"+selectedDeviceId,thread).putString("title:"+selectedDeviceId,conversationTitle).apply();
   historyRequestId="";historyDirty=false;historyLoaded=false;historySignature="";
   draft.setText(prefs.getString(draftKey(),""));
   historyMessages=new ArrayList<>();streamText="";streamTurnId="";
   cancelHistoryPoll();forceHistoryBottom=true;
   updateNotificationWatch();
   showHistoryPlaceholder("正在加载会话…","正在从电脑读取最新记录");readHistory(true);
 }

 String draftKey(){return "draft:"+selectedDeviceId+":"+thread;}

 private void restoreRejectedDraft(String device,String target,String id) {
   boolean current=selectedDeviceId.equals(device)&&thread.equals(target);
   String key="draft:"+device+":"+target;
   String existing=current?draft.getText().toString():prefs.getString(key,"");
   if(!existing.isEmpty())return;
   for(SendLedger.Entry entry:sends.entries(device,target)) {
     if(entry.id.equals(id)&&SendLedger.FAILED.equals(entry.state)) {
       prefs.edit().putString(key,entry.text).apply();
       if(current)draft.setText(entry.text);
       return;
     }
   }
 }

 void refresh() {
   if(thread.isEmpty()){call("sessions.list",new JSONObject());return;}
   readHistory(false);
 }

 void readHistory(boolean initial) {
   if(!ready||thread.isEmpty()||!foreground)return;
   if(!historyRequestId.isEmpty()&&pending.containsKey(historyRequestId)){historyDirty=true;return;}
   cancelHistoryPoll();historyReadStartedAt=SystemClock.uptimeMillis();historyDirty=false;
   try {
     if(initial&&!historyLoaded)showHistoryPlaceholder("正在加载会话…","正在从电脑读取最新记录");
     historyRequestId=call("session.read",new JSONObject().put("threadId",thread));
     if(historyRequestId==null)historyRequestId="";
   }catch(Exception error){notice("无法请求会话记录，请重试。");scheduleHistory(HISTORY_RETRY_INTERVAL_MS);}
 }

 void cancelHistoryPoll() {
   syncHandler.removeCallbacks(historyPoll);historyPollAt=0;
 }

 void scheduleNextHistory() {
   // Keep the normal cadence while leaving a gap after unusually slow reads.
   long elapsed=SystemClock.uptimeMillis()-historyReadStartedAt;
   scheduleHistory(Math.max(200,HISTORY_SYNC_INTERVAL_MS-elapsed));
 }

 void scheduleHistory(long delay) {
   if(!foreground||!ready||thread.isEmpty())return;
   long due=SystemClock.uptimeMillis()+delay;
   if(historyPollAt!=0&&historyPollAt<=due)return;
   cancelHistoryPoll();historyPollAt=due;syncHandler.postAtTime(historyPoll,due);
 }

 void handleLiveEvent(JSONObject frame) {
   JSONObject payload=frame.optJSONObject("payload");
   String target=payload==null?"":payload.optString("threadId");
   String event=frame.optString("event");
   if(event.equals("turn.started")&&payload!=null&&thread.isEmpty()&&!newSessionRequestId.isEmpty()&&newSessionRequestId.equals(frame.optString("requestId"))) {
     if(!target.isEmpty())adoptNewSession(target,newSessionPendingText);
   }
   if(!target.isEmpty()&&!target.equals(thread))return;
   if(thread.isEmpty())return;
   if(event.equals("approval.requested")&&payload!=null) {
     String approvalId=payload.optString("approvalId");
     if(!approvalId.isEmpty()){
       try {
         JSONObject item=new JSONObject().put("approvalId",approvalId).put("threadId",target.isEmpty()?thread:target)
             .put("kind",payload.optString("kind","action")).put("summary",payload.optString("summary","")).put("actionable",true);
         activeApproval=item;showApprovalStatus(true,item);
         if(!approvalId.equals(promptedApprovalId))openApprovalDialog(item);
       } catch(JSONException ignored){}
     }
   } else if(event.equals("approval.resolved")) {
     activeApproval=null;promptedApprovalId="";dismissApprovalDialog();showApprovalStatus(false,null);
   } else if((event.equals("task.notification")&&payload!=null&&"approval".equals(payload.optString("kind")))
      ||(event.equals("desktop.state")&&approvalStatus.getVisibility()==View.VISIBLE))refreshApprovalStatus();
   if(event.equals("turn.delta")&&payload!=null) {
     String turn=payload.optString("turnId");
     if(!turn.equals(streamTurnId)){streamTurnId=turn;streamText="";}
     streamText+=payload.optString("delta");renderConversation(false);notice(agentLabel+" 正在回复…");
   } else if(event.equals("turn.final")&&payload!=null) {
     streamTurnId=payload.optString("turnId");streamText=payload.optString("text",streamText);
     renderConversation(false);
   }
   // Coalesce events without postponing an earlier sync.
   scheduleHistory(event.equals("turn.delta")?800:250);
 }

 String historyFingerprint(List<ConversationHistory.Message> rows) {
   StringBuilder result=new StringBuilder();
   for(ConversationHistory.Message row:rows)result.append(row.id).append('\u0000').append(row.kind).append('\u0000').append(row.text).append('\u0001');
   return result.toString();
 }

 void reconcileOutgoing() {
   List<SendLedger.SeenUser> users=new ArrayList<>();
   for(ConversationHistory.Message row:historyMessages)if("user".equals(row.kind))users.add(new SendLedger.SeenUser(row.id,row.text));
   sends.reconcile(selectedDeviceId,thread,users);
 }

 boolean hasPendingSend() {
   for(SendLedger.Entry entry:sends.entries(selectedDeviceId,thread))
     if(entry.state.equals("pending")||entry.state.equals("receipt"))return true;
   return false;
 }

 private void updateConversationHeader() {
   String fallback = "antigravity".equals(agentId) ? "Antigravity · AI Anywhere" : "AI Anywhere";
   appTitle.setText(thread.isEmpty() || conversationTitle.trim().isEmpty()
       ? fallback : conversationTitle);
 }

 private void showNoConversation() {
   showHistoryPlaceholder("尚未选择会话", ready ? "打开会话列表或新建会话，开始发送指令。" : "在会话列表中打开记录，继续发送消息。");
   LinearLayout actions = new LinearLayout(this);
   actions.setOrientation(LinearLayout.HORIZONTAL);
   welcomeAction = button("", () -> {
     if (ready) openSessions();
     else if (relayAuthenticated) devices();
     else connection();
   });
   actions.addView(welcomeAction);
   secondaryWelcomeAction = button("新建会话", this::openNewSessionDialog);
   LinearLayout.LayoutParams secLayout = new LinearLayout.LayoutParams(-2, -2);
   secLayout.setMarginStart(dp(8));
   secLayout.topMargin = dp(5);
   secondaryWelcomeAction.setLayoutParams(secLayout);
   secondaryWelcomeAction.setVisibility(ready ? View.VISIBLE : View.GONE);
   actions.addView(secondaryWelcomeAction);
   LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-2, -2);
   layout.setMarginStart(dp(7));
   layout.topMargin = dp(4);
   body.addView(actions, layout);
   styleWelcomeAction();
   updateWelcomeAction();
 }

 private void styleWelcomeAction() {
   welcomeAction.setTextColor(palette.onAccent);
   welcomeAction.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
   welcomeAction.setBackground(buttonSurface(palette.accent, 24));
   if (secondaryWelcomeAction != null) styleButton(secondaryWelcomeAction);
 }

 private void updateWelcomeAction() {
   if (welcomeAction != null) {
     String label = ready ? "打开会话列表" : relayAuthenticated ? "选择电脑" : "连接电脑";
     if (!label.contentEquals(welcomeAction.getText())) welcomeAction.setText(label);
   }
   if (secondaryWelcomeAction != null) {
     secondaryWelcomeAction.setVisibility(ready ? View.VISIBLE : View.GONE);
   }
 }

 void showHistoryPlaceholder(String title,String detail) {
   updateConversationHeader();
   welcomeAction = null;
   secondaryWelcomeAction = null;
   body.removeAllViews();
   TextView heading = text(title, 22);
   heading.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
   heading.setTextIsSelectable(false);
   heading.setPadding(dp(10), dp(34), dp(10), 0);
   body.addView(heading);
   TextView description = text(detail, 14);
   description.setTextIsSelectable(false);
   description.setPadding(dp(10), dp(7), dp(10), dp(10));
   description.setTag(HistoryTone.MUTED);
   colorHistory(description);
   body.addView(description);
 }

 void renderConversation(boolean forceBottom) {
   if(thread.isEmpty()){showNoConversation();return;}
   updateConversationHeader();
   int oldY=historyScroll.getScrollY();
   boolean following=forceBottom||body.getHeight()-oldY-historyScroll.getHeight()<dp(100);
   welcomeAction = null;
   secondaryWelcomeAction = null;
   body.removeAllViews();
   for(ConversationHistory.Message row:historyMessages)addMessage(row.kind,row.text,"");
   for(SendLedger.Entry entry:sends.entries(selectedDeviceId,thread)) {
     if(entry.state.equals("confirmed"))continue;
     String label=entry.state.equals("pending")?"发送中…":entry.state.equals("receipt")?"电脑已收到，等待确认…":entry.state.equals("accepted")?"已发送，等待记录同步":entry.state.equals("failed")?sendError(entry.detail):"结果待确认，请先同步记录，勿重复发送";
     addMessage("user",entry.text,label);
   }
   if(!streamText.isEmpty())addMessage("assistant",streamText,"正在回复…");
   if (body.getChildCount() == 0) {
     if (historyLoaded) showHistoryPlaceholder("暂无文字消息", "发送消息后，会在这里显示对话。");
     else showHistoryPlaceholder("会话暂未加载", ready ? "正在从电脑读取最新记录。" : "连接电脑后会自动同步。");
   }
   historyScroll.post(() -> historyScroll.scrollTo(0,
       following ? Math.max(0, body.getHeight() - historyScroll.getHeight()) : oldY));
 }

 void addMessage(String kind,String value,String state) {
   if(value==null||value.isEmpty())return;
   LinearLayout card=new LinearLayout(this);card.setOrientation(1);
   boolean user=kind.equals("user");
   card.setTag(user ? HistoryTone.USER_CARD : HistoryTone.ASSISTANT_CARD);
   if (!user) {
     TextView role=text(kind.equals("assistant")?agentLabel:kind.equals("progress")?"任务进度":"会话提示",11);
     role.setTextIsSelectable(false);
     role.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
     role.setPadding(dp(15),dp(10),dp(15),0);
     role.setTag(HistoryTone.MUTED);
     card.addView(role);
   }
   MessageLinks.Rendered rendered = MessageLinks.render(value);
   TextView message = text(rendered.text,16);
   message.setPadding(dp(15), dp(user ? 10 : 4), dp(15), dp(state.isEmpty() ? 11 : 4));
   message.setLineSpacing(dp(4), 1.04f);
   if (user) message.setTag(HistoryTone.USER_TEXT);
   if (!rendered.links.isEmpty()) {
     android.text.SpannableString linked = new android.text.SpannableString(rendered.text);
     for (MessageLinks.Link link : rendered.links) {
       linked.setSpan(new android.text.style.URLSpan(link.url) {
         @Override public void onClick(View view) { openMessageLink(getURL()); }
       }, link.start, link.end, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
     }
     message.setText(linked, TextView.BufferType.SPANNABLE);
     message.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
   }
   card.addView(message);
   if(!state.isEmpty()) {
     TextView badge=text(state,11);
     badge.setTextIsSelectable(false);
     badge.setPadding(dp(15),0,dp(15),dp(9));
     badge.setTag(state.startsWith("发送失败") ? HistoryTone.ERROR : user ? HistoryTone.USER_META : HistoryTone.MUTED);
     card.addView(badge);
   }
   colorHistory(card);
   LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(user ? -2 : -1, -2);
   layout.gravity = user ? Gravity.END : Gravity.START;
   layout.setMarginStart(user ? dp(52) : 0);
   layout.setMarginEnd(user ? 0 : dp(16));
   layout.topMargin = dp(4);
   layout.bottomMargin = dp(8);
   body.addView(card, layout);
 }

 private void openMessageLink(String address) {
   String url = MessageLinks.webUrl(address);
   if (url == null) return;
   try {
     startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
   } catch (ActivityNotFoundException | SecurityException error) {
     notice("手机没有能打开此链接的应用。");
   }
 }

 private static String sendError(String error) {
   if(DESKTOP_INPUT_PIPE_MISSING.equals(error))return "桌面原生输入通道不可用，消息未发送";
   if("desktop_text_delivery_unavailable".equals(error)||error.startsWith("desktop_tool_unavailable:"))
     return "发送失败：桌面文本通道暂不可用";
   if(deliveryUncertain(error))return "结果待确认，请先同步记录，勿重复发送";
   return "发送失败："+error;
 }

 private static boolean deliveryUncertain(String error) {
   return "desktop_delivery_unknown".equals(error)||error.contains("timeout")
       ||error.contains("uncertain")||error.contains("unconfirmed");
 }

 void submit() {
   String value=draft.getText().toString().trim();
   if(value.isEmpty()||thread.isEmpty()){notice("先选择会话并输入指令");return;}
   if(!ready){notice("电脑连接已断开，草稿已保留");return;}
   if(!historyLoaded){notice("正在读取会话，请加载完成后发送");return;}
   if(hasPendingSend()){notice("上一条指令尚未确认，请稍候");return;}
   if(models.isUpdating()){notice("模型设置正在保存，请稍候");return;}
   try {
     Set<String> baseline=new HashSet<>();for(ConversationHistory.Message row:historyMessages)if("user".equals(row.kind))baseline.add(row.id);
     JSONObject payload=new JSONObject().put("threadId",thread).put("text",value).put("allowDesktopTextFallback",true);
     String id=call("turn.start",payload);
     if(id==null)return;
     sends.discardRejectedText(selectedDeviceId,thread,value);
     sends.begin(id,selectedDeviceId,thread,value,baseline);
     draft.setText("");prefs.edit().putString(draftKey(),"").apply();
     renderConversation(true);notice("正在发送到电脑…");scheduleHistory(400);
   }catch(Exception error){notice("消息未发出，草稿已保留");}
 }

 protected void onActivityResult(int req,int result,Intent data) {
   super.onActivityResult(req,result,data);
   if(req!=88)return;
   if(result==RESULT_OK&&data!=null) {
     String value=data.getStringExtra("pairing");if(value==null)return;
     connectionPairDraft=value;scannedPair=value;
   }
   connection();
   if(result==RESULT_OK&&connectionDialog!=null) {
     try {
       android.net.Uri u=validatedServer(connectionServerDraft.isEmpty()?server:connectionServerDraft);
       android.net.Uri pair=android.net.Uri.parse(scannedPair);
       if(!u.getHost().equalsIgnoreCase(pair.getHost())||u.getPort()!=pair.getPort())
         connectionDialog.setError("二维码来自其他服务器，请核对上面的服务器地址。");
       else connectionDialog.setError("");
     } catch(Exception ignored){}
   }
 }

 android.net.Uri validatedServer(String value) {
   android.net.Uri uri=android.net.Uri.parse(value);
   if(!"https".equals(uri.getScheme())||uri.getHost()==null||uri.getHost().isEmpty()||uri.getUserInfo()!=null
      ||uri.getQuery()!=null||uri.getFragment()!=null||(!"".equals(uri.getPath())&&!"/".equals(uri.getPath())))
     throw new IllegalArgumentException("请输入 HTTPS 服务器地址，例如 https://example.com:8443/");
   return uri;
 }

 String connectionError(JSONObject event) {
   int code=event.optInt("code");
   if(code==4403&&event.optBoolean("directLogin"))return "此设备的登录已失效，请重新登录团队账号。";
   if(code==4003)return "配对链接无效、已使用或已过期，请重新扫码。";
   if(code==4403||code==4407)return "这台手机尚未授权，请扫码完成配对。";
   if(code==4429)return "尝试次数过多，请稍后重试。";
   if(code==4001)return "连接超时，请检查网络后重试。";
   return event.optString("message","连接失败，请检查网络和服务器地址。");
 }

 void dismissTeamDialog() {
   if(teamDialog!=null){DialogUi.Sheet previous=teamDialog;teamDialog=null;previous.dismiss();}
 }

 void showTeamLogin(boolean setup,boolean setupPending,int connection) {
   dismissTeamDialog();
   if(setupPending) {
     DialogUi.Sheet sheet=popupUi.create("团队账号","等待管理员设置",relayOrigin(server));
     teamDialog=sheet;
     sheet.content.addView(popupUi.label("此服务器还没有管理员账号。服务器管理员完成初始化后，点「重新连接」登录。"));
     sheet.setSecondary("取消",sheet::dismiss);
     sheet.setPrimary("重新连接",()->{dismissTeamDialog();js("connect("+JSONObject.quote(server)+", '')");});
     sheet.dialog.setOnDismissListener(ignored->{if(teamDialog==sheet){teamDialog=null;js("cancelConnection()");}});
     notice("等待管理员设置");sheet.show();return;
   }
   String title=setup?"设置首个团队管理员":"登录团队账号";
   DialogUi.Sheet sheet=popupUi.create("AI Anywhere",title,relayOrigin(server));
   teamDialog=sheet;
   sheet.content.addView(popupUi.label("用户名"));
   EditText username=popupUi.field("团队用户名","",false);
   sheet.content.addView(username);
   sheet.content.addView(popupUi.label("密码"));
   EditText password=popupUi.field(setup?"至少 12 个字符":"输入密码","",false);
   password.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
   password.setSingleLine(true);password.setSaveEnabled(false);
   sheet.content.addView(password);
   sheet.setSecondary("取消",sheet::dismiss);
   sheet.setPrimary(setup?"设置管理员":"登录",()->{
     String name=username.getText().toString().trim(),secret=password.getText().toString();
     if(name.isEmpty()||secret.isEmpty()){sheet.setError("请输入用户名和密码。");return;}
     sheet.setError("");sheet.setBusy(true,"正在验证…");
     js("teamSignIn("+connection+","+JSONObject.quote(name)+","+JSONObject.quote(secret)+")");
     password.setText("");
   });
   sheet.dialog.setOnDismissListener(ignored->{
     password.setText("");
     if(teamDialog==sheet){teamDialog=null;js("cancelConnection()");notice("已退出团队登录。");}
   });
   notice(title);sheet.show();
 }

 void confirmTeamLogout() {
   DialogUi.Sheet sheet=popupUi.create("团队账号","退出 "+teamUsername+"？","此手机下次连接时需要重新登录。");
   sheet.setSecondary("取消",sheet::dismiss);
   sheet.setPrimary("退出",()->{sheet.dismiss();js("teamSignOut()");});
   sheet.show();
 }

 void finishConnectionError(String message) {
   if(connectionBusy){connectAfterLoad=false;pendingPairCredential=null;js("cancelConnection()");}
   connectionBusy=false;connectionAttempt++;
   connectionDialog.setError(message);
   connectionDialog.setBusy(false, "");connectionDialog.setPrimaryEnabled(true);
 }

 void connection() {
   if(connectionDialog!=null&&connectionDialog.dialog.isShowing())return;
   DialogUi.Sheet sheet=popupUi.create("连接设置", "连接团队服务器", "核对服务器地址后，使用团队用户名和密码登录。");
   connectionDialog=sheet;
   final boolean[] completed={false};
   completeConnection=()->{completed[0]=true;connectionBusy=false;connectionAttempt++;scannedPair="";connectionServerDraft="";connectionPairDraft="";sheet.dismiss();};
   sheet.content.addView(popupUi.label("服务器地址"));
   EditText url=popupUi.field("https://example.com:8443/",connectionServerDraft.isEmpty()?server:connectionServerDraft,false);
   url.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_URI);
   sheet.content.addView(url);
   LinearLayout legacyPairing=new LinearLayout(this);
   legacyPairing.setOrientation(LinearLayout.VERTICAL);
   boolean showPairing=!connectionPairDraft.isEmpty()||!scannedPair.isEmpty();
   legacyPairing.setVisibility(showPairing?View.VISIBLE:View.GONE);
   View legacyLink=popupUi.actionLink("使用配对链接","适用于仅支持配对的旧版中继。",()->legacyPairing.setVisibility(View.VISIBLE));
   if(!showPairing)sheet.content.addView(legacyLink);
   sheet.content.addView(legacyPairing);
   legacyPairing.addView(popupUi.actionLink("扫码配对", "扫描电脑提供的二维码，自动填入配对信息。",()->{
     connectionServerDraft=url.getText().toString().trim();connectionPairDraft="";
     scannedPair="";sheet.dismiss();
     startActivityForResult(new Intent(this,ScanActivity.class),88);
   }));
   legacyPairing.addView(popupUi.label("或粘贴配对链接"));
   EditText pair=popupUi.field("粘贴完整配对链接",connectionPairDraft.isEmpty()?scannedPair:connectionPairDraft,true);
   pair.setMaxLines(3);
   pair.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_URI|android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
   legacyPairing.addView(pair);
   sheet.setSecondary("取消",sheet::dismiss);
   sheet.setPrimary("连接",()->{
     if(connectionBusy)return;
     String target=url.getText().toString().trim(),credential=pair.getText().toString().trim();
     android.net.Uri uri;
     try {uri=validatedServer(target);}catch(Exception error){sheet.setError(error.getMessage());url.requestFocus();return;}
     if(!credential.isEmpty()) {
       android.net.Uri pairing=android.net.Uri.parse(credential);
       String fragment=pairing.getFragment();
       if(!"https".equals(pairing.getScheme())||pairing.getUserInfo()!=null||pairing.getHost()==null
          ||fragment==null||!fragment.matches("pair=v1\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{43}")) {
         sheet.setError("配对链接格式不完整，请重新扫码或粘贴完整链接。");pair.requestFocus();return;
       }
       if(!uri.getHost().equalsIgnoreCase(pairing.getHost())||uri.getPort()!=pairing.getPort()) {
         sheet.setError("配对链接与服务器地址不一致，请核对后重试。");return;
       }
     }
     if(!engineLoaded){sheet.setError("连接组件正在准备，请稍后重试。");return;}
     connectionServerDraft=target;connectionPairDraft=credential;connectionBusy=true;
     sheet.setError("");sheet.setBusy(true,"正在连接…");
     notice("正在连接并验证设备…");
     android.view.inputmethod.InputMethodManager keyboard=(android.view.inputmethod.InputMethodManager)getSystemService(INPUT_METHOD_SERVICE);
     if(keyboard!=null)keyboard.hideSoftInputFromWindow(pair.getWindowToken(),0);
     invalidateRelay();renderConversation(false);
     String normalized="https://"+uri.getAuthority()+"/";
     if(!server.equals(normalized)) {
       notifications.clear();notificationTarget=null;
       server=normalized;prefs.edit().putString("server",server).apply();
       engineLoaded=false;connectAfterLoad=true;pendingPairCredential=credential;
       engine.loadUrl(server+"__native/engine.html");
     } else js("connect("+JSONObject.quote(server)+","+JSONObject.quote(credential)+")");
     final int attempt=++connectionAttempt;
     new Handler().postDelayed(()->{
       if(connectionBusy&&attempt==connectionAttempt&&connectionDialog==sheet)
         finishConnectionError("连接未确认，请检查网络后重试。");
     },20000);
   });
   sheet.dialog.setOnDismissListener(dialog->{
     if(completed[0])return;
     if(connectionBusy&&connectionDialog==sheet){connectAfterLoad=false;pendingPairCredential=null;connectionAttempt++;js("cancelConnection()");notice("已取消连接");}
     connectionBusy=false;
     connectionServerDraft=url.getText().toString().trim();
     connectionPairDraft=pair.getText().toString().trim();
   });
   sheet.show();
 }

protected void onResume(){super.onResume();foreground=true;if(accounts!=null)accounts.setForeground(true);if(phoneShell!=null)phoneShell.setForeground(true);if(engine!=null){engine.onResume();if(engineLoaded)js("setForeground(true)");}updateNotificationWatch();if(ready&&!thread.isEmpty())scheduleHistory(0);}
protected void onPause(){foreground=false;if(accounts!=null)accounts.setForeground(false);if(phoneShell!=null)phoneShell.setForeground(false);if(engineLoaded)js("setForeground(false)");cancelHistoryPoll();if(draft!=null&&prefs!=null)prefs.edit().putString(draftKey(),draft.getText().toString()).apply();super.onPause();}
protected void onDestroy(){if(accounts!=null)accounts.close();if(models!=null)models.select("",false);if(phoneShell!=null)phoneShell.close();dismissApprovalDialog();syncHandler.removeCallbacksAndMessages(null);dismissDeviceSheet();if(connectionDialog!=null)connectionDialog.dismiss();if(sessionDrawer!=null)sessionDrawer.dismiss();if(actionsSheet!=null)actionsSheet.dismiss();engine.destroy();super.onDestroy();}

 private void resetAgentStatus() {
   agentId = "codex";
   agentLabel = "Codex";
   agentTierName = "";
   accountControlAvailable = true;
   connectorAllowFullAccess = false;
   connectorDefaultPermission = "ask";
   allowedRoots.clear();
   newSessionRequestId = "";
   newSessionPendingText = "";
   newSessionPendingCwd = "";
   updateConversationHeader();
 }

 private void applyConnectorStatus(JSONObject data) {
   String nextAgent = data.optString("agent", "codex").trim();
   agentId = nextAgent.isEmpty() ? "codex" : nextAgent;
   String nextLabel = data.optString("agentLabel", "").trim();
   agentLabel = !nextLabel.isEmpty() ? nextLabel : ("antigravity".equals(agentId) ? "Antigravity" : "Codex");
   JSONObject caps = data.optJSONObject("capabilities");
   accountControlAvailable = caps == null || caps.optBoolean("accountControl", !"antigravity".equals(agentId));
   connectorAllowFullAccess = caps != null && caps.optBoolean("fullAccess", false);
   String defaultMode = caps == null ? "ask" : caps.optString("defaultPermissionMode", "ask");
   connectorDefaultPermission = ("full".equals(defaultMode) && connectorAllowFullAccess) || "auto".equals(defaultMode) ? defaultMode : "ask";
   JSONObject details = data.optJSONObject("agentDetails");
   JSONObject tier = details != null ? details.optJSONObject("tier") : null;
   agentTierName = tier != null ? tier.optString("name", "") : "";
   allowedRoots.clear();
   JSONArray roots = data.optJSONArray("allowedRoots");
   if (roots != null) {
     for (int i = 0; i < roots.length(); i++) {
       String path = roots.optString(i, "").trim();
       if (!path.isEmpty()) allowedRoots.add(path);
     }
   }
   updateConversationHeader();
   if (!thread.isEmpty()) renderConversation(false);
   else if (welcomeAction != null) updateWelcomeAction();
 }

 private void openAgentInfo() {
   DialogUi.Sheet sheet = popupUi.create("执行后端", agentLabel, "当前电脑由 " + agentLabel + " 驱动，登录凭据由电脑端 CLI 管理。");
   if (!agentTierName.isEmpty()) {
     sheet.content.addView(popupUi.label("账号等级：" + agentTierName));
   }
   if (!allowedRoots.isEmpty()) {
     StringBuilder paths = new StringBuilder("允许的工作目录：");
     for (String root : allowedRoots) paths.append('\n').append(root);
     sheet.content.addView(popupUi.label(paths.toString()));
   }
   sheet.setPrimary("关闭", sheet::dismiss);
   sheet.show();
 }

 private void dismissApprovalDialog() {
   if (approvalDialog != null) {
     DialogUi.Sheet dialog = approvalDialog;
     approvalDialog = null;
     dialog.dismiss();
   }
 }

 private void openApprovalDialog(JSONObject item) {
   if (item == null || !ready) return;
   String approvalId = item.optString("approvalId", "");
   if (approvalId.isEmpty()) return;
   promptedApprovalId = approvalId;
   dismissApprovalDialog();
   String kind = item.optString("kind", "action");
   String kindLabel = "command".equals(kind) ? "命令执行审批"
       : "file-change".equals(kind) ? "文件修改审批"
       : "mcp-tool".equals(kind) ? "MCP 工具审批" : "操作审批";
   DialogUi.Sheet sheet = popupUi.create(agentLabel, kindLabel, "确认是否允许执行此操作。");
   approvalDialog = sheet;
   sheet.dialog.setOnDismissListener(ignored -> { if (approvalDialog == sheet) approvalDialog = null; });
   String summary = item.optString("summary", "").trim();
   TextView detail = text(summary.isEmpty() ? kindLabel : summary, 14);
   detail.setPadding(dp(10), dp(10), dp(10), dp(10));
   detail.setBackground(surface(palette.cardSurface, 12));
   sheet.content.addView(detail, new LinearLayout.LayoutParams(-1, -2));
   sheet.setSecondary("拒绝", () -> respondApproval(approvalId, false));
   sheet.setPrimary("允许", () -> respondApproval(approvalId, true));
   sheet.show();
 }

 private void respondApproval(String approvalId, boolean approved) {
   if (!ready) { notice("电脑连接已断开"); return; }
   try {
     call("approval.respond", new JSONObject()
         .put("approvalId", approvalId)
         .put("threadId", thread)
         .put("approved", approved));
     dismissApprovalDialog();
     notice(approved ? "已发送允许决定…" : "已发送拒绝决定…");
   } catch (JSONException ignored) {}
 }

 private void adoptNewSession(String createdThreadId, String promptText) {
   if (createdThreadId == null || createdThreadId.isEmpty()) return;
   if (thread.equals(createdThreadId)) return;
   thread = createdThreadId;
   String firstLine = promptText == null ? "" : promptText.split("\\r?\\n", 2)[0].trim();
   if (firstLine.length() > 80) firstLine = firstLine.substring(0, 80);
   conversationTitle = firstLine.isEmpty() ? "新会话" : firstLine;
   prefs.edit().putString("thread:" + selectedDeviceId, thread)
       .putString("title:" + selectedDeviceId, conversationTitle).apply();
   historyMessages = new ArrayList<>();
   historySignature = "";
   historyLoaded = true;
   streamText = "";
   streamTurnId = "";
   models.select(thread, ready);
   updateNotificationWatch();
   updateConversationHeader();
 }

 private void openNewSessionDialog() {
   if (!ready) { notice("请先连接电脑"); return; }
   List<String> candidates = new ArrayList<>();
   Set<String> seen = new HashSet<>();
   String savedCwd = prefs.getString("newSessionCwd:" + selectedDeviceId, "").trim();
   if (!savedCwd.isEmpty() && seen.add(savedCwd.toLowerCase(Locale.ROOT))) candidates.add(savedCwd);
   for (String root : allowedRoots) {
     if (root != null && !root.trim().isEmpty() && seen.add(root.trim().toLowerCase(Locale.ROOT))) candidates.add(root.trim());
   }
   for (int i = 0; i < sessionCatalog.length() && candidates.size() < 6; i++) {
     JSONObject s = sessionCatalog.optJSONObject(i);
     String cwd = s == null ? "" : s.optString("cwd", "").trim();
     if (!cwd.isEmpty() && seen.add(cwd.toLowerCase(Locale.ROOT))) candidates.add(cwd);
   }
   String initialCwd = candidates.isEmpty() ? "" : candidates.get(0);
   DialogUi.Sheet sheet = popupUi.create(agentLabel, "新建会话", "选择项目目录并发送第一条消息。");
   if (!candidates.isEmpty()) sheet.content.addView(popupUi.label("可用工作目录"));
   EditText cwdField = popupUi.field("例如 D:\\project", initialCwd, false);
   LinearLayout candidateBox = new LinearLayout(this);
   candidateBox.setOrientation(LinearLayout.VERTICAL);
   final String[] chosenCwd = {initialCwd};
   final Runnable[] drawCandidates = new Runnable[1];
   drawCandidates[0] = () -> {
     candidateBox.removeAllViews();
     for (String dir : candidates) {
       candidateBox.addView(popupUi.actionCard(sessionWorkspaceName(dir), dir,
           dir.equalsIgnoreCase(chosenCwd[0]), () -> {
             chosenCwd[0] = dir;
             cwdField.setText(dir);
             drawCandidates[0].run();
           }));
     }
   };
   if (!candidates.isEmpty()) {
     drawCandidates[0].run();
     sheet.content.addView(candidateBox);
   }
   sheet.content.addView(popupUi.label("项目目录"));
   sheet.content.addView(cwdField);
   sheet.content.addView(popupUi.label("第一条消息"));
   EditText promptField = popupUi.field("告诉 " + agentLabel + " 要做什么…", "", true);
   sheet.content.addView(promptField);
   String[] modes = connectorAllowFullAccess ? new String[]{"ask", "auto", "full"} : new String[]{"ask", "auto"};
   final String[] selectedMode = {null};
   sheet.content.addView(popupUi.label("执行权限"));
   LinearLayout modeBox = new LinearLayout(this);
   modeBox.setOrientation(LinearLayout.VERTICAL);
   final Runnable[] drawModes = new Runnable[1];
   drawModes[0] = () -> {
     modeBox.removeAllViews();
     for (String m : modes) {
       modeBox.addView(popupUi.actionCard(permissionName(m), null, m.equals(selectedMode[0] == null ? connectorDefaultPermission : selectedMode[0]), () -> {
         selectedMode[0] = m;
         drawModes[0].run();
       }));
     }
   };
   drawModes[0].run();
   sheet.content.addView(modeBox);
   sheet.setSecondary("取消", sheet::dismiss);
   sheet.setPrimary("创建并发送", () -> {
     if (!ready) { sheet.setError("电脑连接已断开，请重试。"); return; }
     String cwd = cwdField.getText().toString().trim();
     String textVal = promptField.getText().toString().trim();
     if (cwd.isEmpty()) { sheet.setError("请填写工作目录。"); cwdField.requestFocus(); return; }
     if (textVal.isEmpty()) { sheet.setError("请输入第一条消息。"); promptField.requestFocus(); return; }
     try {
       JSONObject payload = new JSONObject().put("threadId", "").put("cwd", cwd).put("text", textVal);
       if (selectedMode[0] != null) payload.put("permissionMode", selectedMode[0]);
       String id = call("turn.start", payload);
       if (id == null) return;
       newSessionRequestId = id;
       newSessionPendingText = textVal;
       newSessionPendingCwd = cwd;
       prefs.edit().putString("newSessionCwd:" + selectedDeviceId, cwd).apply();
       thread = "";
       historyMessages = new ArrayList<>();
       historySignature = "";
       historyLoaded = false;
       streamText = "";
       streamTurnId = "";
       conversationTitle = "";
       sheet.dismiss();
       showHistoryPlaceholder("正在创建会话…", "已发送到 " + agentLabel + "，等待返回结果。");
     } catch (JSONException ex) {
       sheet.setError("无法发起请求，请重试。");
     }
   });
   sheet.show();
 }
}
