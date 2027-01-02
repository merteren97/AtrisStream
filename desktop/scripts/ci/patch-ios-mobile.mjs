import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function resolveDesktopDir() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, "src-tauri", "gen", "apple"))) {
    return cwd;
  }
  const nested = path.join(cwd, "desktop");
  if (fs.existsSync(path.join(nested, "src-tauri", "gen", "apple"))) {
    return nested;
  }
  throw new Error(`Generated Apple project not found under ${cwd}/src-tauri/gen/apple. Run 'tauri ios init' first.`);
}

function findInfoPlists(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "build" || entry.name === "Pods" || entry.name.endsWith(".xcodeproj")) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findInfoPlists(fullPath));
    } else if (entry.isFile() && (entry.name === "Info.plist" || entry.name.endsWith("-Info.plist"))) {
      results.push(fullPath);
    }
  }
  return results;
}

function setPlistString(xml, key, value) {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`);
  if (pattern.test(xml)) {
    return xml.replace(pattern, `$1${value}$3`);
  }
  return xml.replace("</dict>", `\t<key>${key}</key>\n\t<string>${value}</string>\n</dict>`);
}

function patchInfoPlist(plistPath, versionName, versionCode) {
  let xml = fs.readFileSync(plistPath, "utf8");
  if (!xml.includes("</dict>")) {
    throw new Error(`Invalid Info.plist (missing </dict>): ${plistPath}`);
  }

  let changed = false;

  // Allow localhost stream proxy (127.0.0.1) and cleartext media streams without disabling ATS globally.
  if (!xml.includes("NSAppTransportSecurity")) {
    const atsBlock =
      `\t<key>NSAppTransportSecurity</key>\n` +
      `\t<dict>\n` +
      `\t\t<key>NSAllowsLocalNetworking</key>\n` +
      `\t\t<true/>\n` +
      `\t\t<key>NSAllowsArbitraryLoadsInMedia</key>\n` +
      `\t\t<true/>\n` +
      `\t</dict>\n`;
    xml = xml.replace("</dict>", `${atsBlock}</dict>`);
    changed = true;
  }

  if (!xml.includes("NSLocalNetworkUsageDescription")) {
    const lanBlock =
      `\t<key>NSLocalNetworkUsageDescription</key>\n` +
      `\t<string>AtrisStream uses the local network to discover and sync sources or watchlists with AtrisStream on your TV.</string>\n`;
    xml = xml.replace("</dict>", `${lanBlock}</dict>`);
    changed = true;
  }

  if (!xml.includes("NSBonjourServices")) {
    const bonjourBlock =
      `\t<key>NSBonjourServices</key>\n` +
      `\t<array>\n` +
      `\t\t<string>_atrisstream._tcp</string>\n` +
      `\t</array>\n`;
    xml = xml.replace("</dict>", `${bonjourBlock}</dict>`);
    changed = true;
  }

  const requiredQuerySchemes = ["livecontainer", "sidestore", "altstore"];
  const querySchemesRe = /(<key>LSApplicationQueriesSchemes<\/key>\s*<array>)([\s\S]*?)(<\/array>)/;
  const querySchemesMatch = xml.match(querySchemesRe);
  if (querySchemesMatch) {
    let arrayBody = querySchemesMatch[2];
    const missing = requiredQuerySchemes.filter((s) => !arrayBody.includes(`<string>${s}</string>`));
    if (missing.length > 0) {
      const additions = missing.map((s) => `\t\t<string>${s}</string>`).join("\n");
      const trimmedEnd = arrayBody.replace(/\s*$/, "");
      arrayBody = `${trimmedEnd}\n${additions}\n\t`;
      xml = xml.replace(querySchemesRe, `$1${arrayBody}$3`);
      changed = true;
    }
  } else {
    const querySchemesBlock =
      `\t<key>LSApplicationQueriesSchemes</key>\n` +
      `\t<array>\n` +
      requiredQuerySchemes.map((s) => `\t\t<string>${s}</string>`).join("\n") +
      `\n\t</array>\n`;
    xml = xml.replace("</dict>", `${querySchemesBlock}</dict>`);
    changed = true;
  }

  const requiredOrientations = [
    "UIInterfaceOrientationPortrait",
    "UIInterfaceOrientationLandscapeLeft",
    "UIInterfaceOrientationLandscapeRight",
  ];
  const orientationsRe = /(<key>UISupportedInterfaceOrientations<\/key>\s*<array>)([\s\S]*?)(<\/array>)/;
  const orientationsMatch = xml.match(orientationsRe);
  if (orientationsMatch) {
    let arrayBody = orientationsMatch[2];
    const missing = requiredOrientations.filter((o) => !arrayBody.includes(`<string>${o}</string>`));
    if (missing.length > 0) {
      const additions = missing.map((o) => `\t\t<string>${o}</string>`).join("\n");
      const trimmedEnd = arrayBody.replace(/\s*$/, "");
      arrayBody = `${trimmedEnd}\n${additions}\n\t`;
      xml = xml.replace(orientationsRe, `$1${arrayBody}$3`);
      changed = true;
    }
  } else {
    const orientationsBlock =
      `\t<key>UISupportedInterfaceOrientations</key>\n` +
      `\t<array>\n` +
      requiredOrientations.map((o) => `\t\t<string>${o}</string>`).join("\n") +
      `\n\t</array>\n`;
    xml = xml.replace("</dict>", `${orientationsBlock}</dict>`);
    changed = true;
  }

  const statusBarRe = /(<key>UIViewControllerBasedStatusBarAppearance<\/key>\s*)(<(?:true|false)\/>)/;
  if (statusBarRe.test(xml)) {
    const updated = xml.replace(statusBarRe, "$1<true/>");
    if (updated !== xml) {
      xml = updated;
      changed = true;
    }
  } else {
    const statusBarBlock =
      `\t<key>UIViewControllerBasedStatusBarAppearance</key>\n` +
      `\t<true/>\n`;
    xml = xml.replace("</dict>", `${statusBarBlock}</dict>`);
    changed = true;
  }

  // Enable background audio mode for continuous playback across brief app switches and Picture-in-Picture.
  const bgModesRe = /(<key>UIBackgroundModes<\/key>\s*<array>)([\s\S]*?)(<\/array>)/;
  const bgModesMatch = xml.match(bgModesRe);
  if (bgModesMatch) {
    let arrayBody = bgModesMatch[2];
    if (!arrayBody.includes("<string>audio</string>")) {
      const trimmedEnd = arrayBody.replace(/\s*$/, "");
      arrayBody = `${trimmedEnd}\n\t\t<string>audio</string>\n\t`;
      xml = xml.replace(bgModesRe, `$1${arrayBody}$3`);
      changed = true;
    }
  } else {
    const bgModesBlock =
      `\t<key>UIBackgroundModes</key>\n` +
      `\t<array>\n` +
      `\t\t<string>audio</string>\n` +
      `\t</array>\n`;
    xml = xml.replace("</dict>", `${bgModesBlock}</dict>`);
    changed = true;
  }

  if (versionName) {
    const updated = setPlistString(xml, "CFBundleShortVersionString", versionName);
    if (updated !== xml) {
      xml = updated;
      changed = true;
    }
  }
  if (versionCode) {
    const updated = setPlistString(xml, "CFBundleVersion", String(versionCode));
    if (updated !== xml) {
      xml = updated;
      changed = true;
    }
  }

  if (changed) {
    fs.writeFileSync(plistPath, xml, "utf8");
    console.log(`Patched ${plistPath}`);
  } else {
    console.log(`Info.plist already up to date (${plistPath}).`);
  }
}

function patchProjectYml(projectYmlPath, versionName, versionCode) {
  if (!fs.existsSync(projectYmlPath)) {
    console.log(`No project.yml found at ${projectYmlPath}; skipping.`);
    return false;
  }

  let yml = fs.readFileSync(projectYmlPath, "utf8");
  const original = yml;

  // Ensure minimum iOS deployment target 15.0
  yml = yml.replace(/(IPHONEOS_DEPLOYMENT_TARGET:\s*["']?)([0-9.]+)(["']?)/g, "$115.0$3");

  // Ensure unsigned build settings in project.yml so xcodegen / xcodebuild do not require a team
  const unsignedSettings = [
    ["CODE_SIGNING_ALLOWED", '"NO"'],
    ["CODE_SIGNING_REQUIRED", '"NO"'],
    ["CODE_SIGN_IDENTITY", '""'],
    ["DEVELOPMENT_TEAM", '""'],
  ];

  for (const [key, val] of unsignedSettings) {
    const re = new RegExp(`^(\\s*${key}:).*$`, "m");
    if (re.test(yml)) {
      yml = yml.replace(re, `$1 ${val}`);
    } else if (/^([ \t]*)base:\s*$/m.test(yml)) {
      yml = yml.replace(/^([ \t]*)base:\s*$/m, (match, indent) => `${match}\n${indent}  ${key}: ${val}`);
    }
  }

  if (versionName) {
    yml = yml.replace(/(CFBundleShortVersionString:\s*["']?)([^"'\n]+)(["']?)/g, `$1${versionName}$3`);
  }
  if (versionCode) {
    yml = yml.replace(/(CFBundleVersion:\s*["']?)([^"'\n]+)(["']?)/g, `$1${versionCode}$3`);
  }

  // Ensure AVFoundation.framework and MediaPlayer.framework are explicitly linked
  // for AVAudioSession and MPVolumeView in AtrisOrientationBridge.mm
  if (!yml.includes("AVFoundation.framework")) {
    yml = yml.replace(
      /^([ \t]*)-\s*sdk:\s*(WebKit|UIKit)\.framework\s*$/m,
      (match, indent) => `${match}\n${indent}- sdk: AVFoundation.framework`,
    );
  }
  if (!yml.includes("MediaPlayer.framework")) {
    yml = yml.replace(
      /^([ \t]*)-\s*sdk:\s*(AVFoundation|WebKit|UIKit)\.framework\s*$/m,
      (match, indent) => `${match}\n${indent}- sdk: MediaPlayer.framework`,
    );
  }

  if (yml !== original) {
    fs.writeFileSync(projectYmlPath, yml, "utf8");
    console.log(`Patched ${projectYmlPath} for unsigned iOS build.`);
    return true;
  }
  console.log(`project.yml already up to date (${projectYmlPath}).`);
  return false;
}

function regenerateXcodeprojIfPossible(genAppleDir) {
  try {
    execFileSync("which", ["xcodegen"], { stdio: "ignore" });
  } catch {
    console.log("xcodegen not found on PATH; relying on xcodebuild CLI flags for unsigned signing.");
    return;
  }
  console.log(`Regenerating Xcode project via xcodegen in ${genAppleDir}...`);
  execFileSync("xcodegen", ["generate"], { cwd: genAppleDir, stdio: "inherit" });
}

const ORIENTATION_BRIDGE_MM = `#import <AVFoundation/AVFoundation.h>
#import <MediaPlayer/MediaPlayer.h>
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#include <stdint.h>
#include <math.h>

static BOOL gAtrisInPlayer = NO;
static BOOL gAtrisAudioSessionActive = NO;
static int32_t gAtrisCurrentOrientationMode = -1;
static MPVolumeView *gAtrisVolumeView = nil;
static __weak UISlider *gAtrisVolumeSlider = nil;

static void atris_configure_audio_session_ex(BOOL activate, BOOL forceReactivate) {
    AVAudioSession *session = [AVAudioSession sharedInstance];
    if (![session.category isEqualToString:AVAudioSessionCategoryPlayback] ||
        ![session.mode isEqualToString:AVAudioSessionModeMoviePlayback]) {
        NSError *categoryError = nil;
        // Configure playback/movie policy without forcing active immediately on launch
        // so other apps' audio is not interrupted until playback actually starts.
        BOOL ok = [session setCategory:AVAudioSessionCategoryPlayback
                                  mode:AVAudioSessionModeMoviePlayback
                               options:0
                                 error:&categoryError];
        if (!ok || categoryError != nil) {
            NSLog(@"[AtrisAudioSession] setCategory failed: %@", categoryError.localizedDescription);
        }
    }
    if (activate && (!gAtrisAudioSessionActive || forceReactivate)) {
        NSError *activeError = nil;
        BOOL ok = [session setActive:YES error:&activeError];
        if (ok && activeError == nil) {
            gAtrisAudioSessionActive = YES;
        } else {
            NSLog(@"[AtrisAudioSession] setActive failed: %@", activeError.localizedDescription);
        }
    }
}

static void atris_configure_audio_session(void) {
    atris_configure_audio_session_ex(gAtrisInPlayer, NO);
}

// Report only the system's coarse thermal state to the local player, without polling.
static __weak WKWebView *gAtrisWebView = nil;
static int gLastSafeTop = -1;
static int gLastSafeRight = -1;
static int gLastSafeBottom = -1;
static int gLastSafeLeft = -1;
static IMP gOrigSafeAreaDidChange = NULL;
static IMP gOrigViewWillTransitionToSize = NULL;

static void atris_push_safe_area_insets(BOOL force);

static NSString *atris_thermal_script(void) {
    return [NSString stringWithFormat:
        @"if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || location.hostname === 'localhost') { window.__atrisThermal = %ld; window.dispatchEvent(new Event('atris-thermal')); }",
        (long)[NSProcessInfo processInfo].thermalState];
}

@interface WKWebView (AtrisAutoplay)
- (void)atrisThermalChanged:(NSNotification *)notification;
- (instancetype)initAtrisWithFrame:(CGRect)frame
                     configuration:(WKWebViewConfiguration *)configuration;
@end

@implementation WKWebView (AtrisAutoplay)

- (instancetype)initAtrisWithFrame:(CGRect)frame
                     configuration:(WKWebViewConfiguration *)configuration {
    if (configuration != nil) {
        configuration.allowsInlineMediaPlayback = YES;
        configuration.allowsPictureInPictureMediaPlayback = YES;
        configuration.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    }
    WKUserScript *thermal = [[WKUserScript alloc] initWithSource:atris_thermal_script()
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
    [configuration.userContentController addUserScript:thermal];
    WKWebView *view = [self initAtrisWithFrame:frame configuration:configuration];
    if (view) {
        gAtrisWebView = view;
        [[NSNotificationCenter defaultCenter] addObserver:view selector:@selector(atrisThermalChanged:)
            name:NSProcessInfoThermalStateDidChangeNotification object:nil];
        [[NSNotificationCenter defaultCenter] addObserver:view selector:@selector(atrisThermalChanged:)
            name:UIApplicationDidBecomeActiveNotification object:nil];
    }
    return view;
}

- (void)atrisThermalChanged:(NSNotification *)notification {
    dispatch_async(dispatch_get_main_queue(), ^{
        [self evaluateJavaScript:atris_thermal_script() completionHandler:nil];
        atris_push_safe_area_insets(YES);
    });
}

@end

static void atris_swizzle_wkwebview_autoplay(void) {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        Class wkClass = [WKWebView class];
        Method origMethod = class_getInstanceMethod(wkClass, @selector(initWithFrame:configuration:));
        Method swizzledMethod = class_getInstanceMethod(wkClass, @selector(initAtrisWithFrame:configuration:));
        if (origMethod != NULL && swizzledMethod != NULL) {
            method_exchangeImplementations(origMethod, swizzledMethod);
        }
    });
}

