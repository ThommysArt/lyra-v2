package expo.modules.lyraengine

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.hardware.usb.UsbAccessory
import android.hardware.usb.UsbManager
import android.os.Bundle
import android.os.ParcelFileDescriptor
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.ServerSocket
import java.net.Socket
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

object AccessoryBridge {
 @Volatile private var connection:Connection?=null
 @Volatile var failure=""
 fun status()=JSONObject().put("active",connection!=null).put("error",failure).toString()
 @Synchronized fun stop(){val old=connection;connection=null;old?.shutdown()}
 fun request(context:Context):String {
  val manager=context.getSystemService(UsbManager::class.java)
  val accessory=manager.accessoryList?.firstOrNull{it.manufacturer=="Lyra"&&it.model=="Lyra USB"}?:error("Connect the Lyra USB accessory from the desktop first")
  if(manager.hasPermission(accessory))start(context,accessory)else manager.requestPermission(accessory,PendingIntent.getBroadcast(context,0,Intent(context,AccessoryPermission::class.java).setAction("app.lyra.USB_PERMISSION"),PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
  return status()
 }
 @Synchronized fun start(context:Context,accessory:UsbAccessory){
  if(connection!=null)return
  val manager=context.getSystemService(UsbManager::class.java);check(manager.hasPermission(accessory)){"Allow Lyra USB accessory access"}
  val port=android.net.Uri.parse(NativeBridge.call("dashboard").getJSONObject("device").getString("address")).port
  val descriptor=manager.openAccessory(accessory)?:error("Cannot open USB accessory")
  failure="";val active=Connection(descriptor,port);connection=active;active.start()
 }
 private class Connection(private val descriptor:ParcelFileDescriptor,private val phonePort:Int){
  // Accessory reads consume USB transfers. Buffer before parsing small protocol
  // fields so a one-byte read cannot discard the rest of a bulk transfer.
  private val input=DataInputStream(java.io.BufferedInputStream(FileInputStream(descriptor.fileDescriptor),16384));private val output=DataOutputStream(java.io.BufferedOutputStream(FileOutputStream(descriptor.fileDescriptor),16384))
  private val channels=ConcurrentHashMap<Int,Socket>();private val ids=AtomicInteger(Int.MIN_VALUE)
  private val server=ServerSocket(0,16,InetAddress.getByName("127.0.0.1"))
  @Volatile private var closed=false
  @Synchronized private fun send(type:Int,id:Int,data:ByteArray=byteArrayOf()) {if(closed)return;output.writeByte(type);output.writeInt(id);output.writeInt(data.size);output.write(data);output.flush()}
  private fun attach(id:Int,socket:Socket){socket.tcpNoDelay=true;channels[id]=socket
   Thread({try{val data=ByteArray(16375);val stream=socket.getInputStream();while(!closed){val n=stream.read(data);if(n<0)break;send(1,id,data.copyOf(n))}}catch(_:Exception){}finally{channels.remove(id);try{socket.close()}catch(_:Exception){};try{send(2,id)}catch(_:Exception){}}},"LyraAccessorySocket").start()
  }
  fun start(){
   Thread({try{send(4,0,JSONObject().put("version",1).put("reversePort",server.localPort).toString().toByteArray());while(!closed){val socket=server.accept();if(channels.size>=16){socket.close();continue};val id=ids.incrementAndGet();send(0,id);attach(id,socket)}}catch(_:Exception){close()}},"LyraAccessoryListener").start()
   Thread({try{while(!closed){val type=input.readUnsignedByte();val id=input.readInt();val size=input.readInt();check(size in 0..65536){"Invalid USB frame"};val data=ByteArray(size);input.readFully(data)
    when(type){0->{check(id>0&&channels.size<16&&!channels.containsKey(id));attach(id,Socket("127.0.0.1",phonePort))};1->{val socket=channels[id];if(socket!=null)socket.getOutputStream().write(data)};2->channels.remove(id)?.close();3->{check(id==0&&size==0);close()};else->error("Unknown USB frame")}
   }}catch(e:Exception){if(!closed){failure=e.message?:"USB accessory disconnected";android.util.Log.w("LyraUsb", "Accessory read failed", e)}}finally{close();synchronized(AccessoryBridge){if(connection===this)connection=null}}},"LyraAccessoryRead").start()
  }
  fun shutdown(){Thread({try{send(3,0);Thread.sleep(3000)}catch(_:Exception){}finally{close()}},"LyraAccessoryStop").start()}
  fun close(){if(closed)return;closed=true;try{server.close()}catch(_:Exception){};for(socket in channels.values)try{socket.close()}catch(_:Exception){};channels.clear();try{descriptor.close()}catch(_:Exception){}}
 }
}
class AccessoryPermission:BroadcastReceiver(){override fun onReceive(context:Context,intent:Intent){if(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED,false)){@Suppress("DEPRECATION") val accessory=intent.getParcelableExtra<UsbAccessory>(UsbManager.EXTRA_ACCESSORY);if(accessory!=null)try{AccessoryBridge.start(context,accessory)}catch(_:Exception){}}}}
class LyraAccessoryActivity:Activity(){override fun onCreate(state:Bundle?){super.onCreate(state)
 if(intent.action!=UsbManager.ACTION_USB_ACCESSORY_ATTACHED){finish();return}
 try{LyraService.start(this)}catch(_:Exception){}
 Thread({try{for (attempt in 0 until 30) { try { NativeBridge.call("dashboard"); break } catch (_:Exception) { Thread.sleep(100) } };AccessoryBridge.request(this)}catch(e:Exception){AccessoryBridge.failure=e.message?:"USB accessory failed"};runOnUiThread{finish()}},"LyraAccessoryStart").start()
}}
