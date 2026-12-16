// localAuth: fingerprint or face, with the PIN, pattern or password as the
// fallback, before the phone turns an agent's permission off (iOS:
// K2LocalAuth.swift). Only a yes/no comes back: no key, no raw error.
//
//   ok           the device owner passed
//   cancelled    the person (or the system) cancelled
//   unavailable  no screen lock on this phone (nothing to check against)
//   failed       anything else

package com.alakazamlabs.k2so.push

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

internal object K2LocalAuth {
  // WEAK with the credential is the one pair every Android version takes;
  // STRONG with it is refused on Android 9 and 10.
  private const val ALLOWED = BIOMETRIC_WEAK or DEVICE_CREDENTIAL

  /** Call on the main thread. [done] runs once, on the main thread. */
  fun check(activity: FragmentActivity, reason: String, done: (code: String) -> Unit) {
    when (BiometricManager.from(activity).canAuthenticate(ALLOWED)) {
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
      BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> return done("unavailable")
    }
    val prompt = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done("ok")

        // One wrong finger is onAuthenticationFailed: the prompt stays up.
        override fun onAuthenticationError(code: Int, message: CharSequence) = done(
          when (code) {
            BiometricPrompt.ERROR_USER_CANCELED,
            BiometricPrompt.ERROR_NEGATIVE_BUTTON,
            BiometricPrompt.ERROR_CANCELED -> "cancelled"
            BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> "unavailable"
            else -> "failed"
          }
        )
      }
    )
    prompt.authenticate(
      BiometricPrompt.PromptInfo.Builder()
        .setTitle("Confirm it's you")
        .setSubtitle(reason.trim().ifEmpty { null })
        .setAllowedAuthenticators(ALLOWED)
        .build()
    )
  }
}