static UIInterfaceOrientationMask gAtrisOrientationMask = UIInterfaceOrientationMaskPortrait;
static BOOL gAtrisStatusBarHidden = NO;

static UIViewController *atris_find_root_view_controller(void) {
    UIApplication *app = UIApplication.sharedApplication;
    for (UIScene *scene in app.connectedScenes) {
        if (![scene isKindOfClass:[UIWindowScene class]]) {
            continue;
        }
        UIWindowScene *windowScene = (UIWindowScene *)scene;
        for (UIWindow *window in windowScene.windows) {
            if (window.isKeyWindow && window.rootViewController != nil) {
                return window.rootViewController;
            }
        }
        if (windowScene.windows.firstObject.rootViewController != nil) {
            return windowScene.windows.firstObject.rootViewController;
        }
    }
    return nil;
}

static UIWindowScene *atris_find_window_scene(void) {
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if ([scene isKindOfClass:[UIWindowScene class]]) {
            return (UIWindowScene *)scene;
        }
    }
    return nil;
}

static BOOL atris_is_landscape_now(void) {
    UIWindowScene *windowScene = atris_find_window_scene();
    if (windowScene != nil) {
        UIInterfaceOrientation orientation = windowScene.interfaceOrientation;
        return UIInterfaceOrientationIsLandscape(orientation);
    }
    return NO;
}

