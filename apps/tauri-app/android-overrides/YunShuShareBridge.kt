package com.yunshu.notes

import android.content.Context
import android.webkit.JavascriptInterface
import org.json.JSONObject

class YunShuShareBridge(private val context: Context) {
    @JavascriptInterface
    fun listPendingShareCaptures(): String {
        return try {
            ShareCaptureDb.getInstance(context).listPendingJson()
        } catch (_: Throwable) {
            "[]"
        }
    }

    @JavascriptInterface
    fun bindShareCapture(captureId: String, workspaceKey: String): String {
        return try {
            val (ok, err) = ShareCaptureDb.getInstance(context).bindCapture(captureId, workspaceKey)
            buildStatusJson(ok, err)
        } catch (e: Throwable) {
            buildStatusJson(false, e.message ?: e.javaClass.simpleName)
        }
    }

    @JavascriptInterface
    fun ackShareCapture(captureId: String, workspaceKey: String): String {
        return try {
            val (ok, err) = ShareCaptureDb.getInstance(context).ackCapture(captureId, workspaceKey)
            buildStatusJson(ok, err)
        } catch (e: Throwable) {
            buildStatusJson(false, e.message ?: e.javaClass.simpleName)
        }
    }

    private fun buildStatusJson(ok: Boolean, error: String?): String {
        val obj = JSONObject()
        obj.put("ok", ok)
        if (!error.isNullOrBlank()) {
            obj.put("error", error)
        }
        return obj.toString()
    }
}
