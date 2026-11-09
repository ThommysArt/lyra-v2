package expo.modules.lyraengine

import android.content.Context
import android.util.Base64
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

object NativeBridge {
 init { System.loadLibrary("lyra_core") }
 @JvmStatic external fun start(config:String,key:String):String
 @JvmStatic external fun command(command:String):String
 @JvmStatic external fun stop()
 fun result(value:String):JSONObject { val envelope=JSONObject(value); if(envelope.has("error"))throw IllegalStateException(envelope.getString("error"));return envelope.optJSONObject("result")?:JSONObject() }
 fun call(action:String,vararg values:Pair<String,Any>):JSONObject {val cmd=JSONObject().put("action",action);for((k,v) in values)cmd.put(k,v);return result(command(cmd.toString()))}
 fun protectionKey(context:Context):String {
  val store=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
  val alias="lyra.identity.protection.v1"
  if(!store.containsAlias(alias)){KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply{init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());generateKey()}}
  val key=store.getKey(alias,null);val file=File(context.noBackupFilesDir,"protection.bin");val cipher=Cipher.getInstance("AES/GCM/NoPadding")
  if(file.exists()){val bytes=file.readBytes();cipher.init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,bytes.copyOfRange(0,12)));return String(cipher.doFinal(bytes.copyOfRange(12,bytes.size)),Charsets.UTF_8)}
  val raw=ByteArray(32).also{SecureRandom().nextBytes(it)};val encoded=Base64.encodeToString(raw,Base64.NO_WRAP);cipher.init(Cipher.ENCRYPT_MODE,key);file.writeBytes(cipher.iv+cipher.doFinal(encoded.toByteArray()));return encoded
 }
}