static BOOL atris_should_hide_system_chrome(void) {
    return gAtrisStatusBarHidden || (gAtrisInPlayer && atris_is_landscape_now());
}

static UIWindow *atris_find_key_window(void) {
    UIWindowScene *windowScene = atris_find_window_scene();
    if (windowScene == nil) {
        return nil;
    }
    for (UIWindow *window in windowScene.windows) {
        if (window.isKeyWindow) {
            return window;
        }
    }
    return windowScene.windows.firstObject;
}

static WKWebView *atris_find_webview(UIView *view) {
    if (view == nil) {
        return nil;
    }
    if ([view isKindOfClass:[WKWebView class]]) {
        return (WKWebView *)view;
    }
    for (UIView *sub in view.subviews) {
        WKWebView *found = atris_find_webview(sub);
        if (found != nil) {
            return found;
        }
    }
    return nil;
}

static void atris_push_safe_area_insets(BOOL force) {
    UIWindow *window = atris_find_key_window();
    if (window == nil) {
        return;
    }
    UIEdgeInsets insets = window.safeAreaInsets;
    BOOL isLandscape = atris_is_landscape_now();
    BOOL isPhone = [UIDevice currentDevice].userInterfaceIdiom == UIUserInterfaceIdiomPhone;

    int top = (int)llround(MAX(0.0, insets.top));
    int right = (int)llround(MAX(0.0, insets.right));
    int bottom = (int)llround(MAX(0.0, insets.bottom));
    int left = (int)llround(MAX(0.0, insets.left));

    // Guard against stale portrait top inset occasionally kept by WKWebView/LiveContainer
    // when status bar is hidden in landscape player.
    if (isPhone && isLandscape && gAtrisInPlayer && atris_should_hide_system_chrome()) {
        top = 0;
    }

    if (!force &&
        top == gLastSafeTop &&
        right == gLastSafeRight &&
        bottom == gLastSafeBottom &&
        left == gLastSafeLeft) {
        return;
    }

    WKWebView *webView = gAtrisWebView;
    if (webView == nil) {
        webView = atris_find_webview(window.rootViewController.view);
        gAtrisWebView = webView;
    }
    if (webView == nil) {
        return;
    }

    gLastSafeTop = top;
    gLastSafeRight = right;
    gLastSafeBottom = bottom;
    gLastSafeLeft = left;

    NSString *js = [NSString stringWithFormat:
        @"(function(){if(location.protocol!=='tauri:'&&location.hostname!=='tauri.localhost'&&location.hostname!=='localhost')return;var r=document.documentElement.style;r.setProperty('--safe-top','%dpx');r.setProperty('--safe-right','%dpx');r.setProperty('--safe-bottom','%dpx');r.setProperty('--safe-left','%dpx');window.__atrisSafeArea={top:%d,right:%d,bottom:%d,left:%d};window.dispatchEvent(new Event('atris-safe-area'));})();",
        top, right, bottom, left, top, right, bottom, left];
    [webView evaluateJavaScript:js completionHandler:nil];
}

