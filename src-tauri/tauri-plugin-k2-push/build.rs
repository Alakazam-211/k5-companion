// Commands invocable from the webview (`plugin:k2-push|<command>`).
// `register_listener`/`remove_listener` are the base-class listener
// plumbing `addPluginListener` uses for the `tap`/`tokenRefresh` events.
// `notification_op` has no Rust handler either: Tauri forwards it to the
// native `notificationOp` (iOS: the notification permission state and the
// app's notification settings page, for the onboarding prompt). So has
// `share_op` (iOS `shareOp`: the Share extension's snapshot and the share
// sheet's suggestions).
const COMMANDS: &[&str] = &[
    "is_available",
    "request_permission",
    "get_token",
    "get_launch_tap",
    "cache_avatars",
    "set_server_totals",
    "clear_server_totals",
    "clear_delivered",
    "get_badge_totals",
    "get_badge_diagnostics",
    "e2e_op",
    "call_op",
    "token_op",
    "pick_media",
    "pick_documents",
    "scan_qr",
    "approval_open",
    "approver_keys",
    "local_auth",
    "notification_op",
    "share_op",
    "phone_clock",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
