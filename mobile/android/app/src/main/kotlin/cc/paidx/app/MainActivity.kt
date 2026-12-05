package cc.paidx.app

import android.Manifest
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileOutputStream

class MainActivity : FlutterActivity() {
    companion object {
        private const val PERMISSION_CHANNEL = "cc.paidx.app/permissions"
        private const val SHARE_CHANNEL = "cc.paidx.app/share"
        private const val CAMERA_REQUEST_CODE = 4101
        private const val NOTIFICATION_REQUEST_CODE = 4102
        private const val STORAGE_REQUEST_CODE = 4103
    }

    private val pendingPermissionResults = mutableMapOf<Int, MethodChannel.Result>()

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            PERMISSION_CHANNEL
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "requestCamera" -> requestRuntimePermissions(
                    CAMERA_REQUEST_CODE,
                    arrayOf(Manifest.permission.CAMERA),
                    result
                )
                "requestNotification" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        requestRuntimePermissions(
                            NOTIFICATION_REQUEST_CODE,
                            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                            result
                        )
                    } else {
                        result.success(true)
                    }
                }
                "requestStorage" -> {
                    val permissions = when {
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                            arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ->
                            arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
                        else -> arrayOf(
                            Manifest.permission.READ_EXTERNAL_STORAGE,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE
                        )
                    }
                    requestRuntimePermissions(STORAGE_REQUEST_CODE, permissions, result)
                }
                "saveDataImage" -> {
                    val dataUrl = call.argument<String>("dataUrl")
                    val filename = call.argument<String>("filename")
                    if (dataUrl.isNullOrBlank()) {
                        result.success(false)
                    } else {
                        result.success(saveBase64Image(dataUrl, filename))
                    }
                }
                else -> result.notImplemented()
            }
        }

        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            SHARE_CHANNEL
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "shareText" -> {
                    val title = call.argument<String>("title") ?: "PaidX"
                    val text = call.argument<String>("text") ?: ""
                    val intent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_SUBJECT, title)
                        putExtra(Intent.EXTRA_TEXT, text)
                    }
                    startActivity(Intent.createChooser(intent, title))
                    result.success(true)
                }
                else -> result.notImplemented()
            }
        }
    }

    private fun requestRuntimePermissions(
        requestCode: Int,
        permissions: Array<String>,
        result: MethodChannel.Result
    ) {
        val allGranted = permissions.all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
        if (allGranted) {
            result.success(true)
            return
        }

        if (pendingPermissionResults.containsKey(requestCode)) {
            result.error("IN_PROGRESS", "Permission request already active.", null)
            return
        }

        pendingPermissionResults[requestCode] = result
        ActivityCompat.requestPermissions(this, permissions, requestCode)
    }

    private fun saveBase64Image(dataUrl: String, requestedName: String?): Boolean {
        return try {
            val commaIndex = dataUrl.indexOf(',')
            if (commaIndex == -1) return false

            val header = dataUrl.substring(0, commaIndex).lowercase()
            val base64Payload = dataUrl.substring(commaIndex + 1)
            val bytes = Base64.decode(base64Payload, Base64.DEFAULT)

            val ext = when {
                header.contains("image/jpeg") || header.contains("image/jpg") -> "jpg"
                header.contains("image/webp") -> "webp"
                else -> "png"
            }
            val mimeType = "image/${if (ext == "jpg") "jpeg" else ext}"
            val safeName = (requestedName?.takeIf { it.isNotBlank() }
                ?: "paidx-qr-${System.currentTimeMillis()}.$ext")

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
                    put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                    put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        "${Environment.DIRECTORY_PICTURES}/PaidX"
                    )
                }
                val uri = contentResolver.insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    values
                ) ?: return false
                contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
                true
            } else {
                val dir = File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                    "PaidX"
                )
                if (!dir.exists()) dir.mkdirs()
                val outFile = File(dir, safeName)
                FileOutputStream(outFile).use { it.write(bytes) }
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val pending = pendingPermissionResults.remove(requestCode) ?: return
        val granted = grantResults.isNotEmpty() &&
            grantResults.all { it == PackageManager.PERMISSION_GRANTED }
        pending.success(granted)
    }
}