static void atris_refresh_system_chrome(UIViewController *rootVC) {
    if (rootVC == nil) {
        return;
    }
    [rootVC setNeedsStatusBarAppearanceUpdate];
    [rootVC setNeedsUpdateOfHomeIndicatorAutoHidden];
    atris_push_safe_area_insets(NO);
}

static void atris_viewSafeAreaInsetsDidChange(id self, SEL _cmd) {
    if (gOrigSafeAreaDidChange != NULL) {
        ((void (*)(id, SEL))gOrigSafeAreaDidChange)(self, _cmd);
    }
    atris_push_safe_area_insets(NO);
}

static void atris_viewWillTransitionToSize(
    id self,
    SEL _cmd,
    CGSize size,
    id<UIViewControllerTransitionCoordinator> coordinator
) {
    if (gOrigViewWillTransitionToSize != NULL) {
        ((void (*)(id, SEL, CGSize, id<UIViewControllerTransitionCoordinator>))gOrigViewWillTransitionToSize)(
            self,
            _cmd,
            size,
            coordinator
        );
    }
    UIViewController *vc = (UIViewController *)self;
    if (coordinator != nil) {
        [coordinator animateAlongsideTransition:nil completion:^(id<UIViewControllerTransitionCoordinatorContext> _Nonnull context) {
            (void)context;
            atris_refresh_system_chrome(vc);
            atris_push_safe_area_insets(YES);
        }];
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            atris_refresh_system_chrome(vc);
            atris_push_safe_area_insets(YES);
        });
    }
}

