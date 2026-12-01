package com.yunshu.notes

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

data class PendingShareCapture(
    val captureId: String,
    val text: String,
    val createdAt: String,
    val boundWorkspaceKey: String?,
)

sealed class InsertCaptureResult {
    object Inserted : InsertCaptureResult()
    object AlreadyExists : InsertCaptureResult()
    data class Rejected(val reason: String) : InsertCaptureResult()
}

class ShareCaptureDb(context: Context) : SQLiteOpenHelper(
    context.applicationContext,
    DB_NAME,
    null,
    DB_VERSION,
) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS share_captures (
                capture_id TEXT PRIMARY KEY,
                text TEXT NOT NULL,
                created_at TEXT NOT NULL,
                bound_workspace_key TEXT
            )
            """.trimIndent(),
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS idx_share_captures_created ON share_captures(created_at ASC, capture_id ASC)",
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // v1 initial schema
    }

    fun insertCapture(captureId: String, text: String, createdAt: String): InsertCaptureResult {
        val db = writableDatabase
        val incomingBytes = text.toByteArray(Charsets.UTF_8).size
        if (incomingBytes > MAX_SINGLE_ITEM_BYTES) {
            return InsertCaptureResult.Rejected("分享内容超过 64 KiB 限制")
        }

        db.beginTransaction()
        try {
            db.rawQuery(
                "SELECT 1 FROM share_captures WHERE capture_id = ? LIMIT 1",
                arrayOf(captureId),
            ).use { existing ->
                if (existing.moveToFirst()) {
                    db.setTransactionSuccessful()
                    return InsertCaptureResult.AlreadyExists
                }
            }

            var currentCount = 0
            var currentBytes = 0L
            db.rawQuery(
                "SELECT COUNT(*), COALESCE(SUM(LENGTH(CAST(text AS BLOB))), 0) FROM share_captures",
                null,
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    currentCount = cursor.getInt(0)
                    currentBytes = cursor.getLong(1)
                }
            }

            if (currentCount >= MAX_QUEUE_ITEMS) {
                return InsertCaptureResult.Rejected("本地待投递队列已满（最多 $MAX_QUEUE_ITEMS 条），请先打开云树笔记清理收件箱")
            }
            if (currentBytes + incomingBytes > MAX_QUEUE_TOTAL_BYTES) {
                return InsertCaptureResult.Rejected("本地待投递队列已达 8 MiB 上限，请先打开云树笔记处理收件箱")
            }

            val values = ContentValues().apply {
                put("capture_id", captureId)
                put("text", text)
                put("created_at", createdAt)
                putNull("bound_workspace_key")
            }
            val rowId = db.insertWithOnConflict(
                "share_captures",
                null,
                values,
                SQLiteDatabase.CONFLICT_IGNORE,
            )
            db.setTransactionSuccessful()
            return if (rowId == -1L) InsertCaptureResult.AlreadyExists else InsertCaptureResult.Inserted
        } finally {
            db.endTransaction()
        }
    }

    fun listPending(): List<PendingShareCapture> {
        val db = readableDatabase
        val items = mutableListOf<PendingShareCapture>()
        db.rawQuery(
            """
            SELECT capture_id, text, created_at, bound_workspace_key
            FROM share_captures
            ORDER BY created_at ASC, capture_id ASC
            """.trimIndent(),
            null,
        ).use { cursor ->
            while (cursor.moveToNext()) {
                val captureId = cursor.getString(0)
                val text = cursor.getString(1)
                val createdAt = cursor.getString(2)
                val boundWorkspaceKey = if (cursor.isNull(3)) null else cursor.getString(3)
                items.add(PendingShareCapture(captureId, text, createdAt, boundWorkspaceKey))
            }
        }
        return items
    }

    fun listPendingJson(): String {
        val arr = JSONArray()
        for (item in listPending()) {
            val obj = JSONObject()
            obj.put("captureId", item.captureId)
            obj.put("text", item.text)
            obj.put("createdAt", item.createdAt)
            if (item.boundWorkspaceKey == null) {
                obj.put("boundWorkspaceKey", JSONObject.NULL)
            } else {
                obj.put("boundWorkspaceKey", item.boundWorkspaceKey)
            }
            arr.put(obj)
        }
        return arr.toString()
    }

    fun bindCapture(captureId: String, workspaceKey: String): Pair<Boolean, String?> {
        if (captureId.isBlank() || workspaceKey.isBlank()) {
            return Pair(false, "captureId 与 workspaceKey 不能为空")
        }
        val db = writableDatabase
        db.beginTransaction()
        try {
            var currentBound: String? = null
            var found = false
            db.rawQuery(
                "SELECT bound_workspace_key FROM share_captures WHERE capture_id = ? LIMIT 1",
                arrayOf(captureId),
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    found = true
                    currentBound = if (cursor.isNull(0)) null else cursor.getString(0)
                }
            }
            if (!found) {
                return Pair(false, "未找到对应的待投递分享条目")
            }
            if (currentBound != null && currentBound != workspaceKey) {
                return Pair(false, "该分享条目已绑定到其他工作空间，禁止跨账号改绑")
            }
            if (currentBound == null) {
                val values = ContentValues().apply {
                    put("bound_workspace_key", workspaceKey)
                }
                val updated = db.update(
                    "share_captures",
                    values,
                    "capture_id = ? AND bound_workspace_key IS NULL",
                    arrayOf(captureId),
                )
                if (updated <= 0) {
                    return Pair(false, "绑定工作空间失败，条目状态已变更")
                }
            }
            db.setTransactionSuccessful()
            return Pair(true, null)
        } finally {
            db.endTransaction()
        }
    }

    fun ackCapture(captureId: String, workspaceKey: String): Pair<Boolean, String?> {
        if (captureId.isBlank() || workspaceKey.isBlank()) {
            return Pair(false, "captureId 与 workspaceKey 不能为空")
        }
        val db = writableDatabase
        db.beginTransaction()
        try {
            var found = false
            var currentBound: String? = null
            db.rawQuery(
                "SELECT bound_workspace_key FROM share_captures WHERE capture_id = ? LIMIT 1",
                arrayOf(captureId),
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    found = true
                    currentBound = if (cursor.isNull(0)) null else cursor.getString(0)
                }
            }
            if (!found) {
                db.setTransactionSuccessful()
                return Pair(true, null)
            }
            if (currentBound != workspaceKey) {
                return Pair(false, "分享条目归属工作空间不匹配，拒绝清除")
            }
            db.delete(
                "share_captures",
                "capture_id = ? AND bound_workspace_key = ?",
                arrayOf(captureId, workspaceKey),
            )
            db.setTransactionSuccessful()
            return Pair(true, null)
        } finally {
            db.endTransaction()
        }
    }

    companion object {
        private const val DB_NAME = "yunshu_share_captures.db"
        private const val DB_VERSION = 1
        const val MAX_SINGLE_ITEM_BYTES = 64 * 1024
        const val MAX_QUEUE_ITEMS = 200
        const val MAX_QUEUE_TOTAL_BYTES = 8L * 1024L * 1024L

        @Volatile
        private var instance: ShareCaptureDb? = null

        fun getInstance(context: Context): ShareCaptureDb {
            return instance ?: synchronized(this) {
                instance ?: ShareCaptureDb(context.applicationContext).also { instance = it }
            }
        }
    }
}
