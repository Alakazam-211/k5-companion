use tauri::{command, AppHandle, Runtime};

use crate::models::*;
use crate::K2PushExt;
use crate::Result;

#[command]
pub(crate) async fn is_available<R: Runtime>(app: AppHandle<R>) -> Result<Availability> {
    app.k2_push().is_available()
}

#[command]
pub(crate) async fn request_permission<R: Runtime>(
    app: AppHandle<R>,
) -> Result<PermissionResponse> {
    app.k2_push().request_permission()
}

#[command]
pub(crate) async fn get_token<R: Runtime>(app: AppHandle<R>) -> Result<TokenResponse> {
    app.k2_push().get_token()
}

#[command]
pub(crate) async fn get_launch_tap<R: Runtime>(app: AppHandle<R>) -> Result<LaunchTapResponse> {
    app.k2_push().get_launch_tap()
}

#[command]
pub(crate) async fn cache_avatars<R: Runtime>(
    app: AppHandle<R>,
    items: Vec<AvatarItem>,
) -> Result<CacheAvatarsResponse> {
    app.k2_push().cache_avatars(CacheAvatarsRequest { items })
}

#[command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn set_server_totals<R: Runtime>(
    app: AppHandle<R>,
    key: Option<String>,
    subdomain: Option<String>,
    unread: u32,
    waiting: Option<u32>,
    home: Option<u32>,
    mode: Option<String>,
    scope: Option<HomeBadgeScope>,
    tickets: Option<u32>,
    tickets_on: Option<bool>,
) -> Result<BadgeSumResponse> {
    app.k2_push().set_server_totals(ServerTotalsRequest {
        key,
        subdomain,
        unread,
        waiting,
        home,
        mode,
        scope,
        tickets,
        tickets_on,
    })
}

#[command]
pub(crate) async fn clear_server_totals<R: Runtime>(
    app: AppHandle<R>,
    key: Option<String>,
    subdomain: Option<String>,
    keep: Option<Vec<String>>,
) -> Result<BadgeSumResponse> {
    app.k2_push()
        .clear_server_totals(ClearServerTotalsRequest { key, subdomain, keep })
}

#[command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn clear_delivered<R: Runtime>(
    app: AppHandle<R>,
    badge_key: Option<String>,
    subdomain: Option<String>,
    instance_id: Option<String>,
    mode: String,
    chats: Vec<ClearDeliveredChat>,
    before: Option<f64>,
) -> Result<serde_json::Value> {
    app.k2_push().clear_delivered(ClearDeliveredRequest {
        badge_key,
        subdomain,
        instance_id,
        mode,
        chats,
        before,
    })
}

#[command]
pub(crate) async fn get_badge_totals<R: Runtime>(app: AppHandle<R>) -> Result<BadgeTotalsResponse> {
    app.k2_push().get_badge_totals()
}

#[command]
pub(crate) async fn get_badge_diagnostics<R: Runtime>(
    app: AppHandle<R>,
) -> Result<BadgeDiagnosticsResponse> {
    app.k2_push().get_badge_diagnostics()
}

#[command]
pub(crate) async fn pick_media<R: Runtime>(
    app: AppHandle<R>,
    limit: Option<u32>,
    max_bytes: Option<u64>,
    max_total_bytes: Option<u64>,
) -> Result<PickResponse> {
    app.k2_push()
        .pick_media(PickRequest {
            limit,
            max_bytes,
            max_total_bytes,
        })
        .await
}

#[command]
pub(crate) async fn pick_documents<R: Runtime>(
    app: AppHandle<R>,
    max_bytes: Option<u64>,
    max_total_bytes: Option<u64>,
) -> Result<PickResponse> {
    app.k2_push()
        .pick_documents(PickRequest {
            limit: None,
            max_bytes,
            max_total_bytes,
        })
        .await
}

