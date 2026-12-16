package com.alakazamlabs.k2so.companion

import android.content.ClipData
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.util.UUID
import kotlin.concurrent.thread

class MainActivity : TauriActivity() {
  // Bottom system-bar inset in CSS px. Android's WebView reports
  // env(safe-area-inset-bottom) as 0 while we draw edge-to-edge, so the
  // web side reads the real value from here (main.tsx → --safe-bottom).
  @Volatile private var safeBottomCss = 0f

  // Back goes to the web layer first (our callback below), not straight
  // to WebView history: Zen's sheets and thread aren't history entries.
  override val handleBackNavigation: Boolean = false

  override fun onCreate(savedInstanceState: Bundle?) {
    // The app is dark everywhere: light status/nav icons over transparent
    // bars. The default (auto) follows the system theme, which put dark
    // icons on our black header and a light scrim under 3-button nav.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    // System Back: the topmost open Zen layer closes first (window.__k2Back,
    // src/lib/androidBack.ts); otherwise router history; otherwise exit.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.__k2Back ? window.__k2Back() : false") { handled ->
          if (handled == "true") return@evaluateJavascript
          if (webView.canGoBack()) {
            webView.goBack()
          } else {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    })

    webView.addJavascriptInterface(object {
      @JavascriptInterface fun safeBottom(): Float = safeBottomCss

      // Settings → Themes: dark status-bar and nav icons over a light
      // palette, light icons over a dark one (src/lib/androidSystemBars.ts).
      @JavascriptInterface fun setLightBars(light: Boolean) {
        runOnUiThread {
          WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
          }
        }
      }
    }, "K2Insets")

    // Listen on the content parent, not the WebView: a listener on the
    // WebView replaces its own inset handling and env(safe-area-inset-top)
    // drops to 0. The parent still dispatches the insets on to it.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      // A docked keyboard covers the nav bar, so the inset is 0 while it's
      // up. Compare heights, not ime visibility: a floating keyboard or
      // toolbar counts as visible but leaves the bar exposed.
      val navPx = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
      val imePx = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val bottomPx = if (imePx > navPx) 0 else navPx
      // Edge-to-edge turns off adjustResize: the WebView kept its full
      // height and the keyboard covered the composer and search bars.
      // Shrink it to the keyboard's top instead, so the web side's
      // visualViewport sizing lifts them as it does on other platforms.
      val padPx = if (imePx > navPx) imePx else 0
      if (v.paddingBottom != padPx) v.setPadding(0, 0, 0, padPx)
      val css = bottomPx / v.resources.displayMetrics.density
      if (css != safeBottomCss) {
        safeBottomCss = css
        // Live updates (rotation, nav-mode change); the initial value is
        // pulled through K2Insets on boot in case this fires before load.
        webView.post {
          webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('k2-insets',{detail:{bottom:$css}}))", null
          )
        }
      }
      ViewCompat.onApplyWindowInsets(v, insets)
    }
    ViewCompat.requestApplyInsets(content)
  }

  // Picked files (every <input type=file>) reach the page as our own copies.
  // Samsung's photo picker can change a photo's modified time as it is first
  // opened; the WebView then refuses that File for good (NotReadableError,
  // "Could not read …"). A copy in our cache never changes under it.
  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    val picked = if (resultCode == RESULT_OK) pickedUris(data) else emptyList()
    if (picked.isEmpty()) {
      @Suppress("DEPRECATION")
      super.onActivityResult(requestCode, resultCode, data)
      return
    }
    thread(name = "k2-picked-copy") {
      dropOldPicks()
      val uris = picked.map { ownCopy(it) ?: it }
      val copies = Intent().apply {
        this.data = uris[0]
        if (uris.size > 1) {
          clipData = ClipData.newRawUri(null, uris[0]).also { clip ->
            uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
          }
        }
      }
      runOnUiThread { deliverResult(requestCode, resultCode, copies) }
    }
  }

  @Suppress("DEPRECATION")
  private fun deliverResult(requestCode: Int, resultCode: Int, data: Intent) {
    super.onActivityResult(requestCode, resultCode, data)
  }

  private fun pickedUris(data: Intent?): List<Uri> {
    val clip = data?.clipData
    val uris = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data?.data)
    return if (uris.all { it.scheme == "content" }) uris else emptyList()
  }

  private val picksDir get() = File(cacheDir, "picked")

  /** The page reads a pick at once, so an hour-old copy is done with. */
  private fun dropOldPicks() {
    val cutoff = System.currentTimeMillis() - 60 * 60 * 1000
    picksDir.listFiles()?.forEach { if (it.lastModified() < cutoff) it.deleteRecursively() }
  }

  /** Null = hand over the original: it couldn't be copied, or it is past
   *  what the app uploads (50 MB), which the page says from its size. */
  private fun ownCopy(uri: Uri): Uri? {
    val dir = File(picksDir, UUID.randomUUID().toString())
    return try {
      var name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        ?.let { File(it).name }.orEmpty().ifEmpty { "file" }
      // The copy's type is read from its extension.
      if (File(name).extension.isEmpty()) {
        MimeTypeMap.getSingleton().getExtensionFromMimeType(contentResolver.getType(uri))?.let { name += ".$it" }
      }
      dir.mkdirs()
      val file = File(dir, name)
      val whole = contentResolver.openInputStream(uri)!!.use { from ->
        file.outputStream().use { to ->
          val buf = ByteArray(64 * 1024)
          var total = 0L
          while (true) {
            val n = from.read(buf)
            if (n < 0) break
            total += n
            if (total > MAX_COPY_BYTES) break
            to.write(buf, 0, n)
          }
          total <= MAX_COPY_BYTES
        }
      }
      if (whole) return FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
      dir.deleteRecursively()
      null
    } catch (_: Exception) {
      dir.deleteRecursively()
      null
    }
  }

  private companion object {
    const val MAX_COPY_BYTES = 64L * 1024 * 1024
  }
}
