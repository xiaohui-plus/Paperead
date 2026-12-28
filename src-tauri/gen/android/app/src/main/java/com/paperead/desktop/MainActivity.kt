package com.paperead.desktop

import android.content.Intent
import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // On a recreated Activity the already-staged cache is retained; do not
    // read the previous Intent again. Process restart uses the disk inbox.
    if (savedInstanceState == null) SharedPdfInbox.offer(this, intent)
  }
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    SharedPdfInbox.offer(this, intent)
  }
}