#[command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn call_op<R: Runtime>(
    app: AppHandle<R>,
    op: String,
    room: Option<String>,
    server: Option<String>,
    state: Option<String>,
    reason: Option<String>,
    on: Option<bool>,
    title: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
    visible: Option<bool>,
    radius: Option<f64>,
    corners: Option<String>,
    animate: Option<PipAnimate>,
    text: Option<String>,
    call_id: Option<String>,
    uuid: Option<String>,
    conv: Option<String>,
    fill: Option<bool>,
) -> Result<serde_json::Value> {
    app.k2_push().call_op(CallOpRequest {
        op,
        room,
        server,
        state,
        reason,
        on,
        title,
        video: None,
        x,
        y,
        w,
        h,
        visible,
        radius,
        corners,
        animate,
        text,
        call_id,
        uuid,
        conv,
        fill,
    })
}

#[command]
pub(crate) async fn token_op<R: Runtime>(
    app: AppHandle<R>,
    op: String,
    server: Option<String>,
    token: Option<String>,
    tokens: Option<std::collections::HashMap<String, String>>,
) -> Result<serde_json::Value> {
    app.k2_push().token_op(TokenOpRequest {
        op,
        server,
        token,
        tokens,
        hosts: None,
    })
}

#[command]
pub(crate) async fn scan_qr<R: Runtime>(app: AppHandle<R>) -> Result<ScanQrResponse> {
    app.k2_push().scan_qr().await
}

#[command]
pub(crate) async fn e2e_op<R: Runtime>(
    app: AppHandle<R>,
    op: String,
    server: Option<String>,
    subdomain: Option<String>,
    rotate: Option<bool>,
    on: Option<bool>,
) -> Result<serde_json::Value> {
    app.k2_push().e2e_op(E2eOpRequest {
        op,
        server,
        subdomain,
        rotate,
        on,
    })
}

/// Signed approvals: open the native approval screen for one request.
/// Native code fetches, shows, signs and answers; resolves the outcome.
#[command]
pub(crate) async fn approval_open<R: Runtime>(
    app: AppHandle<R>,
    server: String,
    url: String,
    request_id: String,
) -> Result<serde_json::Value> {
    app.k2_push()
        .native_async(
            "approvalOpen",
            serde_json::json!({ "server": server, "url": url, "requestId": request_id }),
        )
        .await
}

/// Signed approvals: `{op: "status"}` lists this phone's approver keys
/// (check + key id); `{op: "open"}` opens the native Approver keys screen.
#[command]
pub(crate) async fn approver_keys<R: Runtime>(
    app: AppHandle<R>,
    op: String,
) -> Result<serde_json::Value> {
    app.k2_push()
        .native_async("approverKeys", serde_json::json!({ "op": op }))
        .await
}

/// Face ID with the passcode as the fallback (Android: fingerprint or face
/// with the PIN, pattern or password), before the phone turns an
/// agent's permission off: `{reason}` → `{ok, code}` (`ok`, `cancelled`,
/// `unavailable`, `failed`). On desktop, or if the native side errors, `unavailable` (the caller then doesn't write).
#[command]
pub(crate) async fn local_auth<R: Runtime>(
    app: AppHandle<R>,
    reason: String,
) -> Result<serde_json::Value> {
    let unavailable = serde_json::json!({ "ok": false, "code": "unavailable" });
    #[cfg(mobile)]
    {
        return Ok(app
            .k2_push()
            .native_async("localAuth", serde_json::json!({ "reason": reason }))
            .await
            .unwrap_or(unavailable));
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, reason);
        Ok(unavailable)
    }
}

/// The phone's own clock, for the times the page draws: `{hour24}`, true
/// (24-hour), false (AM and PM) or null (unknown, and always on desktop).
/// Reads one system setting and changes nothing.
#[command]
pub(crate) async fn phone_clock<R: Runtime>(app: AppHandle<R>) -> Result<serde_json::Value> {
    #[cfg(mobile)]
    {
        return app
            .k2_push()
            .native_async("phoneClock", serde_json::json!({}))
            .await;
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Ok(serde_json::json!({ "hour24": null }))
    }
}