static UIInterfaceOrientationMask atris_supportedInterfaceOrientationsForWindow(
    id self,
    SEL _cmd,
    UIApplication *application,
    UIWindow *window
) {
    return gAtrisOrientationMask;
}

static BOOL atris_prefersStatusBarHidden(id self, SEL _cmd) {
    return atris_should_hide_system_chrome();
}

static BOOL atris_prefersHomeIndicatorAutoHidden(id self, SEL _cmd) {
    return atris_should_hide_system_chrome();
}

static UIViewController *atris_nilChildViewController(id self, SEL _cmd) {
    return nil;
}

static void atris_swizzle_delegate_if_needed(void) {
    static dispatch_once_t onceToken;
    id<UIApplicationDelegate> delegate = UIApplication.sharedApplication.delegate;
    if (delegate == nil) {
        return;
    }
    dispatch_once(&onceToken, ^{
        Class delegateClass = object_getClass(delegate);
        SEL sel = @selector(application:supportedInterfaceOrientationsForWindow:);
        Method existing = class_getInstanceMethod(delegateClass, sel);
        const char *types = existing != NULL ? method_getTypeEncoding(existing) : "Q@:@@";
        class_replaceMethod(
            delegateClass,
            sel,
            (IMP)atris_supportedInterfaceOrientationsForWindow,
            types
        );
    });
}

static void atris_swizzle_root_vc_if_needed(void) {
    static dispatch_once_t onceToken;
    UIViewController *rootVC = atris_find_root_view_controller();
    if (rootVC == nil) {
        return;
    }
    dispatch_once(&onceToken, ^{
        Class vcClass = [rootVC class];
        SEL statusSel = @selector(prefersStatusBarHidden);
        Method existingStatus = class_getInstanceMethod(vcClass, statusSel);
        const char *statusTypes = existingStatus != NULL ? method_getTypeEncoding(existingStatus) : "B@:";
        class_replaceMethod(vcClass, statusSel, (IMP)atris_prefersStatusBarHidden, statusTypes);

        SEL homeSel = @selector(prefersHomeIndicatorAutoHidden);
        Method existingHome = class_getInstanceMethod(vcClass, homeSel);
        const char *homeTypes = existingHome != NULL ? method_getTypeEncoding(existingHome) : "B@:";
        class_replaceMethod(vcClass, homeSel, (IMP)atris_prefersHomeIndicatorAutoHidden, homeTypes);

        SEL childStatusSel = @selector(childViewControllerForStatusBarHidden);
        Method existingChildStatus = class_getInstanceMethod(vcClass, childStatusSel);
        const char *childStatusTypes = existingChildStatus != NULL ? method_getTypeEncoding(existingChildStatus) : "@@:";
        class_replaceMethod(vcClass, childStatusSel, (IMP)atris_nilChildViewController, childStatusTypes);

        SEL childHomeSel = @selector(childViewControllerForHomeIndicatorAutoHidden);
        Method existingChildHome = class_getInstanceMethod(vcClass, childHomeSel);
        const char *childHomeTypes = existingChildHome != NULL ? method_getTypeEncoding(existingChildHome) : "@@:";
        class_replaceMethod(vcClass, childHomeSel, (IMP)atris_nilChildViewController, childHomeTypes);

        SEL safeAreaSel = @selector(viewSafeAreaInsetsDidChange);
        Method existingSafeArea = class_getInstanceMethod(vcClass, safeAreaSel);
        const char *safeAreaTypes = existingSafeArea != NULL ? method_getTypeEncoding(existingSafeArea) : "v@:";
        gOrigSafeAreaDidChange = class_replaceMethod(
            vcClass,
            safeAreaSel,
            (IMP)atris_viewSafeAreaInsetsDidChange,
            safeAreaTypes
        );

        SEL transitionSel = @selector(viewWillTransitionToSize:withTransitionCoordinator:);
        Method existingTransition = class_getInstanceMethod(vcClass, transitionSel);
        const char *transitionTypes = existingTransition != NULL ? method_getTypeEncoding(existingTransition) : "v@:{CGSize=dd}@";
        gOrigViewWillTransitionToSize = class_replaceMethod(
            vcClass,
            transitionSel,
            (IMP)atris_viewWillTransitionToSize,
            transitionTypes
        );
    });
}

