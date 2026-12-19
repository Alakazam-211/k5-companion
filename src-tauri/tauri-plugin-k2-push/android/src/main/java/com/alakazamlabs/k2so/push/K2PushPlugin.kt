// K2 Companion push plugin — Android half (Companion C6; feedback PRD §8.2).
//
// DORMANT-FIRST: the FCM SDK is a plain gradle dependency (NO
// google-services plugin, NO google-services.json in this slice), so all
// Firebase classes exist at compile time but the default FirebaseApp is
// never initialized. `isAvailable` therefore answers false via
// `FirebaseApp.getApps().isEmpty()` — and every Firebase touch is
// additionally wrapped in a catch-all so even a stripped/odd build
// degrades to "unavailable" instead of crashing.
//
// Taps: FCM notification-messages tapped from the system tray launch the
// main activity with the payload's data keys as intent extras. We read
// them from the launch intent in `load` (cold start → buffered for
// `getLaunchTap`) and from `onNewIntent` (warm tap → `tap` event).

package com.alakazamlabs.k2so.push

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.os.Build
import android.text.format.DateFormat
import android.webkit.WebView
import androidx.core.app.NotificationManagerCompat
import androidx.fragment.app.FragmentActivity
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

private const val PUSH_PERMISSION_ALIAS = "postNotifications"

/** Deep-link data keys the relay's content-free payload may carry.
 *  Ticket/project: kind, feedbackId|ticketId|id, groupId, subdomain.
 *  Thread (K2 0.45.5 `thread-push-v1`): instanceId, addr, conversationId,
 *  seq, projectId, agentName, msgKind, count, principal (the recipient's
 *  person key, TP28; older daemons), badgeKey (K2 0.46.1: the recipient's
 *  opaque per-person-per-server key). All values are strings. */
private val TAP_KEYS = listOf(
  "kind", "feedbackId", "ticketId", "id", "groupId", "subdomain",
  "instanceId", "addr", "conversationId", "seq", "projectId", "agentName", "msgKind", "count",
  "principal", "badgeKey"
)

@InvokeArg
internal class LocalAuthArgs {
  var reason: String = ""
}

@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = PUSH_PERMISSION_ALIAS)
  ]
)
class K2PushPlugin(private val activity: Activity) : Plugin(activity) {
  companion object {
    @Volatile private var instance: K2PushPlugin? = null
    @Volatile private var pendingTap: JSObject? = null

    /** Links that opened the app and the page has not taken yet. */
    private val pendingUrls = LinkedHashSet<String>()

    /** Called by K2FirebaseMessagingService.onNewToken (only ever fires
     *  once Firebase is live, i.e. post-activation). */
    fun notifyTokenRefresh(token: String) {
      val plugin = instance ?: return
      try {
        val data = JSObject()
        data.put("token", token)
        data.put("platform", "fcm")
        plugin.trigger("tokenRefresh", data)
      } catch (_: Throwable) {
        // JS not listening yet — the next app launch re-registers anyway.
      }
    }

    /** Called by K2FirebaseMessagingService for foreground-delivered
     *  taps routed through the local-notification content intent. */
    fun notifyTap(tap: JSObject) {
      pendingTap = tap
      try {
        instance?.trigger("tap", tap)
      } catch (_: Throwable) {}
    }
  }

  private var page: WebView? = null

  override fun load(webView: WebView) {
    instance = this
    page = webView
    keepLink(activity.intent)
    // Cold-start tap: the tray notification's content intent launched the
    // activity with the data keys as extras. Buffer for getLaunchTap().
    tapFromIntent(activity.intent)?.let { pendingTap = it }
  }

  override fun onNewIntent(intent: Intent) {
    if (keepLink(intent)) {
      // src/lib/pairLinks.ts takes it now, or on return to the foreground.
      page?.evaluateJavascript("window.dispatchEvent(new Event('k2-open-url'))", null)
      return
    }
    val tap = tapFromIntent(intent) ?: return
    pendingTap = tap
    try {
      trigger("tap", tap)
    } catch (_: Throwable) {}
  }

  // ── Commands ─────────────────────────────────────────────────────────

  @Command
  fun isAvailable(invoke: Invoke) {
    val (available, reason) = firebaseAvailability()
    val res = JSObject()
    res.put("available", available)
    res.put("platform", "android")
    if (reason != null) res.put("reason", reason)
    invoke.resolve(res)
  }

