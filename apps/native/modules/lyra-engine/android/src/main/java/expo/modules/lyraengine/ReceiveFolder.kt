package expo.modules.lyraengine
import android.app.*
import android.content.*
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import expo.modules.kotlin.Promise
object ReceiveFolder {
 @Volatile var pending:Promise?=null
 fun current(context:Context):String=context.getSharedPreferences("lyra",0).getString("receiveTree",null)?:""
 fun choose(context:Context,activity:Activity?,promise:Promise){check(activity!=null){"Open Lyra to choose a folder"};check(pending==null){"Folder picker is already open"};pending=promise;activity.runOnUiThread{activity.startActivity(Intent(activity,LyraFolderActivity::class.java))}}
}
class LyraFolderActivity:Activity(){
 override fun onCreate(state:Bundle?){super.onCreate(state);if(state!=null){ReceiveFolder.pending?.resolve(ReceiveFolder.current(this));ReceiveFolder.pending=null;finish();return};startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION),7303)}
 @Deprecated("Platform callback") override fun onActivityResult(request:Int,result:Int,data:Intent?){super.onActivityResult(request,result,data);if(request!=7303)return;try{if(result==RESULT_OK){val uri=data?.data?:throw IllegalStateException("No folder selected");contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION);getSharedPreferences("lyra",0).edit().putString("receiveTree",uri.toString()).commit()};ReceiveFolder.pending?.resolve(ReceiveFolder.current(this))}catch(e:Exception){ReceiveFolder.pending?.reject("RECEIVE_FOLDER",e.message,null)}finally{ReceiveFolder.pending=null;finish()}}
}