extern "C" void atris_set_orientation_mode(int32_t mode);
extern "C" void atris_register_orientation_callback(void (*cb)(int32_t));
extern "C" void atris_set_app_icon(int32_t code);
extern "C" void atris_register_icon_callback(void (*cb)(int32_t));
extern "C" void atris_open_url(const char *url_utf8);
extern "C" void atris_register_open_url_callback(void (*cb)(const char *));
extern "C" void atris_set_system_volume(float volume);
extern "C" float atris_get_system_volume(void);
extern "C" void atris_register_volume_callbacks(void (*set_cb)(float), float (*get_cb)(void));

static UISlider *atris_find_volume_slider(UIView *view) {
    if (view == nil) return nil;
    if ([view isKindOfClass:[UISlider class]]) {
        return (UISlider *)view;
    }
    for (UIView *sub in view.subviews) {
        UISlider *found = atris_find_volume_slider(sub);
        if (found != nil) return found;
    }
    return nil;
}

static void atris_attach_volume_view_if_needed(void) {
    UIViewController *rootVC = atris_find_root_view_controller();
    UIView *hostView = rootVC.view;
    if (hostView == nil) return;
    if (gAtrisVolumeView == nil) {
        MPVolumeView *vv = [[MPVolumeView alloc] initWithFrame:CGRectMake(-2000.0, -2000.0, 1.0, 1.0)];
        vv.alpha = 0.01f;
        vv.userInteractionEnabled = NO;
        gAtrisVolumeView = vv;
    }
    if (gAtrisVolumeView.superview != hostView) {
        [hostView addSubview:gAtrisVolumeView];
    }
    if (gAtrisVolumeSlider == nil) {
        gAtrisVolumeSlider = atris_find_volume_slider(gAtrisVolumeView);
    }
}

static void atris_detach_volume_view(void) {
    if (gAtrisVolumeView != nil && gAtrisVolumeView.superview != nil) {
        [gAtrisVolumeView removeFromSuperview];
    }
}

@interface AtrisVolumeObserver : NSObject
@end

@implementation AtrisVolumeObserver

- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary<NSKeyValueChangeKey,id> *)change
                       context:(void *)context {
    (void)object;
    (void)context;
    if (![keyPath isEqualToString:@"outputVolume"] || !gAtrisInPlayer) {
        return;
    }
    NSNumber *newVal = change[NSKeyValueChangeNewKey];
    float vol = newVal ? newVal.floatValue : [AVAudioSession sharedInstance].outputVolume;
    if (isnan(vol)) return;
    if (vol < 0.0f) vol = 0.0f;
    if (vol > 1.0f) vol = 1.0f;
    dispatch_async(dispatch_get_main_queue(), ^{
        WKWebView *webView = gAtrisWebView;
        if (webView != nil) {
            NSString *js = [NSString stringWithFormat:
                @"if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || location.hostname === 'localhost') { window.dispatchEvent(new CustomEvent('atris-system-volume', { detail: { volume: %.4f } })); }",
                vol];
            [webView evaluateJavaScript:js completionHandler:nil];
        }
    });
}

@end

static AtrisVolumeObserver *gAtrisVolumeObserver = nil;

extern "C" void atris_set_system_volume(float volume) {
    if (isnan(volume)) return;
    float clamped = fminf(1.0f, fmaxf(0.0f, volume));
    dispatch_async(dispatch_get_main_queue(), ^{
        atris_attach_volume_view_if_needed();
        UISlider *slider = gAtrisVolumeSlider;
        if (slider == nil && gAtrisVolumeView != nil) {
            slider = atris_find_volume_slider(gAtrisVolumeView);
            gAtrisVolumeSlider = slider;
        }
        if (slider != nil) {
            slider.value = clamped;
            [slider sendActionsForControlEvents:UIControlEventTouchUpInside];
        }
    });
}

extern "C" float atris_get_system_volume(void) {
    float vol = [AVAudioSession sharedInstance].outputVolume;
    if (isnan(vol) || vol < 0.0f || vol > 1.0f) {
        return -1.0f;
    }
    return vol;
}

@interface AtrisOrientationBridgeLoader : NSObject
@end

@implementation AtrisOrientationBridgeLoader