  @Command
  fun requestPermission(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      // Pre-13 there is no runtime permission — report the notification
      // toggle state instead.
      resolveGranted(invoke, NotificationManagerCompat.from(activity).areNotificationsEnabled())
      return
    }
    if (getPermissionState(PUSH_PERMISSION_ALIAS) == PermissionState.GRANTED) {
      resolveGranted(invoke, true)
      return
    }
    requestPermissionForAlias(PUSH_PERMISSION_ALIAS, invoke, "pushPermissionCallback")
  }

  @PermissionCallback
  fun pushPermissionCallback(invoke: Invoke) {
    resolveGranted(invoke, getPermissionState(PUSH_PERMISSION_ALIAS) == PermissionState.GRANTED)
  }

  @Command
  fun getToken(invoke: Invoke) {
    val (available, reason) = firebaseAvailability()
    if (!available) {
      invoke.reject(reason ?: "Firebase unavailable")
      return
    }
    try {
      FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
        if (task.isSuccessful && task.result != null) {
          val res = JSObject()
          res.put("token", task.result)
          res.put("platform", "fcm")
          invoke.resolve(res)
        } else {
          invoke.reject("FCM token fetch failed: ${task.exception?.message ?: "unknown"}")
        }
      }
    } catch (t: Throwable) {
      invoke.reject("FCM token fetch failed: ${t.message}")
    }
  }

  @Command
  fun getLaunchTap(invoke: Invoke) {
    val tap = pendingTap
    pendingTap = null
    val res = JSObject()
    res.put("tap", tap ?: JSONObject.NULL)
    invoke.resolve(res)
  }

  /** Links that opened the app (the manifest's pair links), oldest first;
   *  each is handed over once. Rust: `take_open_urls`. */
  @Command
  fun takeOpenUrls(invoke: Invoke) {
    val urls = JSArray()
    synchronized(pendingUrls) {
      pendingUrls.forEach { urls.put(it) }
      pendingUrls.clear()
    }
    val res = JSObject()
    res.put("urls", urls)
    invoke.resolve(res)
  }

  /** `{reason}` → `{ok, code}`; see K2LocalAuth. Never rejects. */
  @Command
  fun localAuth(invoke: Invoke) {
    val answer = { code: String ->
      val res = JSObject()
      res.put("ok", code == "ok")
      res.put("code", code)
      invoke.resolve(res)
    }
    val host = activity as? FragmentActivity ?: return answer("unavailable")
    val reason = invoke.parseArgs(LocalAuthArgs::class.java).reason
    host.runOnUiThread {
      try {
        K2LocalAuth.check(host, reason, answer)
      } catch (_: Throwable) {
        answer("failed")
      }
    }
  }

  /** → `{hour24}`: does the phone show 24-hour times (its own setting)? */
  @Command
  fun phoneClock(invoke: Invoke) {
    val res = JSObject()
    res.put("hour24", DateFormat.is24HourFormat(activity))
    invoke.resolve(res)
  }

  /** iOS-only feature (Communication Notifications avatar cache). The
   *  command exists so the shared JS/Rust surface resolves everywhere;
   *  Android answers unavailable and stores nothing. */
  @Command
  fun cacheAvatars(invoke: Invoke) {
    val res = JSObject()
    res.put("available", false)
    res.put("written", 0)
    res.put("skipped", 0)
    res.put("failed", 0)
    res.put("reason", "notification avatars are iOS-only")
    invoke.resolve(res)
  }

  // ── App-icon badge totals (iOS-only for now) ─────────────────────────
  // TODO(android): Android launcher badge counts. iOS keeps per-server
  // totals in the App Group (K2BadgeStore.swift) and sets the icon badge
  // to the sum of `unread`; the FCM data carries the same `unreadTotal` /
  // `waitingTotal` / `subdomain`, and silent `{kind:"badge"}` pushes. These
  // stubs resolve (never reject) so the shared JS/Rust surface works.

  private fun badgeUnavailable(): JSObject {
    val res = JSObject()
    res.put("available", false)
    res.put("sum", 0)
    res.put("reason", "app-icon badge totals are iOS-only")
    return res
  }

  @Command
  fun setServerTotals(invoke: Invoke) {
    invoke.resolve(badgeUnavailable())
  }

  @Command
  fun clearServerTotals(invoke: Invoke) {
    invoke.resolve(badgeUnavailable())
  }

  /** Clearing read notifications is iOS-only for now (the Android owner's call). */
  @Command
  fun clearDelivered(invoke: Invoke) {
    val res = JSObject()
    res.put("removed", 0)
    res.put("available", false)
    res.put("reason", "notification clearing is iOS-only")
    invoke.resolve(res)
  }

  @Command
  fun getBadgeTotals(invoke: Invoke) {
    val res = badgeUnavailable()
    res.put("version", 1)
    res.put("servers", JSObject())
    invoke.resolve(res)
  }

  @Command
  fun getBadgeDiagnostics(invoke: Invoke) {
    val res = JSObject()
    res.put("available", false)
    res.put("version", 1)
    res.put("days", JSObject())
    res.put("reason", "app-icon badge totals are iOS-only")
    invoke.resolve(res)
  }

  // ── Attach pickers (iOS-only for now) ────────────────────────────────
  // TODO(android): native photo / document pickers. The composer's attach
  // menu uses the web file input when these reject `unsupported`.

  @Command
  fun pickMedia(invoke: Invoke) {
    invoke.reject("unsupported: native attach pickers are iOS-only")
  }

  @Command
  fun pickDocuments(invoke: Invoke) {
    invoke.reject("unsupported: native attach pickers are iOS-only")
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** The dormancy gate: no initialized default FirebaseApp (no
   *  google-services.json / gradle plugin yet) → unavailable. The
   *  catch-all keeps even a Firebase-stripped build crash-free. */
  private fun firebaseAvailability(): Pair<Boolean, String?> {
    return try {
      if (FirebaseApp.getApps(activity).isEmpty()) {
        false to "Firebase not configured (google-services.json absent — see docs/push-activation.md)"
      } else {
        true to null
      }
    } catch (t: Throwable) {
      false to "Firebase classes unavailable: ${t.message}"
    }
  }

  private fun resolveGranted(invoke: Invoke, granted: Boolean) {
    val res = JSObject()
    res.put("granted", granted)
    invoke.resolve(res)
  }

  /** Keep the link this intent opens. Not one replayed when the app is
   *  reopened from Recents: that link was already handled. */
  private fun keepLink(intent: Intent?): Boolean {
    if (intent?.action != Intent.ACTION_VIEW) return false
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return false
    val url = intent.dataString ?: return false
    synchronized(pendingUrls) { pendingUrls.add(url) }
    return true
  }

  private fun tapFromIntent(intent: Intent?): JSObject? {
    val extras = intent?.extras ?: return null
    if (!extras.containsKey("kind")) return null
    val tap = JSObject()
    for (key in TAP_KEYS) {
      extras.getString(key)?.let { tap.put(key, it) }
    }
    return tap
  }
}
