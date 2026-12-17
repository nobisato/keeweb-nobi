package io.github.nobisato.keewebnobi

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper

/**
 * Runs while a sign-in is open in the browser. Without it Android soon freezes the app, and then nobody answers when
 * the browser comes back with the result.
 */
class SignInService : Service() {
  private val timer = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val channel = NotificationChannel("sign-in", getString(R.string.sign_in), NotificationManager.IMPORTANCE_LOW)
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    val app = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
    )
    startForeground(
      1,
      Notification.Builder(this, channel.id)
        .setSmallIcon(R.drawable.ic_launcher_foreground)
        .setContentTitle(getString(R.string.sign_in))
        .setContentIntent(app)
        .build()
    )
    timer.removeCallbacksAndMessages(null)
    timer.postDelayed({ stopSelf() }, LIMIT)
    return START_NOT_STICKY
  }

  override fun onDestroy() = timer.removeCallbacksAndMessages(null)

  companion object {
    /** A little longer than SIGN_IN_TIMEOUT in oauth.rs. */
    private const val LIMIT = 330_000L
  }
}