+ (void)load {
    atris_swizzle_wkwebview_autoplay();
    atris_register_orientation_callback(&atris_set_orientation_mode);
    atris_register_icon_callback(&atris_set_app_icon);
    atris_register_open_url_callback(&atris_open_url);
    atris_register_volume_callbacks(&atris_set_system_volume, &atris_get_system_volume);
    gAtrisVolumeObserver = [[AtrisVolumeObserver alloc] init];
    [[NSNotificationCenter defaultCenter]
        addObserverForName:UIApplicationDidFinishLaunchingNotification
                    object:nil
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification * _Nonnull note) {
                    (void)note;
                    atris_configure_audio_session();
                    atris_swizzle_delegate_if_needed();
                    atris_swizzle_root_vc_if_needed();
                    static BOOL kvoAdded = NO;
                    if (!kvoAdded && gAtrisVolumeObserver != nil) {
                        kvoAdded = YES;
                        [[AVAudioSession sharedInstance] addObserver:gAtrisVolumeObserver
                                                          forKeyPath:@"outputVolume"
                                                             options:NSKeyValueObservingOptionNew
                                                             context:NULL];
                    }
                }];
    [[NSNotificationCenter defaultCenter]
        addObserverForName:UIApplicationWillResignActiveNotification
                    object:nil
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification * _Nonnull note) {
                    (void)note;
                    WKWebView *webView = gAtrisWebView;
                    if (webView != nil) {
                        [webView evaluateJavaScript:
                            @"if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || location.hostname === 'localhost') { window.dispatchEvent(new Event('atris-app-inactive')); }"
                                  completionHandler:nil];
                    }
                }];
    [[NSNotificationCenter defaultCenter]
        addObserverForName:UIApplicationDidBecomeActiveNotification
                    object:nil
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification * _Nonnull note) {
                    (void)note;
                    atris_configure_audio_session_ex(gAtrisInPlayer, YES);
                    WKWebView *webView = gAtrisWebView;
                    if (webView != nil) {
                        [webView evaluateJavaScript:
                            @"if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || location.hostname === 'localhost') { window.dispatchEvent(new Event('atris-app-active')); }"
                                  completionHandler:nil];
                    }
                }];
    [[NSNotificationCenter defaultCenter]
        addObserverForName:AVAudioSessionRouteChangeNotification
                    object:nil
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification * _Nonnull note) {
                    NSNumber *reasonNum = note.userInfo[AVAudioSessionRouteChangeReasonKey];
                    NSInteger reason = reasonNum ? reasonNum.integerValue : 0;
                    if (reason == AVAudioSessionRouteChangeReasonOldDeviceUnavailable ||
                        reason == AVAudioSessionRouteChangeReasonNewDeviceAvailable ||
                        reason == AVAudioSessionRouteChangeReasonCategoryChange) {
                        atris_configure_audio_session_ex(gAtrisInPlayer, YES);
                    }
                    WKWebView *webView = gAtrisWebView;
                    if (webView != nil) {
                        NSString *js = [NSString stringWithFormat:
                            @"if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || location.hostname === 'localhost') { window.dispatchEvent(new CustomEvent('atris-audio-route-change', { detail: { reason: %ld } })); }",
                            (long)reason];
                        [webView evaluateJavaScript:js completionHandler:nil];
                    }
                }];
    [[NSNotificationCenter defaultCenter]
        addObserverForName:AVAudioSessionInterruptionNotification
                    object:nil
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification * _Nonnull note) {
                    NSNumber *typeNum = note.userInfo[AVAudioSessionInterruptionTypeKey];
                    NSUInteger type = typeNum ? typeNum.unsignedIntegerValue : 0;
                    BOOL began = (type == AVAudioSessionInterruptionTypeBegan);
                    if (began) {
                        gAtrisAudioSessionActive = NO;
                    } else {
                        atris_configure_audio_session_ex(gAtrisInPlayer, YES);
                    }
                    WKWebView *webView = gAtrisWebView;
                    if (webView != nil) {
                        NSString *js = [NSString stringWithFormat:
                            @"if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost' || location.hostname === 'localhost') { window.dispatchEvent(new CustomEvent('atris-audio-interruption', { detail: { began: %@ } })); }",
                            began ? @"true" : @"false"];
                        [webView evaluateJavaScript:js completionHandler:nil];
                    }
                }];
}

@end

extern "C" void atris_open_url(const char *url_utf8) {
    if (url_utf8 == NULL) {
        return;
    }
    NSString *urlString = [NSString stringWithUTF8String:url_utf8];
    if (urlString == nil || urlString.length == 0) {
        return;
    }
    NSURL *nsUrl = [NSURL URLWithString:urlString];
    if (nsUrl == nil) {
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        [UIApplication.sharedApplication openURL:nsUrl options:@{} completionHandler:nil];
    });
}

extern "C" void atris_set_app_icon(int32_t code) {
    dispatch_async(dispatch_get_main_queue(), ^{
        UIApplication *app = UIApplication.sharedApplication;
        if (!app.supportsAlternateIcons) {
            return;
        }
        NSString *iconName = nil;
        switch (code) {
            case 1: iconName = @"AtrisCrimson"; break;
            case 2: iconName = @"AtrisViolet"; break;
            case 3: iconName = @"AtrisCoral"; break;
            case 4: iconName = @"AtrisEmerald"; break;
            case 5: iconName = @"AtrisGold"; break;
            default: iconName = nil; break;
        }
        if ((iconName == nil && app.alternateIconName == nil) ||
            (iconName != nil && [iconName isEqualToString:app.alternateIconName])) {
            return;
        }
        [app setAlternateIconName:iconName completionHandler:^(NSError * _Nullable error) {
            (void)error;
        }];
    });
}

