package com.yunshu.notes

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

class ShareReceiverActivity : Activity() {
    private var captureId: String = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        captureId = savedInstanceState?.getString(KEY_CAPTURE_ID)?.takeIf { it.isNotBlank() }
            ?: UUID.randomUUID().toString()

        handleShareIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (captureId.isNotBlank()) {
            outState.putString(KEY_CAPTURE_ID, captureId)
        }
    }

    private fun handleShareIntent(incoming: Intent?) {
        if (incoming == null) {
            finish()
            return
        }

        if (incoming.action != Intent.ACTION_SEND) {
            showToast("云树收件箱当前仅支持单条纯文本分享")
            finish()
            return
        }

        val mimeType = incoming.type?.lowercase(Locale.ROOT)?.substringBefore(';')?.trim()
        if (mimeType != "text/plain") {
            showToast("仅支持分享纯文本内容到云树收件箱")
            finish()
            return
        }

        if (incoming.hasExtra(Intent.EXTRA_STREAM)) {
            showToast("暂不支持包含图片或文件附件的分享")
            finish()
            return
        }

        val clip = incoming.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                val item = clip.getItemAt(i)
                if (item.uri != null) {
                    showToast("暂不支持包含附件 URI 的分享")
                    finish()
                    return
                }
            }
        }

        val rawText = incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            ?: incoming.getStringExtra(Intent.EXTRA_TEXT)
            ?: ""

        val normalized = rawText.replace("\r\n", "\n").replace("\r", "\n")
        if (normalized.trim().isEmpty()) {
            showToast("分享文本为空，已忽略")
            finish()
            return
        }

        val utf8Bytes = normalized.toByteArray(Charsets.UTF_8).size
        if (utf8Bytes > ShareCaptureDb.MAX_SINGLE_ITEM_BYTES) {
            showToast("分享内容超过 64 KiB 限制，请分段分享")
            finish()
            return
        }

        val createdAt = formatIsoUtcNow()
        val result = try {
            ShareCaptureDb.getInstance(this).insertCapture(captureId, normalized, createdAt)
        } catch (err: Throwable) {
            InsertCaptureResult.Rejected("本地暂存失败：${err.message ?: err.javaClass.simpleName}")
        }

        when (result) {
            is InsertCaptureResult.Inserted, is InsertCaptureResult.AlreadyExists -> {
                showToast("已暂存到云树收件箱")
                launchMainActivityCleanly()
            }
            is InsertCaptureResult.Rejected -> {
                showToast(result.reason)
            }
        }
        finish()
    }

    private fun launchMainActivityCleanly() {
        // 严格构造干净的显式 Intent，绝不转发外部 Intent 的 extras / data / URI
        val cleanIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP,
            )
        }
        startActivity(cleanIntent)
    }

    private fun showToast(message: String) {
        Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
    }

    private fun formatIsoUtcNow(): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(Date())
    }

    companion object {
        private const val KEY_CAPTURE_ID = "yunshu_capture_id"
    }
}
