package com.moveapayao.phonesound

import android.app.NotificationManager
import android.content.Context
import android.media.AudioManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The phone's sound, as far as it decides whether a driver hears a ride request. */
class PhoneSoundModule : Module() {
  private val audio: AudioManager?
    get() = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  private val notifications: NotificationManager?
    get() = appContext.reactContext?.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager

  /**
   * Since Android 16 (36; on a Pixel since an update of 15) only phone calls ring with the ring volume. All other
   * notifications sound with the notification volume, also those of a channel that asks for the ring volume.
   */
  private val stream = if (Build.VERSION.SDK_INT >= 36) AudioManager.STREAM_NOTIFICATION else AudioManager.STREAM_RING

  override fun definition() = ModuleDefinition {
    Name("PhoneSound")

    Function("read") {
      audio?.let {
        mapOf(
          "on" to (it.ringerMode == AudioManager.RINGER_MODE_NORMAL),
          "volume" to it.getStreamVolume(stream).toDouble() / it.getStreamMaxVolume(stream),
          "filter" to (notifications?.currentInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_UNKNOWN)
        )
      }
    }

    // Only for a tap of the driver. The phone shows its volume bar.
    Function("turnOn") {
      try {
        audio?.let {
          // Out of silent mode Android lets only the driver switch.
          if (it.ringerMode == AudioManager.RINGER_MODE_VIBRATE) it.ringerMode = AudioManager.RINGER_MODE_NORMAL
          val loud = it.getStreamMaxVolume(stream) * 4 / 5
          if (it.getStreamVolume(stream) < loud) it.setStreamVolume(stream, loud, AudioManager.FLAG_SHOW_UI)
        }
      } catch (e: SecurityException) {
        // "Do not disturb" or silent mode is on: the driver changes it in the phone's settings.
      }
      Unit
    }
  }
}