extern "C" void atris_set_orientation_mode(int32_t mode) {
    dispatch_async(dispatch_get_main_queue(), ^{
        atris_swizzle_delegate_if_needed();
        atris_swizzle_root_vc_if_needed();

        // Avoid redundant mid-rotation geometry / AVAudioSession churn when already in this mode.
        if (gAtrisCurrentOrientationMode == mode) {
            return;
        }
        gAtrisCurrentOrientationMode = mode;

        UIViewController *rootVC = atris_find_root_view_controller();
        UIWindowScene *windowScene = atris_find_window_scene();

        if (mode == 2) {
            gAtrisInPlayer = YES;
            atris_configure_audio_session_ex(YES, NO);
            atris_attach_volume_view_if_needed();
            gAtrisOrientationMask = UIInterfaceOrientationMaskLandscape;
            gAtrisStatusBarHidden = YES;
            if (@available(iOS 16.0, *)) {
                [rootVC setNeedsUpdateOfSupportedInterfaceOrientations];
                if (windowScene != nil) {
                    UIWindowSceneGeometryPreferencesIOS *prefs =
                        [[UIWindowSceneGeometryPreferencesIOS alloc]
                            initWithInterfaceOrientations:UIInterfaceOrientationMaskLandscapeRight];
                    [windowScene requestGeometryUpdateWithPreferences:prefs
                                                         errorHandler:^(NSError * _Nonnull error) {
                        (void)error;
                    }];
                }
            } else {
                [[UIDevice currentDevice] setValue:@(UIInterfaceOrientationLandscapeRight)
                                            forKey:@"orientation"];
                [UIViewController attemptRotationToDeviceOrientation];
            }
            atris_refresh_system_chrome(rootVC);
        } else if (mode == 1) {
            gAtrisInPlayer = YES;
            atris_configure_audio_session_ex(YES, NO);
            atris_attach_volume_view_if_needed();
            gAtrisOrientationMask = UIInterfaceOrientationMaskAllButUpsideDown;
            gAtrisStatusBarHidden = NO;
            if (@available(iOS 16.0, *)) {
                [rootVC setNeedsUpdateOfSupportedInterfaceOrientations];
            } else {
                [UIViewController attemptRotationToDeviceOrientation];
            }
            atris_refresh_system_chrome(rootVC);
        } else {
            gAtrisInPlayer = NO;
            gAtrisAudioSessionActive = NO;
            atris_detach_volume_view();
            gAtrisOrientationMask = UIInterfaceOrientationMaskPortrait;
            gAtrisStatusBarHidden = NO;
            if (@available(iOS 16.0, *)) {
                [rootVC setNeedsUpdateOfSupportedInterfaceOrientations];
                if (windowScene != nil) {
                    UIWindowSceneGeometryPreferencesIOS *prefs =
                        [[UIWindowSceneGeometryPreferencesIOS alloc]
                            initWithInterfaceOrientations:UIInterfaceOrientationMaskPortrait];
                    [windowScene requestGeometryUpdateWithPreferences:prefs
                                                         errorHandler:^(NSError * _Nonnull error) {
                        (void)error;
                    }];
                }
            } else {
                [[UIDevice currentDevice] setValue:@(UIInterfaceOrientationPortrait)
                                            forKey:@"orientation"];
                [UIViewController attemptRotationToDeviceOrientation];
            }
            atris_refresh_system_chrome(rootVC);
        }
    });
}
`;

function installOrientationBridge(genAppleDir) {
  const sourcesDir = path.join(genAppleDir, "Sources");
  if (!fs.existsSync(sourcesDir)) {
    throw new Error(`Expected Apple Sources directory at ${sourcesDir}`);
  }
  const appDirs = fs
    .readdirSync(sourcesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
  if (appDirs.length === 0) {
    throw new Error(`No app source subdirectory found under ${sourcesDir}`);
  }
  const targetDir = path.join(sourcesDir, appDirs[0].name);
  const bridgePath = path.join(targetDir, "AtrisOrientationBridge.mm");

  if (fs.existsSync(bridgePath) && fs.readFileSync(bridgePath, "utf8") === ORIENTATION_BRIDGE_MM) {
    console.log(`AtrisOrientationBridge.mm already up to date (${bridgePath}).`);
    return false;
  }

  fs.writeFileSync(bridgePath, ORIENTATION_BRIDGE_MM, "utf8");
  console.log(`Installed ${bridgePath}`);
  return true;
}

function main() {
  const desktopDir = resolveDesktopDir();
  const genAppleDir = path.join(desktopDir, "src-tauri", "gen", "apple");
  const versionName = process.env.IOS_VERSION_NAME?.trim() || "";
  const versionCode = process.env.IOS_VERSION_CODE?.trim() || "";

  const plists = findInfoPlists(genAppleDir);
  if (plists.length === 0) {
    throw new Error(`No Info.plist files found under ${genAppleDir}`);
  }
  for (const plist of plists) {
    patchInfoPlist(plist, versionName, versionCode);
  }

  const bridgeChanged = installOrientationBridge(genAppleDir);
  const projectYmlPath = path.join(genAppleDir, "project.yml");
  const ymlChanged = patchProjectYml(projectYmlPath, versionName, versionCode);
  if ((ymlChanged || bridgeChanged) && process.platform === "darwin") {
    regenerateXcodeprojIfPossible(genAppleDir);
  }
}

main();
