package io.github.nobisato.keewebnobi

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PersistableBundle
import android.os.SystemClock
import java.security.MessageDigest

/** Copies, and clears what was copied even if Android has stopped the app by then. */
object Clipboard {
  /** Revision of the secret that is to be cleared. Only in memory: a saved one would help to guess the secret. */
  private var ours: String? = null

  private fun manager(context: Context) = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

  private fun alarm(context: Context) = PendingIntent.getBroadcast(
    context, 0, Intent(context, ClearClipboard::class.java), PendingIntent.FLAG_IMMUTABLE
  )

  fun copy(context: Context, value: String, secret: Boolean, seconds: Int) {
    val clip = ClipData.newPlainText("", value)
    if (secret) {
      // Keeps it out of the preview that Android shows, and out of keyboards' clipboard history.
      clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    }
    manager(context).setPrimaryClip(clip)
    val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    alarms.cancel(alarm(context))
    ours = null
    if (seconds > 0) {
      ours = sha256(value)
      val at = SystemClock.elapsedRealtime() + seconds * 1000L
      alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, alarm(context))
    }
  }

  fun clear(context: Context, rev: String? = ours) {
    val clipboard = manager(context)
    // Null while another app is in front: then it is cleared without looking.
    val now = clipboard.primaryClip?.getItemAt(0)?.text?.toString()
    if (now == null || rev == null || sha256(now) == rev) {
      if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip()
      else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
    }
    (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(alarm(context))
  }

  private fun sha256(text: String) =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}

class ClearClipboard : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = Clipboard.clear(context)
}
