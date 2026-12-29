package app.oyasapo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.core.content.edit
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 端末トークンをログに出力しないように、data class にしない。 */
class Registration(val deviceName: String, val token: String)

/** 端末トークンを、Android Keystore の鍵で暗号化して保存する。 */
class RegistrationStore(context: Context) {
    private val preferences = context.getSharedPreferences("registration", Context.MODE_PRIVATE)

    fun load(): Registration? {
        val name = preferences.getString(DEVICE_NAME, null) ?: return null
        val iv = preferences.getString(TOKEN_IV, null) ?: return null
        val encrypted = preferences.getString(TOKEN, null) ?: return null
        return try {
            val key = keyStore().getKey(KEY_ALIAS, null) ?: return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, Base64.decode(iv, Base64.NO_WRAP)))
            Registration(name, cipher.doFinal(Base64.decode(encrypted, Base64.NO_WRAP)).decodeToString())
        } catch (error: GeneralSecurityException) {
            loadFailed(error)
        } catch (error: ProviderException) {
            loadFailed(error)
        }
    }

    /** 鍵を使用できないため保存できなかった場合は、false を返す。 */
    fun save(registration: Registration): Boolean {
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, createKey()) }
            val encrypted = cipher.doFinal(registration.token.encodeToByteArray())
            preferences.edit(commit = true) {
                putString(DEVICE_NAME, registration.deviceName)
                putString(TOKEN_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                putString(TOKEN, Base64.encodeToString(encrypted, Base64.NO_WRAP))
            }
            true
        } catch (error: GeneralSecurityException) {
            saveFailed(error)
        } catch (error: ProviderException) {
            saveFailed(error)
        }
    }

    /** 鍵を使用できない場合は、未登録として扱う。 */
    private fun loadFailed(error: Exception): Registration? {
        Log.w(TAG, "端末の登録情報を読み込めませんでした: ${error.javaClass.simpleName}")
        return null
    }

    private fun saveFailed(error: Exception): Boolean {
        Log.w(TAG, "端末の登録情報を保存できませんでした: ${error.javaClass.simpleName}")
        return false
    }

    private fun keyStore() = KeyStore.getInstance(PROVIDER).apply { load(null) }

    /** 以前の鍵を使用できなくなった場合も登録し直せるように、保存のたびに新しい鍵を作成する。 */
    private fun createKey(): SecretKey {
        keyStore().deleteEntry(KEY_ALIAS)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).run {
            init(spec)
            generateKey()
        }
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "device-token"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val TAG_BITS = 128
        const val DEVICE_NAME = "device_name"
        const val TOKEN_IV = "token_iv"
        const val TOKEN = "token"
    }
}
