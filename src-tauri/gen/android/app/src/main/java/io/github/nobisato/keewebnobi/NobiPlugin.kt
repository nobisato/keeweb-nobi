package io.github.nobisato.keewebnobi

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.FragmentActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class WatchArgs {
  lateinit var events: Channel
}

/** The Java half of android.rs. Only our own Rust code calls this; the interface cannot. */
@TauriPlugin
class NobiPlugin(private val first: Activity) : Plugin(first) {
  private val context: Context = first.applicationContext
  private val resolver = context.contentResolver
  private val background = Executors.newCachedThreadPool()

  /** Android may have replaced the activity since the start. */
  private val activity: Activity
    get() = PluginManager.activity ?: first

  init {
    val screenOff = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        send("lock")
      }
    }
    ContextCompat.registerReceiver(
      context, screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED
    )
  }

  private fun reply(invoke: Invoke, f: () -> JSObject?) {
    try {
      val result = f()
      if (result == null) invoke.resolve() else invoke.resolve(result)
    } catch (e: FileNotFoundException) {
      invoke.reject("not-found")
    } catch (e: SecurityException) {
      invoke.reject("not-found")
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.javaClass.simpleName)
    }
  }

  private fun result(key: String, value: Any?) = JSObject().apply { if (value != null) put(key, value) }

  @Command
  fun watch(invoke: Invoke) {
    events = invoke.parseArgs(WatchArgs::class.java).events
    invoke.resolve()
  }

  // ---- Documents

  @Command
  fun pick(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
    startActivityForResult(invoke, intent, "chosen")
  }

  @Command
  fun create(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
      .setType("application/octet-stream")
      .putExtra(Intent.EXTRA_TITLE, invoke.getArgs().getString("name"))
    startActivityForResult(invoke, intent, "chosen")
  }

  @ActivityCallback
  fun chosen(invoke: Invoke, answer: ActivityResult) {
    val uri = answer.data?.data
    if (answer.resultCode != Activity.RESULT_OK || uri == null) return invoke.resolve(JSObject())
    // Android keeps only so many lasting grants and drops the oldest, so only vaults get one.
    val lasting = invoke.getArgs().optBoolean("lasting")
    background.execute {
      reply(invoke) {
        if (lasting) {
          val read = Intent.FLAG_GRANT_READ_URI_PERMISSION
          val write = Intent.FLAG_GRANT_WRITE_URI_PERMISSION
          try {
            resolver.takePersistableUriPermission(uri, read or write)
          } catch (e: SecurityException) {
            // Some apps hand out files that can only be read. Without even that, the file could not be opened again.
            resolver.takePersistableUriPermission(uri, read)
          }
        }
        result("file", JSObject().put("uri", uri.toString()).put("name", nameOf(uri)))
      }
    }
  }

  private fun nameOf(uri: Uri): String =
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    } ?: uri.lastPathSegment?.substringAfterLast('/') ?: "vault.kdbx"

  @Command
  fun read(invoke: Invoke) {
    val uri = Uri.parse(invoke.getArgs().getString("uri"))
    val max = invoke.getArgs().optInt("max", MAX_FILE).coerceIn(0, MAX_FILE)
    background.execute {
      reply(invoke) {
        val data = resolver.openInputStream(uri)?.use { readAll(it, max) } ?: throw FileNotFoundException()
        result("data", Base64.encodeToString(data, Base64.NO_WRAP))
      }
    }
  }

  /** Stops as soon as the file is bigger than `max`, so a huge file is never held whole. */
  private fun readAll(from: InputStream, max: Int): ByteArray {
    val out = ByteArrayOutputStream()
    val part = ByteArray(64 * 1024)
    while (true) {
      val n = from.read(part)
      if (n < 0) return out.toByteArray()
      out.write(part, 0, n)
      if (out.size() > max) throw IllegalStateException("too-large")
    }
  }

  @Command
  fun write(invoke: Invoke) {
    val args = invoke.getArgs()
    val uri = Uri.parse(args.getString("uri"))
    background.execute {
      reply(invoke) {
        val data = Base64.decode(args.getString("data"), Base64.NO_WRAP)
        // "wt" empties the file first. The caller reads the file back, so an app that ignores the "t" is noticed.
        val out = try {
          resolver.openOutputStream(uri, "wt") ?: throw FileNotFoundException()
        } catch (e: SecurityException) {
          throw IllegalStateException("read-only")
        }
        out.use { it.write(data) }
        null
      }
    }
  }

  // ---- Sign-ins, encrypted with a key that never leaves the phone's keystore

  private fun tokenFile(invoke: Invoke) = File(context.noBackupFilesDir, invoke.getArgs().getString("name") + ".token")

  private fun key(): SecretKey {
    val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (store.getKey(ALIAS, null) as SecretKey?)?.let { return it }
    val use = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    val spec = KeyGenParameterSpec.Builder(ALIAS, use)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
      init(spec)
      generateKey()
    }
  }

  @Command
  fun loadToken(invoke: Invoke) = background.execute {
    reply(invoke) {
      val file = tokenFile(invoke)
      if (!file.exists()) return@reply JSObject()
      val sealed = file.readBytes()
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, IV_BYTES))
      result("data", String(cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES), Charsets.UTF_8))
    }
  }

  @Command
  fun storeToken(invoke: Invoke) = background.execute {
    reply(invoke) {
      val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
      val sealed = cipher.iv + cipher.doFinal(invoke.getArgs().getString("token").toByteArray(Charsets.UTF_8))
      val file = tokenFile(invoke)
      val partial = File(file.path + ".partial")
      partial.writeBytes(sealed)
      check(partial.renameTo(file)) { "rename failed" }
      null
    }
  }

  /** Gives back the lasting access to a vault that was removed from the list. */
  @Command
  fun release(invoke: Invoke) = reply(invoke) {
    val uri = Uri.parse(invoke.getArgs().getString("uri"))
    val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    // Only what is held can be given back: a file picked read-only holds read access alone.
    resolver.persistedUriPermissions.filter { it.uri == uri }.forEach {
      resolver.releasePersistableUriPermission(uri, (if (it.isReadPermission) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or (if (it.isWritePermission) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0))
    }
    null
  }

  @Command
  fun forgetToken(invoke: Invoke) = reply(invoke) {
    val file = tokenFile(invoke)
    check(file.delete() || !file.exists()) { "delete failed" }
    null
  }

  // ---- Fingerprint

  private fun finger(invoke: Invoke) = Fingerprint(context, invoke.getArgs().getString("id"))

  private fun answer(invoke: Invoke): (Result<String>) -> Unit = { r ->
    r.fold({ invoke.resolve(result("data", it)) }, { invoke.reject(it.message ?: "finger-failed") })
  }

  @Command
  fun fingerState(invoke: Invoke) = reply(invoke) {
    JSObject().put("can", Fingerprint.state(context)).put("saved", finger(invoke).saved)
  }

  @Command
  fun fingerSave(invoke: Invoke) = activity.runOnUiThread {
    val a = invoke.getArgs()
    finger(invoke).save(
      activity as FragmentActivity, a.getString("key"), a.getString("title"), a.getString("cancel"), answer(invoke)
    )
  }

  @Command
  fun fingerLoad(invoke: Invoke) = activity.runOnUiThread {
    val a = invoke.getArgs()
    finger(invoke).load(activity as FragmentActivity, a.getString("title"), a.getString("cancel"), answer(invoke))
  }

  @Command
  fun fingerForget(invoke: Invoke) = reply(invoke) {
    finger(invoke).forget()
    null
  }

  // ---- Clipboard

  @Command
  fun copy(invoke: Invoke) = reply(invoke) {
    val args = invoke.getArgs()
    Clipboard.copy(context, args.getString("value"), args.optBoolean("secret"), args.optInt("seconds"))
    null
  }

  @Command
  fun clear(invoke: Invoke) = reply(invoke) {
    Clipboard.clear(context, invoke.getArgs().getString("rev"))
    null
  }

  // ---- Other apps and the window

  @Command
  fun open(invoke: Invoke) = reply(invoke) {
    val args = invoke.getArgs()
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(args.getString("url"))).addCategory(Intent.CATEGORY_BROWSABLE)
    if (args.optBoolean("tab")) {
      // This is all that makes it a custom tab; a browser without them opens a normal page.
      intent.putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
    }
    activity.startActivity(intent)
    if (args.optBoolean("tab")) {
      ContextCompat.startForegroundService(context, Intent(context, SignInService::class.java))
    }
    null
  }

  /** Comes back from the sign-in tab, which closes it. Answers once the app is in front, or after a while. */
  @Command
  fun front(invoke: Invoke) {
    val flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    activity.startActivity(Intent(activity, MainActivity::class.java).addFlags(flags))
    var tries = 30
    val view = activity.window.decorView
    view.post(object : Runnable {
      override fun run() {
        if (view.hasWindowFocus()) {
          context.stopService(Intent(context, SignInService::class.java))
          invoke.resolve()
        } else if (tries-- == 0) {
          // Still behind the browser. The service keeps running, as the app has no network there without it.
          invoke.resolve()
        } else {
          view.postDelayed(this, 100)
        }
      }
    })
  }

  @Command
  fun signInOver(invoke: Invoke) = reply(invoke) {
    context.stopService(Intent(context, SignInService::class.java))
    null
  }

  @Command
  fun insets(invoke: Invoke) = reply(invoke) {
    val view = activity.window.decorView
    val all = ViewCompat.getRootWindowInsets(view)
    val bars = all?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    // The keyboard covers the navigation bar, and the page already ends above it.
    val keyboard = all?.isVisible(WindowInsetsCompat.Type.ime()) == true
    val scale = view.resources.displayMetrics.density
    fun px(n: Int?) = ((n ?: 0) / scale).toDouble()
    JSObject().put("top", px(bars?.top)).put("right", px(bars?.right))
      .put("bottom", if (keyboard) 0.0 else px(bars?.bottom)).put("left", px(bars?.left))
  }

  @Command
  fun bars(invoke: Invoke) = reply(invoke) {
    val window = activity.window
    val light = !invoke.getArgs().getBoolean("dark")
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = light
      isAppearanceLightNavigationBars = light
    }
    null
  }

  @Command
  fun leave(invoke: Invoke) = reply(invoke) {
    activity.moveTaskToBack(true)
    null
  }

  companion object {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "tokens"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private const val MAX_FILE = 100 * 1024 * 1024
    private var events: Channel? = null

    /** False while the interface has not started yet. */
    fun send(event: String): Boolean {
      val channel = events ?: return false
      channel.send(JSObject().put("event", event))
      return true
    }
  }
}
