package io.github.nobisato.keewebnobi

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import java.io.File
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * What opens one vault, encrypted with a key in the phone's keystore. The keystore itself asks for a fingerprint each
 * time that key is used, and destroys the key when a fingerprint is added to the phone.
 *
 * Fails with "cancelled", "finger-gone" (nothing is stored any more), "finger-lockout" or "finger-failed".
 */
class Fingerprint(private val context: Context, id: String) {
  private val file = File(context.noBackupFilesDir, "$id.finger")
  private val alias = "finger-$id"

  class Failure(message: String) : Exception(message)

  val saved: Boolean
    get() = file.exists()

  fun load(activity: FragmentActivity, title: String, cancel: String, done: (Result<String>) -> Unit) {
    val (sealed, cipher) = try {
      val sealed = file.readBytes()
      val key = store().getKey(alias, null) as SecretKey? ?: throw Failure("finger-gone")
      sealed to Cipher.getInstance(CIPHER).apply {
        init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV_BYTES))
      }
    } catch (e: Exception) {
      val gone = e is Failure || e is KeyPermanentlyInvalidatedException
      if (gone) forget()
      return done(Result.failure(Failure(if (gone) "finger-gone" else "finger-failed")))
    }
    ask(activity, title, cancel, cipher, done) {
      try {
        String(it.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES), Charsets.UTF_8)
      } catch (e: AEADBadTagException) {
        forget()
        throw Failure("finger-gone")
      }
    }
  }

  /** Replaces what was stored before, even if this is cancelled. */
  fun save(activity: FragmentActivity, value: String, title: String, cancel: String, done: (Result<String>) -> Unit) {
    val cipher = try {
      forget()
      Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, newKey()) }
    } catch (e: Exception) {
      return done(Result.failure(Failure("finger-failed")))
    }
    ask(activity, title, cancel, cipher, done) {
      val partial = File(file.path + ".partial")
      partial.writeBytes(it.iv + it.doFinal(value.toByteArray(Charsets.UTF_8)))
      check(partial.renameTo(file))
      ""
    }
  }

  fun forget() {
    file.delete()
    store().deleteEntry(alias)
  }

  private fun ask(
    activity: FragmentActivity, title: String, cancel: String, cipher: Cipher, done: (Result<String>) -> Unit,
    use: (Cipher) -> String
  ) {
    val answer = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) =
        done(runCatching { use(result.cryptoObject!!.cipher!!) }.recoverCatching {
          throw it as? Failure ?: Failure("finger-failed")
        })

      // A finger that is not recognised does not end up here: the prompt stays open.
      override fun onAuthenticationError(code: Int, message: CharSequence) = done(Result.failure(Failure(when (code) {
        BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON, BiometricPrompt.ERROR_CANCELED,
        BiometricPrompt.ERROR_TIMEOUT -> "cancelled"
        BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "finger-lockout"
        else -> "finger-failed"
      })))
    }
    val info = BiometricPrompt.PromptInfo.Builder().setTitle(title).setNegativeButtonText(cancel)
      .setAllowedAuthenticators(BIOMETRIC_STRONG).setConfirmationRequired(false).build()
    val view = activity.window.decorView
    var tries = 10
    // An activity that is not in front shows no prompt and never answers. It may be on its way there.
    view.post(object : Runnable {
      override fun run() {
        if (activity.lifecycle.currentState == Lifecycle.State.RESUMED) {
          BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), answer)
            .authenticate(info, BiometricPrompt.CryptoObject(cipher))
        } else if (tries-- == 0) {
          done(Result.failure(Failure("cancelled")))
        } else {
          view.postDelayed(this, 100)
        }
      }
    })
  }

  private fun store() = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun newKey(): SecretKey {
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      // For every single use: older versions do that unless told otherwise.
      .setUserAuthenticationRequired(true)
      .setInvalidatedByBiometricEnrollment(true)
      .apply { if (Build.VERSION.SDK_INT >= 30) setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG) }
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
      init(spec)
      generateKey()
    }
  }

  companion object {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12

    /** "ready", "none" (no fingerprint on this phone yet) or "no". */
    fun state(context: Context) = when (BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG)) {
      BiometricManager.BIOMETRIC_SUCCESS -> "ready"
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none"
      else -> "no"
    }
  }
}
